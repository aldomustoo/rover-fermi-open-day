import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Header } from './components/Header';
import { VideoHud } from './components/VideoHud';
import { TouchJoystick } from './components/TouchJoystick';
import { DirectionalPad } from './components/DirectionalPad';
import { ShellyCard } from './components/ShellyCard';
import { TurnPanel, QueueList } from './components/QueueManager';
import { TeacherSettingsModal } from './components/TeacherSettingsModal';
import { DocsGuideModal } from './components/DocsGuideModal';
import { playTurnStart, playTurnWarning, playEmergencyStop } from './services/sound';
import type { QueueState, RobotState, ShellyState, MotorCalibration, ServerStatePayload } from './types';

export default function App() {
  // Tablet identification
  const [myTabletId] = useState(() => {
    const saved = localStorage.getItem('fermi_tablet_id');
    if (saved) return saved;
    const generated = `tab-${Math.random().toString(36).substring(2, 7)}`;
    localStorage.setItem('fermi_tablet_id', generated);
    return generated;
  });

  const [myTabletName, setMyTabletName] = useState(() => {
    return localStorage.getItem('fermi_tablet_name') || 'Tablet #1';
  });

  const handleSelectTabletName = (name: string) => {
    setMyTabletName(name);
    localStorage.setItem('fermi_tablet_name', name);
    // Notify server of name change
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ event: 'name:update', name }));
    }
  };

  // Connection & Ping States
  const [wsConnected, setWsConnected] = useState(false);
  const [pingMs, setPingMs] = useState(14);
  const wsRef = useRef<WebSocket | null>(null);

  // Core System States
  const [queueState, setQueueState] = useState<QueueState>({
    activePilotId: null,
    activePilotName: null,
    timeRemainingSec: 30,
    slotDurationSec: 30,
    maxSpeedPercent: 55,
    safeMode: true,
    queue: [],
  });

  const [robotState, setRobotState] = useState<RobotState>({
    connected: false,
    batteryPercent: 88,
    cpuTemp: 44.5,
    lastCommand: { left: 0, right: 0, timestamp: 0 },
  });

  const [shellyState, setShellyState] = useState<ShellyState>({
    isOn: false,
    reachable: true,
    name: 'Lampada',
  });

  const [motorCalibration, setMotorCalibration] = useState<MotorCalibration>({
    invertLeft: true,
    invertRight: true,
    swapMotors: true,
    minPwmPercent: 0,
  });

  const [tabletsCount, setTabletsCount] = useState(1);

  // Local motor speeds for HUD gauges
  const [leftMotorSpeed, setLeftMotorSpeed] = useState(0);
  const [rightMotorSpeed, setRightMotorSpeed] = useState(0);

  // Drive Control Scheme Tab (Joystick vs D-Pad)
  const [controlMode, setControlMode] = useState<'joystick' | 'dpad'>('joystick');

  // Modals
  const [isDocsOpen, setIsDocsOpen] = useState(false);
  const [isTeacherModalOpen, setIsTeacherModalOpen] = useState(false);

  const isMyTurn = queueState.activePilotId === myTabletId;
  // Comandi attivi solo nel proprio turno e con il rover collegato
  const canDrive = isMyTurn && robotState.connected;
  const prevIsMyTurn = useRef(isMyTurn);
  const activeDriveRef = useRef<{ left: number; right: number }>({ left: 0, right: 0 });

  // Turn arrival sound effect
  useEffect(() => {
    if (isMyTurn && !prevIsMyTurn.current) {
      playTurnStart();
    }
    prevIsMyTurn.current = isMyTurn;
  }, [isMyTurn]);

  // Turn ending 5s warning sound
  useEffect(() => {
    if (isMyTurn && queueState.timeRemainingSec === 5) {
      playTurnWarning();
    }
  }, [isMyTurn, queueState.timeRemainingSec]);

  // Il nome serve solo all'apertura della connessione: i cambi successivi viaggiano
  // con 'name:update', senza dover riaprire il WebSocket
  const myTabletNameRef = useRef(myTabletName);
  myTabletNameRef.current = myTabletName;

  // WebSocket connection management
  useEffect(() => {
    let disposed = false;
    let reconnectTimeout: ReturnType<typeof setTimeout> | undefined;
    let pingInterval: ReturnType<typeof setInterval> | undefined;
    let lastMessageAt = 0;
    // Nessun messaggio dal server per questo tempo = connessione bloccata (Wi-Fi saltato
    // senza chiusura TCP): il browser non se ne accorgerebbe per minuti
    const DEAD_CONNECTION_MS = 9000;

    const scheduleReconnect = () => {
      clearInterval(pingInterval);
      setWsConnected(false);
      if (disposed) return;
      clearTimeout(reconnectTimeout);
      reconnectTimeout = setTimeout(connect, 2000);
    };

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws?role=tablet&tabletId=${myTabletId}&name=${encodeURIComponent(
        myTabletNameRef.current
      )}`;

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      // Abbandona subito una connessione bloccata, senza aspettare la chiusura TCP
      const abandon = () => {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
        if (wsRef.current === ws) wsRef.current = null;
      };

      ws.onopen = () => {
        setWsConnected(true);
        lastMessageAt = Date.now();
        clearInterval(pingInterval);
        pingInterval = setInterval(() => {
          if (Date.now() - lastMessageAt > DEAD_CONNECTION_MS) {
            abandon();
            scheduleReconnect();
            return;
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'ping', time: Date.now() }));
          }
        }, 3000);
      };

      ws.onmessage = (event) => {
        lastMessageAt = Date.now();
        try {
          const data = JSON.parse(event.data);

          if (data.event === 'pong') {
            const rtt = Math.max(4, Math.round(Date.now() - (data.clientTime || 0)));
            setPingMs(rtt);
          } else if (data.event === 'init') {
            const payload = data.payload as ServerStatePayload;
            setQueueState(payload.queueState);
            setRobotState(payload.robotState);
            setShellyState(payload.shellyState);
            if (payload.motorCalibration) setMotorCalibration(payload.motorCalibration);
            setTabletsCount(payload.connectedTabletsCount || 1);
          } else if (data.event === 'state:update') {
            const payload = data.payload as ServerStatePayload;
            setQueueState(payload.queueState);
            setRobotState(payload.robotState);
            setShellyState(payload.shellyState);
            if (payload.motorCalibration) setMotorCalibration(payload.motorCalibration);
            setTabletsCount(payload.connectedTabletsCount || 1);
          } else if (data.event === 'timer:tick') {
            setQueueState((prev) => ({
              ...prev,
              timeRemainingSec: data.payload.timeRemainingSec,
              activePilotId: data.payload.activePilotId,
            }));
          } else if (data.event === 'shelly:update') {
            setShellyState((prev) => ({
              ...prev,
              isOn: data.payload.isOn,
              reachable: data.payload.reachable,
            }));
          } else if (data.event === 'robot:telemetry') {
            setRobotState((prev) => ({
              ...prev,
              batteryPercent: data.payload.batteryPercent ?? prev.batteryPercent,
              cpuTemp: data.payload.cpuTemp ?? prev.cpuTemp,
            }));
          } else if (data.event === 'robot:status') {
            setRobotState((prev) => ({
              ...prev,
              connected: Boolean(data.payload.connected),
              ip: data.payload.ip ?? prev.ip,
            }));
          } else if (data.event === 'drive:telemetry') {
            setLeftMotorSpeed(data.payload.left);
            setRightMotorSpeed(data.payload.right);
          } else if (data.event === 'tablets:count') {
            setTabletsCount(data.payload.count);
          } else if (data.event === 'emergency:stop') {
            setLeftMotorSpeed(0);
            setRightMotorSpeed(0);
            playEmergencyStop();
          }
        } catch {
          // Ignore parse errors
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      // disposed impedisce che la chiusura qui sotto programmi una riconnessione
      // (prima ogni cambio nome lasciava una seconda connessione aperta per sempre)
      disposed = true;
      clearTimeout(reconnectTimeout);
      clearInterval(pingInterval);
      const ws = wsRef.current;
      if (ws) {
        ws.onclose = null;
        ws.onerror = null;
        ws.onmessage = null;
        ws.close();
        wsRef.current = null;
      }
    };
  }, [myTabletId]);

  // Invio comandi motori limitato: il joystick genera 60-120 eventi/s, ognuno inoltrato
  // al robot e ritrasmesso a tutti i tablet. 20 comandi/s bastano e liberano il Wi-Fi.
  const DRIVE_SEND_INTERVAL_MS = 50;
  const lastSentDriveRef = useRef({ left: 0, right: 0, at: 0 });
  const driveTrailingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sendDrive = useCallback((left: number, right: number) => {
    lastSentDriveRef.current = { left, right, at: performance.now() };
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          event: 'drive:command',
          left,
          right,
        })
      );
    }
  }, []);

  const clearDriveTrailing = () => {
    if (driveTrailingTimerRef.current) {
      clearTimeout(driveTrailingTimerRef.current);
      driveTrailingTimerRef.current = null;
    }
  };

  useEffect(() => clearDriveTrailing, []);

  // Keepalive continuo (ogni 150ms) mentre il pilota tiene premuto il joystick o un tasto
  useEffect(() => {
    if (!isMyTurn) {
      activeDriveRef.current = { left: 0, right: 0 };
      lastSentDriveRef.current = { left: 0, right: 0, at: 0 };
      clearDriveTrailing();
      return;
    }
    const interval = setInterval(() => {
      const { left, right } = activeDriveRef.current;
      if (left !== 0 || right !== 0) {
        sendDrive(left, right);
      }
    }, 150);
    return () => clearInterval(interval);
  }, [isMyTurn, sendDrive]);

  // Actions
  const handleDriveCommand = useCallback(
    (left: number, right: number) => {
      const prev = activeDriveRef.current;
      activeDriveRef.current = { left, right };
      if (prev.left !== left || prev.right !== right) {
        setLeftMotorSpeed(left);
        setRightMotorSpeed(right);
      }

      const last = lastSentDriveRef.current;
      if (last.left === left && last.right === right) return;
      const wait = DRIVE_SEND_INTERVAL_MS - (performance.now() - last.at);
      if (wait <= 0) {
        clearDriveTrailing();
        sendDrive(left, right);
      } else if (!driveTrailingTimerRef.current) {
        // Invia comunque l'ultimo valore appena scade l'intervallo
        driveTrailingTimerRef.current = setTimeout(() => {
          driveTrailingTimerRef.current = null;
          const cur = activeDriveRef.current;
          const sent = lastSentDriveRef.current;
          if (cur.left !== sent.left || cur.right !== sent.right) {
            sendDrive(cur.left, cur.right);
          }
        }, wait);
      }
    },
    [sendDrive]
  );

  const handleStopDrive = useCallback(() => {
    activeDriveRef.current = { left: 0, right: 0 };
    setLeftMotorSpeed(0);
    setRightMotorSpeed(0);
    // Lo stop parte sempre subito, senza limitazioni
    clearDriveTrailing();
    sendDrive(0, 0);
  }, [sendDrive]);

  const handleEmergencyStop = () => {
    playEmergencyStop();
    handleStopDrive();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ event: 'drive:stop' }));
    }
  };

  const handleJoinQueue = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ event: 'queue:join' }));
    }
  };

  const handleLeaveQueue = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ event: 'queue:leave' }));
    }
  };

  const handleToggleShelly = async () => {
    try {
      const res = await fetch('/api/shelly/toggle', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        setShellyState((prev) => ({
          ...prev,
          isOn: data.isOn,
          reachable: data.reachable,
        }));
      }
    } catch {
      // Local fallback for demo
      setShellyState((prev) => ({ ...prev, isOn: !prev.isOn }));
    }
  };

  const handleUpdateTeacherConfig = async (config: {
    pin: string;
    shellyIp?: string;
    slotDurationSec?: number;
    maxSpeedPercent?: number;
    safeMode?: boolean;
    robotIp?: string;
    motorCalibration?: MotorCalibration;
  }) => {
    try {
      const res = await fetch('/api/admin/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      return res.ok;
    } catch {
      return false;
    }
  };

  const handleTestMotor = async (pin: string, left: number, right: number) => {
    try {
      const res = await fetch('/api/admin/test-motor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin, left, right, durationMs: 900 }),
      });
      return res.ok;
    } catch {
      return false;
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Header
        wsConnected={wsConnected}
        pingMs={pingMs}
        robotState={robotState}
        tabletsCount={tabletsCount}
        myTabletName={myTabletName}
        onSelectTabletName={handleSelectTabletName}
        onOpenDocs={() => setIsDocsOpen(true)}
        onOpenTeacherModal={() => setIsTeacherModalOpen(true)}
        onEmergencyStop={handleEmergencyStop}
      />

      <main className="flex-1 w-full max-w-[1400px] mx-auto px-4 sm:px-6 py-5 sm:py-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px] items-start content-start">
        <div className="flex flex-col gap-4 min-w-0">
          <VideoHud
            // Solo l'IP: una breve riconnessione WebSocket del robot non deve riavviare il video
            camStreamUrl={robotState.ip ? `http://${robotState.ip}:8081/stream.mjpg` : undefined}
            robotConnected={robotState.connected}
          />
          <QueueList queueState={queueState} myId={myTabletId} />
        </div>

        <aside className="bg-plate border-2 border-ink rounded-[8px] overflow-hidden grid md:grid-cols-2 md:grid-rows-[auto_1fr] lg:grid-cols-1 lg:grid-rows-none lg:sticky lg:top-4">
          <div className="border-rule md:border-r lg:border-r-0">
            <TurnPanel
            queueState={queueState}
            myId={myTabletId}
            serverOnline={wsConnected}
            roverOnline={robotState.connected}
            onJoinQueue={handleJoinQueue}
            onLeaveQueue={handleLeaveQueue}
            />
          </div>

          <section className="p-5 sm:p-6 border-t border-rule md:border-t-0 lg:border-t md:col-start-2 md:row-start-1 md:row-span-2 lg:col-start-auto lg:row-start-auto lg:row-span-1">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-narrow font-bold text-lg">Comandi</h2>
              <div className="flex rounded-[4px] border border-ink overflow-hidden text-sm" role="group" aria-label="Tipo di comandi">
                {(
                  [
                    ['joystick', 'Joystick'],
                    ['dpad', 'Tasti'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={controlMode === mode}
                    onClick={() => setControlMode(mode)}
                    className={`px-3 py-1.5 cursor-pointer ${
                      controlMode === mode ? 'bg-ink text-white font-semibold' : 'hover:bg-panel'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-5 flex justify-center">
              {controlMode === 'joystick' ? (
                <TouchJoystick enabled={canDrive} onDriveCommand={handleDriveCommand} onStop={handleStopDrive} />
              ) : (
                <DirectionalPad enabled={canDrive} onDriveCommand={handleDriveCommand} onStop={handleStopDrive} />
              )}
            </div>

            <div className="mt-5 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
              <MotorMeter label="Motore sinistro" value={leftMotorSpeed} />
              <MotorMeter label="Motore destro" value={rightMotorSpeed} />
            </div>
            <p className="mt-3 text-sm text-muted">
              Velocità limitata al {queueState.maxSpeedPercent}% per l&apos;Open Day.
            </p>
          </section>

          <div className="border-t border-rule md:border-r lg:border-r-0 flex flex-col justify-end">
            <ShellyCard shellyState={shellyState} onToggle={handleToggleShelly} />
          </div>
        </aside>
      </main>

      {/* Modals */}
      <TeacherSettingsModal
        isOpen={isTeacherModalOpen}
        onClose={() => setIsTeacherModalOpen(false)}
        queueState={queueState}
        shellyState={shellyState}
        robotState={robotState}
        motorCalibration={motorCalibration}
        onUpdateConfig={handleUpdateTeacherConfig}
        onTestMotor={handleTestMotor}
        onEmergencyStop={handleEmergencyStop}
      />

      <DocsGuideModal
        isOpen={isDocsOpen}
        onClose={() => setIsDocsOpen(false)}
      />
    </div>
  );
}

/** Barra di un motore: dal centro verso destra in avanti, verso sinistra in retromarcia. */
function MotorMeter({ label, value }: { label: string; value: number }) {
  const pct = Math.min(100, Math.abs(value)) / 2;
  return (
    <>
      <span className="text-muted">{label}</span>
      <div
        className="relative h-2.5 bg-panel border border-rule"
        role="meter"
        aria-label={label}
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-valuenow={value}
      >
        <div className="absolute inset-y-0 left-1/2 w-px bg-rule" />
        <div
          className="absolute inset-y-0 bg-ink"
          style={value >= 0 ? { left: '50%', width: `${pct}%` } : { right: '50%', width: `${pct}%` }}
        />
      </div>
    </>
  );
}
