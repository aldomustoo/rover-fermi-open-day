/**
 * Ripetitore video della telecamera del rover.
 *
 * Il Raspberry Pi 3B ha un Wi-Fi a 2,4 GHz con una sola antenna: se ogni tablet
 * scarica il video direttamente dal Pi, il Pi deve trasmettere una copia per tablet
 * (6 x ~5,5 Mbps = ~33 Mbps), più di quanto il suo Wi-Fi regga. Dopo pochi minuti
 * la rete del Pi si satura e si bloccano video E comandi.
 *
 * Qui il server apre UNA sola connessione verso il Pi e ridistribuisce i fotogrammi
 * ai tablet (GET /camera.mjpg). Il Pi trasmette sempre una sola copia, qualunque sia
 * il numero di tablet.
 *
 * - Ogni tablet riceve sempre l'ultimo fotogramma: un tablet lento salta fotogrammi
 *   invece di accumulare ritardo, e non rallenta gli altri.
 * - Se il Pi si blocca, il server si ricollega da solo: i tablet restano collegati e
 *   il video riprende senza ricaricare la pagina.
 * - Un tablet sparito (standby, fuori copertura) viene scollegato dopo pochi secondi.
 */
import http from 'http';
import type { IncomingMessage, ServerResponse } from 'http';

const UPSTREAM_STALL_MS = 5000; // nessun dato dal Pi per 5 s -> ricollega
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 5000;
const IDLE_CLOSE_MS = 15000; // nessun tablet per 15 s -> chiude la connessione col Pi
const VIEWER_BLOCKED_MAX_MS = 15000; // tablet che non riceve nulla per 15 s = connessione morta
const VIEWER_MAX = 40; // oltre, le nuove richieste ricevono 503
const FRESH_FRAME_MS = 3000; // al nuovo tablet si manda subito l'ultimo fotogramma se recente
const MAX_HEADER_BYTES = 16 * 1024;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

const CRLF = Buffer.from('\r\n');
const HEADER_END = Buffer.from('\r\n\r\n');

interface Viewer {
  res: ServerResponse;
  cid: string;
  ip: string;
  since: number;
  blockedSince: number;
  framesSent: number;
}

export interface CameraRelayOptions {
  getRobotIp: () => string | undefined;
  camPort: number;
  log?: (msg: string) => void;
}

export function createCameraRelay({ getRobotIp, camPort, log = console.log }: CameraRelayOptions) {
  const viewers = new Set<Viewer>();

  let upstreamReq: http.ClientRequest | null = null;
  let upstreamIp: string | undefined;
  let upstreamConnected = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let reconnectDelay = RECONNECT_MIN_MS;
  let lastViewerAt = 0;
  let upstreamConnects = 0;

  let latestPart: Buffer | null = null; // fotogramma già impacchettato per multipart
  let latestFrameAt = 0;
  let frameCount = 0;
  const recentFrameTimes: number[] = [];

  // ---------------------------------------------------------------------------
  // Distribuzione ai tablet
  // ---------------------------------------------------------------------------
  function packFrame(jpeg: Buffer): Buffer {
    const head = Buffer.from(
      `--FRAME\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
      'latin1',
    );
    return Buffer.concat([head, jpeg, CRLF]);
  }

  function sendTo(v: Viewer, part: Buffer) {
    if (v.res.destroyed || v.res.writableEnded) return;
    if (v.res.writableNeedDrain) {
      // Il tablet non ha ancora ricevuto il fotogramma precedente: salta questo
      if (!v.blockedSince) v.blockedSince = Date.now();
      return;
    }
    const ok = v.res.write(part);
    v.framesSent += 1;
    if (!ok && !v.blockedSince) v.blockedSince = Date.now();
  }

  function onFrame(jpeg: Buffer) {
    const now = Date.now();
    latestPart = packFrame(jpeg);
    latestFrameAt = now;
    frameCount += 1;
    recentFrameTimes.push(now);
    while (recentFrameTimes.length && now - recentFrameTimes[0] > 5000) recentFrameTimes.shift();
    reconnectDelay = RECONNECT_MIN_MS;
    for (const v of viewers) sendTo(v, latestPart);
  }

  function dropViewer(v: Viewer, reason: string) {
    if (!viewers.delete(v)) return;
    log(`[camera] tablet ${v.ip} scollegato (${reason}), tablet collegati: ${viewers.size}`);
    try {
      v.res.destroy();
    } catch {
      // già chiuso
    }
  }

  function handleViewer(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://relay.local');
    const cid = (url.searchParams.get('cid') || '').slice(0, 64);
    const ip = (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');

    if (viewers.size >= VIEWER_MAX) {
      log(`[camera] troppi tablet collegati (${viewers.size}), richiesta di ${ip} rifiutata`);
      res.writeHead(503, { 'Cache-Control': 'no-store', 'Retry-After': '2' });
      res.end();
      return;
    }

    // La stessa pagina si ricollega: chiudi subito la sua connessione precedente
    if (cid) {
      for (const old of viewers) {
        if (old.cid === cid) dropViewer(old, 'sostituito dalla nuova connessione della stessa pagina');
      }
    }

    // Niente chunked encoding: stream delimitato dalla chiusura, come quello del Pi
    res.removeHeader('Transfer-Encoding');
    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=FRAME',
      'Cache-Control': 'no-cache, no-store, must-revalidate, private',
      Pragma: 'no-cache',
      Expires: '0',
      Connection: 'close',
      'X-Accel-Buffering': 'no',
    });
    req.socket.setNoDelay(true);
    req.socket.setKeepAlive(true, 5000);

    const v: Viewer = { res, cid, ip, since: Date.now(), blockedSince: 0, framesSent: 0 };
    viewers.add(v);
    lastViewerAt = Date.now();
    log(`[camera] nuovo tablet ${ip}, tablet collegati: ${viewers.size}`);

    res.on('drain', () => {
      v.blockedSince = 0;
    });
    res.on('close', () => {
      if (viewers.delete(v)) {
        log(`[camera] tablet ${ip} disconnesso, tablet collegati: ${viewers.size}`);
      }
    });
    res.on('error', () => {
      // gestito da 'close'
    });

    if (latestPart && Date.now() - latestFrameAt < FRESH_FRAME_MS) sendTo(v, latestPart);
    ensureUpstream();
  }

  // ---------------------------------------------------------------------------
  // Connessione unica verso il Raspberry Pi
  // ---------------------------------------------------------------------------
  function closeUpstream() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (upstreamReq) {
      const req = upstreamReq;
      upstreamReq = null;
      req.destroy();
    }
    if (upstreamConnected) log('[camera] connessione con il Raspberry chiusa');
    upstreamConnected = false;
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      ensureUpstream();
    }, delay);
  }

  function ensureUpstream() {
    if (upstreamReq || reconnectTimer) return;
    if (viewers.size === 0) return;
    const ip = getRobotIp();
    if (!ip) return;

    upstreamIp = ip;
    const target = `http://${ip}:${camPort}/stream.mjpg?cid=server-relay`;
    let buf: Buffer = Buffer.alloc(0);

    const req = http.get(target, { agent: false, timeout: UPSTREAM_STALL_MS }, (res) => {
      if (res.statusCode !== 200) {
        log(`[camera] il Raspberry ha risposto ${res.statusCode} a ${target}`);
        res.resume();
        req.destroy();
        return;
      }
      upstreamConnected = true;
      upstreamConnects += 1;
      log(`[camera] collegato al video del Raspberry ${target}`);

      res.on('data', (chunk: Buffer) => {
        if (upstreamReq !== req) return;
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        buf = parseParts(buf, onFrame);
      });
      res.on('error', () => {
        // gestito da 'close'
      });
    });

    req.on('timeout', () => {
      log(`[camera] nessun fotogramma dal Raspberry per ${UPSTREAM_STALL_MS / 1000} s, mi ricollego`);
      req.destroy();
    });
    req.on('error', (err) => {
      if (upstreamReq === req) log(`[camera] errore collegamento video Raspberry (${target}): ${err.message}`);
    });
    req.on('close', () => {
      if (upstreamReq !== req) return; // chiusura voluta
      upstreamReq = null;
      if (upstreamConnected) log('[camera] video del Raspberry interrotto, mi ricollego');
      upstreamConnected = false;
      scheduleReconnect();
    });

    upstreamReq = req;
  }

  // Controllo periodico: IP del rover cambiato, tablet morti, connessione inutilizzata
  const tick = setInterval(() => {
    const now = Date.now();

    for (const v of viewers) {
      if (v.blockedSince && now - v.blockedSince > VIEWER_BLOCKED_MAX_MS) {
        dropViewer(v, `non riceve dati da ${Math.round((now - v.blockedSince) / 1000)} s`);
      }
    }

    if (viewers.size > 0) lastViewerAt = now;

    const ip = getRobotIp();
    if ((upstreamReq || reconnectTimer) && ip !== upstreamIp) {
      log(`[camera] indirizzo del rover cambiato (${upstreamIp} -> ${ip}), mi ricollego`);
      closeUpstream();
      reconnectDelay = RECONNECT_MIN_MS;
    }

    if (viewers.size === 0 && (upstreamReq || reconnectTimer) && now - lastViewerAt > IDLE_CLOSE_MS) {
      closeUpstream();
    }

    ensureUpstream();
  }, 1000);
  tick.unref();

  function status() {
    const now = Date.now();
    return {
      robotIp: getRobotIp() ?? null,
      upstreamConnected,
      upstreamConnects,
      fps: Math.round((recentFrameTimes.filter((t) => now - t <= 5000).length / 5) * 10) / 10,
      lastFrameAgeMs: latestFrameAt ? now - latestFrameAt : null,
      framesReceived: frameCount,
      viewers: [...viewers].map((v) => ({
        ip: v.ip,
        connectedSec: Math.round((now - v.since) / 1000),
        framesSent: v.framesSent,
        blockedMs: v.blockedSince ? now - v.blockedSince : 0,
      })),
    };
  }

  function close() {
    clearInterval(tick);
    closeUpstream();
    for (const v of viewers) dropViewer(v, 'arresto server');
  }

  return { handleViewer, status, close };
}

/**
 * Estrae i fotogrammi JPEG da uno stream multipart/x-mixed-replace.
 * Restituisce i byte non ancora consumati.
 */
export function parseParts(input: Buffer, onFrame: (jpeg: Buffer) => void): Buffer {
  let buf = input;
  for (;;) {
    // Salta CR/LF tra una parte e l'altra
    let start = 0;
    while (start < buf.length && (buf[start] === 0x0d || buf[start] === 0x0a)) start += 1;
    if (start > 0) buf = buf.subarray(start);
    if (buf.length === 0) return buf;

    const headerEnd = buf.indexOf(HEADER_END);
    if (headerEnd === -1) {
      // Intestazione incompleta: aspetta altri dati (o scarta se è spazzatura)
      return buf.length > MAX_HEADER_BYTES ? Buffer.alloc(0) : buf;
    }
    if (headerEnd > MAX_HEADER_BYTES) {
      buf = buf.subarray(headerEnd + HEADER_END.length);
      continue;
    }

    const header = buf.subarray(0, headerEnd).toString('latin1');
    const bodyStart = headerEnd + HEADER_END.length;
    const lenMatch = /content-length:\s*(\d+)/i.exec(header);

    let bodyEnd: number;
    if (lenMatch) {
      const len = parseInt(lenMatch[1], 10);
      if (len <= 0 || len > MAX_FRAME_BYTES) {
        buf = buf.subarray(bodyStart);
        continue;
      }
      bodyEnd = bodyStart + len;
      if (buf.length < bodyEnd) return buf; // fotogramma incompleto
    } else {
      // Senza Content-Length: il JPEG finisce con FF D9
      const eoi = buf.indexOf(Buffer.from([0xff, 0xd9]), bodyStart);
      if (eoi === -1) return buf.length > MAX_FRAME_BYTES ? Buffer.alloc(0) : buf;
      bodyEnd = eoi + 2;
    }

    const body = buf.subarray(bodyStart, bodyEnd);
    if (body.length > 2 && body[0] === 0xff && body[1] === 0xd8) {
      // Copia: il buffer di ricezione viene riutilizzato
      onFrame(Buffer.from(body));
    }
    buf = buf.subarray(bodyEnd);
  }
}
