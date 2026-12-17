/**
 * Lettore MJPEG robusto per i tablet.
 *
 * Perché non un semplice <img src="...stream.mjpg">:
 * - se il flusso si ferma (Wi-Fi saturo, tablet in standby, roaming) l'<img> resta
 *   congelato sull'ultimo frame e NON genera mai onError → nessun retry automatico;
 * - togliere l'<img> dal DOM o cambiarne lo src non chiude sempre la connessione:
 *   le connessioni "fantasma" restano aperte, continuano a scaricare video e
 *   occupano gli slot (max 6 per host) del browser → servono spegnere il Wi-Fi e
 *   ricaricare più volte per sbloccare.
 *
 * Qui lo stream è letto con fetch + AbortController: la connessione viene chiusa
 * sempre in modo esplicito, un watchdog rileva i blocchi (nessun frame per N secondi)
 * e riconnette da solo, e lo stream si sospende quando il tablet va in standby.
 */

export type MjpegStatus = 'idle' | 'connecting' | 'live' | 'stalled' | 'error';

export interface MjpegStreamOptions {
  /**
   * Indirizzi da provare a rotazione finché uno non consegna un fotogramma;
   * da quel momento si resta su quello. Serve per i Pi non aggiornati che non
   * hanno /stream.bin (rispondono 404 senza CORS, che fetch vede come errore).
   */
  urls: string[];
  canvas: HTMLCanvasElement;
  onStatus?: (status: MjpegStatus) => void;
  onFps?: (fps: number) => void;
  /** Nessun frame per questo tempo = stream bloccato → riconnessione (ms). */
  stallTimeoutMs?: number;
  /** Tempo massimo per ricevere il primo frame dopo la connessione (ms). */
  connectTimeoutMs?: number;
}

const HEADER_END = [13, 10, 13, 10]; // \r\n\r\n
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

function indexOfSeq(buf: Uint8Array, seq: number[], from = 0): number {
  const last = buf.length - seq.length;
  outer: for (let i = from; i <= last; i++) {
    for (let j = 0; j < seq.length; j++) {
      if (buf[i + j] !== seq[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function indexOfMarker(buf: Uint8Array, a: number, b: number, from = 0): number {
  for (let i = from; i < buf.length - 1; i++) {
    if (buf[i] === a && buf[i + 1] === b) return i;
  }
  return -1;
}

/** Estrae i JPEG completi da un flusso multipart/x-mixed-replace. */
class MultipartJpegParser {
  private buf = new Uint8Array(0);

  push(chunk: Uint8Array, onFrame: (jpeg: Uint8Array) => void) {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.length);
    this.buf = merged;

    for (;;) {
      const frame = this.nextFrame();
      if (!frame) break;
      onFrame(frame);
    }

    // Protezione: dati non riconosciuti non devono far crescere il buffer all'infinito
    if (this.buf.length > MAX_BUFFER_BYTES) this.buf = new Uint8Array(0);
  }

  private nextFrame(): Uint8Array | null {
    const buf = this.buf;
    const soi = indexOfMarker(buf, 0xff, 0xd8);
    if (soi < 0) return null;

    // Preferisce Content-Length (inviato dal Pi): taglio esatto senza scansione del JPEG
    const headerEnd = indexOfSeq(buf, HEADER_END);
    if (headerEnd >= 0 && headerEnd < soi) {
      const headerText = new TextDecoder('ascii').decode(buf.subarray(0, headerEnd));
      const match = /content-length:\s*(\d+)/i.exec(headerText);
      const start = headerEnd + HEADER_END.length;
      if (match && start === soi) {
        const len = parseInt(match[1], 10);
        if (buf.length < start + len) return null;
        const jpeg = buf.slice(start, start + len);
        this.buf = buf.slice(start + len);
        return jpeg;
      }
    }

    // Fallback: cerca il marker di fine immagine (FFD9)
    const eoi = indexOfMarker(buf, 0xff, 0xd9, soi + 2);
    if (eoi < 0) return null;
    const jpeg = buf.slice(soi, eoi + 2);
    this.buf = buf.slice(eoi + 2);
    return jpeg;
  }
}

/** Avvia lo stream; restituisce una funzione che lo chiude definitivamente. */
export function startMjpegStream(opts: MjpegStreamOptions): () => void {
  const { canvas, onStatus, onFps } = opts;
  const urls = opts.urls.filter(Boolean);
  let urlIndex = 0;
  let urlLocked = false;
  let frameThisAttempt = false;
  let useImageBitmap = typeof createImageBitmap === 'function';
  const stallTimeoutMs = opts.stallTimeoutMs ?? 4000;
  const connectTimeoutMs = opts.connectTimeoutMs ?? 6000;
  const ctx = canvas.getContext('2d');

  let disposed = false;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  let backoffMs = 500;
  let status: MjpegStatus = 'idle';
  let connectedAt = 0;
  let lastFrameAt = 0;
  let framesThisSecond = 0;
  let fpsWindowStart = 0;

  // Decodifica: se il tablet è più lento dello stream si tiene solo l'ultimo frame
  let decoding = false;
  let pendingJpeg: Uint8Array | null = null;

  const setStatus = (next: MjpegStatus) => {
    if (status === next) return;
    status = next;
    onStatus?.(next);
  };

  const drawSource = (source: CanvasImageSource, w: number, h: number) => {
    if (!ctx || w === 0 || h === 0) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(source, 0, 0, w, h);
  };

  const decodeJpeg = async (jpeg: Uint8Array) => {
    const blob = new Blob([jpeg as BlobPart], { type: 'image/jpeg' });
    if (useImageBitmap) {
      try {
        const bitmap = await createImageBitmap(blob);
        try {
          drawSource(bitmap, bitmap.width, bitmap.height);
        } finally {
          bitmap.close();
        }
        return;
      } catch {
        // Alcune versioni di Safari non decodificano JPEG con createImageBitmap
        useImageBitmap = false;
      }
    }
    // Fallback per browser datati o senza createImageBitmap funzionante
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = objectUrl;
      await img.decode();
      drawSource(img, img.naturalWidth, img.naturalHeight);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const pumpDecode = async () => {
    if (decoding) return;
    decoding = true;
    try {
      while (pendingJpeg && !disposed) {
        const jpeg = pendingJpeg;
        pendingJpeg = null;
        try {
          await decodeJpeg(jpeg);
        } catch {
          // Frame corrotto: si salta e si passa al prossimo
        }
      }
    } finally {
      decoding = false;
    }
  };

  const handleFrame = (jpeg: Uint8Array) => {
    const now = performance.now();
    lastFrameAt = now;
    backoffMs = 500;
    frameThisAttempt = true;
    urlLocked = true;
    setStatus('live');

    framesThisSecond++;
    if (now - fpsWindowStart >= 1000) {
      onFps?.(Math.round((framesThisSecond * 1000) / (now - fpsWindowStart)));
      framesThisSecond = 0;
      fpsWindowStart = now;
    }

    pendingJpeg = jpeg;
    void pumpDecode();
  };

  const abortCurrent = () => {
    if (controller) {
      controller.abort();
      controller = null;
    }
  };

  const scheduleReconnect = (reason: MjpegStatus) => {
    abortCurrent();
    if (disposed) return;
    if (!urlLocked && !frameThisAttempt && urls.length > 1) {
      urlIndex = (urlIndex + 1) % urls.length;
    }
    setStatus(reason);
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, backoffMs);
    backoffMs = Math.min(backoffMs * 2, 5000);
  };

  async function connect() {
    retryTimer = null;
    if (disposed) return;
    if (typeof document !== 'undefined' && document.hidden) {
      setStatus('idle');
      return; // riparte con visibilitychange
    }

    abortCurrent();
    const myController = new AbortController();
    controller = myController;
    setStatus('connecting');
    connectedAt = performance.now();
    lastFrameAt = 0;
    fpsWindowStart = connectedAt;
    framesThisSecond = 0;

    const url = urls[urlIndex];
    frameThisAttempt = false;
    const sep = url.includes('?') ? '&' : '?';
    try {
      const res = await fetch(`${url}${sep}t=${Date.now()}`, {
        cache: 'no-store',
        mode: 'cors',
        signal: myController.signal,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

      const reader = res.body.getReader();
      const parser = new MultipartJpegParser();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) parser.push(value, handleFrame);
      }
      // Il Pi ha chiuso lo stream (riavvio, limite client...): riconnessione
      if (controller === myController) scheduleReconnect('stalled');
    } catch {
      if (controller === myController) scheduleReconnect('error');
    }
  }

  // Watchdog: un flusso fermo non genera errori, va rilevato a tempo
  watchdog = setInterval(() => {
    if (disposed || !controller) return;
    const now = performance.now();
    if (lastFrameAt === 0) {
      if (now - connectedAt > connectTimeoutMs) scheduleReconnect('stalled');
    } else if (now - lastFrameAt > stallTimeoutMs) {
      scheduleReconnect('stalled');
    }
  }, 1000);

  // Tablet in standby / scheda nascosta: chiude lo stream e libera banda per gli altri
  const onVisibility = () => {
    if (document.hidden) {
      abortCurrent();
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      setStatus('idle');
    } else if (!controller) {
      backoffMs = 500;
      if (retryTimer) clearTimeout(retryTimer);
      void connect();
    }
  };

  // Wi-Fi tornato: riconnessione immediata senza attendere il backoff
  const onOnline = () => {
    backoffMs = 500;
    if (retryTimer) clearTimeout(retryTimer);
    void connect();
  };

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);
  window.addEventListener('pagehide', abortCurrent);

  void connect();

  return () => {
    disposed = true;
    abortCurrent();
    if (retryTimer) clearTimeout(retryTimer);
    if (watchdog) clearInterval(watchdog);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('pagehide', abortCurrent);
    pendingJpeg = null;
  };
}
