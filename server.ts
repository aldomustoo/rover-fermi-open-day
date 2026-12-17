import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const prefixed = process.argv.find((arg) => arg.startsWith(`${flag}=`));
  if (prefixed) {
    return prefixed.slice(flag.length + 1);
  }
  return undefined;
}

const isProd = process.env.NODE_ENV === 'production';
const cliPort = getCliArg('--port');
const envPort = process.env.PORT;
const resolvedPortStr =
  cliPort ||
  (!isProd && envPort && envPort === process.env.NGINX_PORT
    ? process.env.DEFAULT_APP_PORT || '3000'
    : envPort) ||
  (isProd ? '8080' : '3000');

const PORT = parseInt(resolvedPortStr, 10) || (isProd ? 8080 : 3000);
const HOST = getCliArg('--host') || process.env.HOST || '0.0.0.0';

// Global System State
interface TabletClient {
  id: string;
  name: string;
  ws: WebSocket;
  ip: string;
  connectedAt: number;
  lastPing: number;
}

interface RobotState {
  connected: boolean;
  ip?: string;
  batteryPercent: number;
  cpuTemp: number;
  lastHeartbeat: number;
  lastCommand: { left: number; right: number; timestamp: number };
}

interface ShellyState {
  ip: string;
  enabled: boolean;
  isOn: boolean;
  reachable: boolean;
  lastCheck: number;
  name: string;
}

interface QueueState {
  activePilotId: string | null;
  activePilotName: string | null;
  timeRemainingSec: number;
  slotDurationSec: number;
  maxSpeedPercent: number; // 40, 75, 100%
  safeMode: boolean;
  queue: Array<{ id: string; name: string; joinedAt: number }>;
}

interface MotorCalibrationState {
  invertLeft: boolean;
  invertRight: boolean;
  swapMotors: boolean;
  minPwmPercent: number;
}

const clients = new Map<string, TabletClient>();
let robotWs: WebSocket | null = null;
let calibrationCustomizedByTeacher = false;
let testMotorTimers: NodeJS.Timeout[] = [];

const motorCalibration: MotorCalibrationState = {
  invertLeft: true,
  invertRight: true,
  swapMotors: true,
  minPwmPercent: 0,
};

const robotState: RobotState = {
  connected: false,
  batteryPercent: 88,
  cpuTemp: 44.5,
  lastHeartbeat: 0,
  lastCommand: { left: 0, right: 0, timestamp: 0 },
};

const shellyConfig: ShellyState = {
  ip: process.env.SHELLY_IP || '172.16.0.22',
  enabled: true,
  isOn: false,
  reachable: false,
  lastCheck: 0,
  name: 'Lampada',
};

const queueState: QueueState = {
  activePilotId: null,
  activePilotName: null,
  timeRemainingSec: 30,
  slotDurationSec: 30,
  maxSpeedPercent: 55,
  safeMode: true,
  queue: [],
};

// Polling Shelly status
let onShellyChange: (() => void) | null = null;

async function pollShellyStatus() {
  if (!shellyConfig.enabled || !shellyConfig.ip) return;
  const prevOn = shellyConfig.isOn;
  const prevReachable = shellyConfig.reachable;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1800);
    const res = await fetch(`http://${shellyConfig.ip}/relay/0`, { signal: controller.signal });
    clearTimeout(timeout);
    if (res.ok) {
      const data = (await res.json()) as { ison?: boolean };
      shellyConfig.reachable = true;
      shellyConfig.isOn = Boolean(data.ison);
      shellyConfig.lastCheck = Date.now();
    } else {
      shellyConfig.reachable = false;
    }
  } catch {
    shellyConfig.reachable = false;
  }

  if ((prevOn !== shellyConfig.isOn || prevReachable !== shellyConfig.reachable) && onShellyChange) {
    onShellyChange();
  }
}

// Check Shelly periodically
setInterval(() => {
  pollShellyStatus();
}, 4000);

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  app.use(express.json());

  // Heartbeat a livello di protocollo WebSocket: rileva e chiude le connessioni "zombie"
  // (tablet in standby, fuori copertura, Wi-Fi caduto senza FIN/RST). Senza questo il
  // server continuerebbe a considerarle aperte: il pilota non perde mai il turno e i
  // messaggi si accumulano in memoria.
  const HEARTBEAT_INTERVAL_MS = 10000;
  const MAX_BUFFERED_BYTES = 512 * 1024;
  const aliveSockets = new WeakSet<WebSocket>();
  const heartbeatTimer = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (!aliveSockets.has(ws)) {
        ws.terminate();
        return;
      }
      aliveSockets.delete(ws);
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    });
  }, HEARTBEAT_INTERVAL_MS);
  wss.on('close', () => clearInterval(heartbeatTimer));

  // Broadcast helper: solo verso i tablet (il robot non usa questi eventi e il suo
  // Wi-Fi deve restare libero per il video)
  function broadcast(event: string, payload: unknown, excludeWs?: WebSocket) {
    const message = JSON.stringify({ event, payload, timestamp: Date.now() });
    clients.forEach(({ ws: client }) => {
      if (client === excludeWs || client.readyState !== WebSocket.OPEN) return;
      // Client che non riceve più nulla: chiuderlo invece di accumulare dati in memoria
      if (client.bufferedAmount > MAX_BUFFERED_BYTES) {
        client.terminate();
        return;
      }
      client.send(message);
    });
  }

  // Telemetria motori verso i tablet: max 10 aggiornamenti/s (l'ultimo valore arriva sempre)
  let telemetryTimer: NodeJS.Timeout | null = null;
  let pendingTelemetry: { left: number; right: number; pilotId: string } | null = null;
  let lastTelemetryAt = 0;
  function broadcastDriveTelemetry(payload: { left: number; right: number; pilotId: string }) {
    pendingTelemetry = payload;
    if (telemetryTimer) return;
    const wait = Math.max(0, 100 - (Date.now() - lastTelemetryAt));
    telemetryTimer = setTimeout(() => {
      telemetryTimer = null;
      lastTelemetryAt = Date.now();
      if (pendingTelemetry) {
        broadcast('drive:telemetry', pendingTelemetry);
        pendingTelemetry = null;
      }
    }, wait);
  }

  function getFullBroadcastState() {
    return {
      queueState: {
        activePilotId: queueState.activePilotId,
        activePilotName: queueState.activePilotName,
        timeRemainingSec: queueState.timeRemainingSec,
        slotDurationSec: queueState.slotDurationSec,
        maxSpeedPercent: queueState.maxSpeedPercent,
        safeMode: queueState.safeMode,
        queue: queueState.queue.map((q) => ({ id: q.id, name: q.name })),
      },
      robotState: {
        connected: robotState.connected,
        batteryPercent: robotState.batteryPercent,
        cpuTemp: robotState.cpuTemp,
        ip: robotState.ip,
        lastCommand: robotState.lastCommand,
      },
      shellyState: {
        isOn: shellyConfig.isOn,
        reachable: shellyConfig.reachable,
        name: shellyConfig.name,
      },
      motorCalibration: { ...motorCalibration },
      connectedTabletsCount: clients.size,
    };
  }

  // Turn rotation logic
  function nextTurn() {
    // Stop robot immediately
    robotState.lastCommand = { left: 0, right: 0, timestamp: Date.now() };
    if (robotWs && robotWs.readyState === WebSocket.OPEN) {
      robotWs.send(JSON.stringify({ type: 'drive', left: 0, right: 0, reason: 'turn_ended' }));
    }

    // Con il rover spento/scollegato nessuno prende la guida: la coda resta in attesa
    // e riparte da sola quando il rover si ricollega
    if (queueState.queue.length > 0 && robotState.connected) {
      const nextUser = queueState.queue.shift()!;
      queueState.activePilotId = nextUser.id;
      queueState.activePilotName = nextUser.name;
      queueState.timeRemainingSec = queueState.slotDurationSec;
    } else {
      queueState.activePilotId = null;
      queueState.activePilotName = null;
      queueState.timeRemainingSec = queueState.slotDurationSec;
    }
    broadcast('state:update', getFullBroadcastState());
  }

  // Countdown timer loop (in pausa se il rover è scollegato: il pilota non perde il turno)
  setInterval(() => {
    if (queueState.activePilotId && robotState.connected) {
      queueState.timeRemainingSec -= 1;
      if (queueState.timeRemainingSec <= 0) {
        nextTurn();
      } else {
        broadcast('timer:tick', {
          timeRemainingSec: queueState.timeRemainingSec,
          activePilotId: queueState.activePilotId,
        });
      }
    }
  }, 1000);

  onShellyChange = () => {
    broadcast('shelly:update', {
      isOn: shellyConfig.isOn,
      reachable: shellyConfig.reachable,
    });
  };

  // REST API Endpoints
  app.get('/api/status', (_req, res) => {
    res.json(getFullBroadcastState());
  });

  // Lamp Action Sync Endpoint (for Shelly 1 "Actions" URLs: ?state=on / ?state=off)
  app.get('/api/lamp/sync', (req, res) => {
    const raw = String(req.query.state ?? req.query.turn ?? '').toLowerCase();
    if (raw === 'on' || raw === '1' || raw === 'true') {
      shellyConfig.isOn = true;
    } else if (raw === 'off' || raw === '0' || raw === 'false') {
      shellyConfig.isOn = false;
    } else if (raw === 'toggle') {
      shellyConfig.isOn = !shellyConfig.isOn;
    }
    shellyConfig.reachable = true;
    shellyConfig.lastCheck = Date.now();

    broadcast('shelly:update', {
      isOn: shellyConfig.isOn,
      reachable: shellyConfig.reachable,
    });
    res.json({ success: true, isOn: shellyConfig.isOn });
  });

  // Shelly Toggle Endpoint
  app.post('/api/shelly/toggle', async (_req, res) => {
    const newState = !shellyConfig.isOn;
    shellyConfig.isOn = newState; // optimistic update

    if (shellyConfig.ip) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 1500);
        await fetch(`http://${shellyConfig.ip}/relay/0?turn=${newState ? 'on' : 'off'}`, {
          signal: controller.signal,
        });
        clearTimeout(timeout);
        shellyConfig.reachable = true;
      } catch {
        // In local/test mode or offline, keep optimistic state for demo
      }
    }

    broadcast('shelly:update', {
      isOn: shellyConfig.isOn,
      reachable: shellyConfig.reachable,
    });

    res.json({ success: true, isOn: shellyConfig.isOn, reachable: shellyConfig.reachable });
  });

  // Admin / Supervisor Update Config
  app.post('/api/admin/config', (req, res) => {
    const { pin, shellyIp, slotDurationSec, maxSpeedPercent, safeMode, robotIp, motorCalibration: cal } = req.body;
    if (pin !== 'fermi' && pin !== 'FERMI2025' && pin !== '1234') {
      res.status(403).json({ error: 'PIN non valido' });
      return;
    }

    if (typeof shellyIp === 'string' && shellyIp.trim().length > 0) shellyConfig.ip = shellyIp.trim();
    if (typeof slotDurationSec === 'number' && slotDurationSec >= 15 && slotDurationSec <= 180) {
      queueState.slotDurationSec = slotDurationSec;
    }
    if (typeof maxSpeedPercent === 'number' && [40, 55, 75, 100].includes(maxSpeedPercent)) {
      queueState.maxSpeedPercent = maxSpeedPercent;
    }
    if (typeof safeMode === 'boolean') {
      queueState.safeMode = safeMode;
    }
    if (typeof robotIp === 'string' && robotIp) {
      robotState.ip = robotIp.trim();
    }
    if (cal && typeof cal === 'object') {
      if (typeof cal.invertLeft === 'boolean') motorCalibration.invertLeft = cal.invertLeft;
      if (typeof cal.invertRight === 'boolean') motorCalibration.invertRight = cal.invertRight;
      if (typeof cal.swapMotors === 'boolean') motorCalibration.swapMotors = cal.swapMotors;
      if (typeof cal.minPwmPercent === 'number' && [0, 55, 70, 100].includes(cal.minPwmPercent)) {
        motorCalibration.minPwmPercent = cal.minPwmPercent;
      }
      calibrationCustomizedByTeacher = true;
      if (robotWs && robotWs.readyState === WebSocket.OPEN) {
        robotWs.send(JSON.stringify({ type: 'calibration', ...motorCalibration }));
      }
    }

    broadcast('state:update', getFullBroadcastState());
    res.json({ success: true, updated: true });
  });

  // Direct Motor Test Pulse from Teacher Panel (bypasses queue for wiring calibration)
  app.post('/api/admin/test-motor', (req, res) => {
    const { pin, left, right, durationMs } = req.body;
    if (pin !== 'fermi' && pin !== 'FERMI2025' && pin !== '1234') {
      res.status(403).json({ error: 'PIN non valido' });
      return;
    }

    testMotorTimers.forEach((t) => clearTimeout(t));
    testMotorTimers = [];

    const l = Math.max(-100, Math.min(100, Math.round(Number(left) || 0)));
    const r = Math.max(-100, Math.min(100, Math.round(Number(right) || 0)));
    const dur = Math.max(200, Math.min(1500, Math.round(Number(durationMs) || 850)));

    robotState.lastCommand = { left: l, right: r, timestamp: Date.now() };
    if (robotWs && robotWs.readyState === WebSocket.OPEN) {
      robotWs.send(JSON.stringify({ type: 'drive', left: l, right: r, timestamp: Date.now() }));
    }
    broadcastDriveTelemetry({ left: l, right: r, pilotId: 'teacher-test' });

    if (l !== 0 || r !== 0) {
      if (dur > 450) {
        const keepaliveTimer = setTimeout(() => {
          if (robotWs && robotWs.readyState === WebSocket.OPEN) {
            robotWs.send(JSON.stringify({ type: 'drive', left: l, right: r, timestamp: Date.now() }));
          }
        }, 400);
        testMotorTimers.push(keepaliveTimer);
      }
      const stopTimer = setTimeout(() => {
        robotState.lastCommand = { left: 0, right: 0, timestamp: Date.now() };
        if (robotWs && robotWs.readyState === WebSocket.OPEN) {
          robotWs.send(JSON.stringify({ type: 'drive', left: 0, right: 0, timestamp: Date.now() }));
        }
        broadcastDriveTelemetry({ left: 0, right: 0, pilotId: 'teacher-test' });
      }, dur);
      testMotorTimers.push(stopTimer);
    }

    res.json({ success: true, left: l, right: r, robotConnected: Boolean(robotWs && robotWs.readyState === WebSocket.OPEN) });
  });

  // Emergency stop or skip turn
  app.post('/api/admin/emergency-stop', (req, res) => {
    const { pin } = req.body;
    if (pin !== 'fermi' && pin !== 'FERMI2025' && pin !== '1234') {
      res.status(403).json({ error: 'PIN non valido' });
      return;
    }
    testMotorTimers.forEach((t) => clearTimeout(t));
    testMotorTimers = [];
    robotState.lastCommand = { left: 0, right: 0, timestamp: Date.now() };
    if (robotWs && robotWs.readyState === WebSocket.OPEN) {
      robotWs.send(JSON.stringify({ type: 'drive', left: 0, right: 0, emergency: true }));
    }
    broadcast('emergency:stop', { timestamp: Date.now() });
    res.json({ success: true });
  });

  // WebSocket Server Connection Handler
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
    const role = url.searchParams.get('role'); // 'robot' or 'tablet'
    const tabletId = url.searchParams.get('tabletId') || `tablet-${Math.random().toString(36).substring(2, 7)}`;
    const tabletName = url.searchParams.get('name') || `Tablet ${clients.size + 1}`;

    const rawIp = req.socket.remoteAddress || 'unknown';
    const clientIp = rawIp.replace(/^::ffff:/, '');

    // Heartbeat: qualsiasi pong o messaggio ricevuto = connessione viva
    aliveSockets.add(ws);
    ws.on('pong', () => aliveSockets.add(ws));
    ws.on('message', () => aliveSockets.add(ws));

    if (role === 'robot') {
      // Il robot si è riconnesso: la vecchia connessione è sicuramente morta
      if (robotWs && robotWs !== ws) {
        robotWs.terminate();
      }
      robotWs = ws;
      robotState.connected = true;
      robotState.ip = clientIp;
      robotState.lastHeartbeat = Date.now();

      if (calibrationCustomizedByTeacher) {
        ws.send(JSON.stringify({ type: 'calibration', ...motorCalibration }));
      }

      broadcast('robot:status', { connected: true, ip: clientIp });
      // Rover tornato: se c'era gente in coda in attesa, il primo prende la guida
      if (!queueState.activePilotId && queueState.queue.length > 0) {
        nextTurn();
      } else {
        broadcast('state:update', getFullBroadcastState());
      }

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'telemetry') {
            robotState.batteryPercent = msg.battery ?? robotState.batteryPercent;
            robotState.cpuTemp = msg.temp ?? robotState.cpuTemp;
            if (typeof msg.ip === 'string' && msg.ip && msg.ip !== '127.0.0.1') {
              robotState.ip = msg.ip;
            }
            robotState.lastHeartbeat = Date.now();
            broadcast('robot:telemetry', {
              batteryPercent: robotState.batteryPercent,
              cpuTemp: robotState.cpuTemp,
              timestamp: Date.now(),
            });
          } else if (msg.type === 'pong') {
            robotState.lastHeartbeat = Date.now();
          }
        } catch {
          // ignore parsing error
        }
      });

      ws.on('close', () => {
        if (robotWs === ws) {
          robotWs = null;
          robotState.connected = false;
          robotState.lastCommand = { left: 0, right: 0, timestamp: Date.now() };
          broadcast('robot:status', { connected: false });
          broadcastDriveTelemetry({ left: 0, right: 0, pilotId: queueState.activePilotId || 'robot-offline' });
          broadcast('state:update', getFullBroadcastState());
        }
      });

      return;
    }

    // Tablet client handling
    const tablet: TabletClient = {
      id: tabletId,
      name: tabletName,
      ws,
      ip: clientIp,
      connectedAt: Date.now(),
      lastPing: Date.now(),
    };

    // Stesso tablet che si riconnette (Wi-Fi saltato, pagina ricaricata): chiude la vecchia
    // connessione. Mantiene turno e posto in coda, che sono legati al tabletId.
    const previous = clients.get(tabletId);
    if (previous && previous.ws !== ws) {
      previous.ws.terminate();
    }
    clients.set(tabletId, tablet);

    // Send initial full state to newly connected tablet
    ws.send(JSON.stringify({ event: 'init', payload: { ...getFullBroadcastState(), yourId: tabletId } }));
    broadcast('tablets:count', { count: clients.size });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());

        // Heartbeat ping
        if (msg.event === 'ping') {
          ws.send(JSON.stringify({ event: 'pong', clientTime: msg.time, serverTime: Date.now() }));
          tablet.lastPing = Date.now();
          return;
        }

        // Tablet station name update
        if (msg.event === 'name:update' && typeof msg.name === 'string') {
          const newName = msg.name.trim().slice(0, 32) || tablet.name;
          tablet.name = newName;
          if (queueState.activePilotId === tabletId) {
            queueState.activePilotName = newName;
          }
          queueState.queue = queueState.queue.map((q) =>
            q.id === tabletId ? { ...q, name: newName } : q
          );
          broadcast('state:update', getFullBroadcastState());
          return;
        }

        // Join Queue Request
        if (msg.event === 'queue:join') {
          if (queueState.activePilotId === tabletId) return;
          // Rover spento o non collegato: niente guida e niente coda
          if (!robotState.connected) {
            ws.send(JSON.stringify({ event: 'queue:rejected', payload: { reason: 'robot_offline' } }));
            return;
          }
          const alreadyInQueue = queueState.queue.some((q) => q.id === tabletId);
          if (!alreadyInQueue) {
            if (!queueState.activePilotId) {
              // Direct pilot assignment
              queueState.activePilotId = tabletId;
              queueState.activePilotName = tablet.name;
              queueState.timeRemainingSec = queueState.slotDurationSec;
            } else {
              queueState.queue.push({ id: tabletId, name: tablet.name, joinedAt: Date.now() });
            }
            broadcast('state:update', getFullBroadcastState());
          }
          return;
        }

        // Leave Queue / Yield Turn Request
        if (msg.event === 'queue:leave') {
          if (queueState.activePilotId === tabletId) {
            nextTurn();
          } else {
            queueState.queue = queueState.queue.filter((q) => q.id !== tabletId);
            broadcast('state:update', getFullBroadcastState());
          }
          return;
        }

        // Motor Driving Command (Only accepted if sender is active pilot!)
        if (msg.event === 'drive:command') {
          if (queueState.activePilotId !== tabletId || !robotState.connected) {
            // Not authorized to steer right now (or rover offline)!
            return;
          }

          let left = Math.max(-100, Math.min(100, Number(msg.left) || 0));
          let right = Math.max(-100, Math.min(100, Number(msg.right) || 0));

          // Scale by speed limit
          const speedMultiplier = queueState.maxSpeedPercent / 100;
          left = Math.round(left * speedMultiplier);
          right = Math.round(right * speedMultiplier);

          robotState.lastCommand = { left, right, timestamp: Date.now() };

          // Forward to Raspberry Pi over WebSocket with minimal latency
          if (robotWs && robotWs.readyState === WebSocket.OPEN) {
            robotWs.send(JSON.stringify({ type: 'drive', left, right, timestamp: Date.now() }));
          }

          // Echo to tablets for HUD telemetry visualization
          broadcastDriveTelemetry({ left, right, pilotId: tabletId });
          return;
        }

        // Emergency Stop from any tablet
        if (msg.event === 'drive:stop') {
          robotState.lastCommand = { left: 0, right: 0, timestamp: Date.now() };
          if (robotWs && robotWs.readyState === WebSocket.OPEN) {
            robotWs.send(JSON.stringify({ type: 'drive', left: 0, right: 0 }));
          }
          broadcastDriveTelemetry({ left: 0, right: 0, pilotId: tabletId });
        }
      } catch (err) {
        console.error('WS Error:', err);
      }
    });

    ws.on('close', () => {
      // Connessione vecchia sostituita da una riconnessione dello stesso tablet:
      // non deve cancellare il nuovo client né fargli perdere turno/coda
      if (clients.get(tabletId)?.ws !== ws) return;
      clients.delete(tabletId);
      // If the active pilot disconnects, pass turn immediately
      if (queueState.activePilotId === tabletId) {
        nextTurn();
      } else {
        queueState.queue = queueState.queue.filter((q) => q.id !== tabletId);
        broadcast('state:update', getFullBroadcastState());
      }
      broadcast('tablets:count', { count: clients.size });
    });
  });

  // Vite middleware in dev or static serving in production
  let viteInstance: { close: () => Promise<void> } | null = null;
  if (!isProd) {
    const vitePromise = import('vite').then(async ({ createServer: createViteServer }) => {
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
          ws: process.env.DISABLE_HMR === 'true' ? false : undefined,
        },
        appType: 'spa',
      });
      viteInstance = vite;
      return vite;
    });

    vitePromise.catch((err) => {
      console.error('Vite initialization error:', err);
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, () => {
      server.removeListener('error', reject);
      console.log(`[Fermi Mantova] Server attivo su http://${HOST}:${PORT}`);
      resolve();
    });
  });

  const shutdown = async () => {
    try {
      wss.close();
      server.close();
      if (viteInstance) {
        await viteInstance.close();
      }
    } catch {
      // ignore cleanup errors
    } finally {
      process.exit(0);
    }
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Fatal Server Error:', err);
  process.exit(1);
});
