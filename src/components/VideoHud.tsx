import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { startMjpegStream, type MjpegStatus } from '../services/mjpegStream';

interface VideoHudProps {
  /** Indirizzo base della telecamera del rover, es. http://192.168.1.50:8081 */
  camBaseUrl?: string;
  robotConnected: boolean;
}

/**
 * Tentativi falliti (senza mai ricevere un fotogramma, con il rover collegato)
 * dopo i quali si passa al semplice <img>: rete di sicurezza per browser in cui
 * la lettura via fetch non funziona.
 */
const FAILURES_BEFORE_IMG_FALLBACK = 2;

export const VideoHud: React.FC<VideoHudProps> = ({ camBaseUrl, robotConnected }) => {
  const [streamStatus, setStreamStatus] = useState<MjpegStatus>('idle');
  const [streamFps, setStreamFps] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mode, setMode] = useState<'fetch' | 'img'>('fetch');
  const [imgTick, setImgTick] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const videoCanvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const robotConnectedRef = useRef(robotConnected);
  robotConnectedRef.current = robotConnected;
  const isLive = Boolean(camBaseUrl) && streamStatus === 'live';

  // Nuovo indirizzo del rover: si riparte dal lettore principale
  useEffect(() => {
    setMode('fetch');
  }, [camBaseUrl]);

  // Lettore principale: fetch + AbortController, watchdog anti-blocco e
  // riconnessione automatica (vedi services/mjpegStream.ts).
  // /stream.bin per primo (funziona anche su iPad/Safari), /stream.mjpg se il Pi
  // non è ancora aggiornato.
  useEffect(() => {
    const canvas = videoCanvasRef.current;
    if (!camBaseUrl || !canvas || mode !== 'fetch') {
      if (mode === 'fetch') setStreamStatus('idle');
      return;
    }
    let everLive = false;
    let failures = 0;
    const stop = startMjpegStream({
      urls: [`${camBaseUrl}/stream.bin`, `${camBaseUrl}/stream.mjpg`],
      canvas,
      onStatus: (status) => {
        setStreamStatus(status);
        if (status === 'live') everLive = true;
        if ((status === 'stalled' || status === 'error') && !everLive && robotConnectedRef.current) {
          failures++;
          if (failures >= FAILURES_BEFORE_IMG_FALLBACK) setMode('img');
        }
      },
      onFps: setStreamFps,
    });
    return () => {
      stop();
      setStreamStatus('idle');
    };
  }, [camBaseUrl, mode]);

  // Rete di sicurezza: semplice <img> MJPEG. Lo src viene svuotato esplicitamente
  // alla chiusura, altrimenti il browser può tenere aperta la connessione.
  useEffect(() => {
    const img = imgRef.current;
    if (mode !== 'img' || !camBaseUrl || !img) return;
    setStreamStatus('connecting');
    img.src = `${camBaseUrl}/stream.mjpg?t=${Date.now()}-${imgTick}`;
    const check = setInterval(() => {
      if (img.naturalWidth > 0) setStreamStatus('live');
    }, 1000);
    return () => {
      clearInterval(check);
      img.removeAttribute('src');
      img.src = '';
    };
  }, [mode, camBaseUrl, imgTick]);

  const handleImgError = () => {
    if (mode !== 'img') return;
    setStreamStatus('error');
    setTimeout(() => setImgTick((t) => t + 1), 2000);
  };

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  };

  let waitingMessage = 'Il video arriva appena il rover si collega al server.';
  if (camBaseUrl && !robotConnected) {
    waitingMessage = 'Il rover non risponde. Controlla che sia acceso.';
  } else if (camBaseUrl && (streamStatus === 'stalled' || streamStatus === 'error')) {
    waitingMessage = 'Il video si è interrotto. Mi sto ricollegando al rover…';
  } else if (camBaseUrl && streamStatus === 'connecting') {
    waitingMessage = 'Collegamento alla telecamera del rover…';
  }

  return (
    <div
      ref={containerRef}
      className="relative w-full aspect-video bg-monitor rounded-[10px] border-[6px] border-ink overflow-hidden"
    >
      <canvas
        ref={videoCanvasRef}
        width={960}
        height={540}
        aria-label="Video in diretta dalla telecamera del rover"
        className={`absolute inset-0 w-full h-full object-contain ${isLive && mode === 'fetch' ? '' : 'invisible'}`}
      />
      {mode === 'img' && (
        <img
          ref={imgRef}
          alt="Video in diretta dalla telecamera del rover"
          onLoad={() => setStreamStatus('live')}
          onError={handleImgError}
          className={`absolute inset-0 w-full h-full object-contain ${isLive ? '' : 'invisible'}`}
        />
      )}

      {!isLive && (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <p className="max-w-sm text-center text-base sm:text-lg text-[#c9ccc6]" role="status">
            {waitingMessage}
          </p>
        </div>
      )}

      {isLive && (
        <div className="absolute left-3 bottom-3 flex items-center gap-2 px-2.5 py-1 rounded-[4px] bg-monitor/70 text-white text-sm">
          <span className="lamp bg-stop" />
          <span>In diretta</span>
          {mode === 'fetch' && <span className="text-[#9da19b]">{streamFps} fotogrammi/s</span>}
        </div>
      )}

      <button
        type="button"
        onClick={toggleFullscreen}
        className="absolute right-3 top-3 p-2 rounded-[4px] bg-monitor/70 text-white hover:bg-monitor cursor-pointer"
        aria-label={isFullscreen ? 'Esci da schermo intero' : 'Video a schermo intero'}
        title={isFullscreen ? 'Esci da schermo intero' : 'Video a schermo intero'}
      >
        {isFullscreen ? <Minimize2 className="w-5 h-5" aria-hidden /> : <Maximize2 className="w-5 h-5" aria-hidden />}
      </button>
    </div>
  );
};
