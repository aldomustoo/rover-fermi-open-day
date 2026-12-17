import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, RotateCw } from 'lucide-react';

interface VideoHudProps {
  /** Indirizzo base della telecamera del rover, es. http://192.168.1.50:8081 */
  camBaseUrl?: string;
  robotConnected: boolean;
}

type StreamStatus = 'idle' | 'connecting' | 'live' | 'error';

/**
 * Identificativo di questa pagina, inviato al Pi con ogni richiesta video.
 * Quando la pagina apre una nuova connessione (riconnessione), il Pi chiude
 * quella vecchia con lo stesso identificativo: niente connessioni fantasma,
 * anche se più tablet arrivano al Pi con lo stesso IP (router/NAT).
 */
const PAGE_STREAM_ID = Math.random().toString(36).slice(2, 10);

/** Nuovo tentativo dopo un errore di caricamento del video. */
const RETRY_DELAY_MS = 1500;
/**
 * Alcuni browser segnalano "load" a ogni fotogramma MJPEG: lì si può capire se
 * lo stream si è fermato. Dove "load" arriva una volta sola il controllo resta spento.
 */
const STALL_TIMEOUT_MS = 6000;

/**
 * Video della telecamera con un semplice <img> MJPEG, il metodo che funziona
 * su tutti i tablet (Safari/WebKit compreso). Lo src viene sempre svuotato in
 * modo esplicito prima di cambiarlo o di smontare l'immagine, così il browser
 * chiude davvero la connessione precedente.
 */
export const VideoHud: React.FC<VideoHudProps> = ({ camBaseUrl, robotConnected }) => {
  const [status, setStatus] = useState<StreamStatus>('idle');
  const [attempt, setAttempt] = useState(0);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const loadCountRef = useRef(0);
  const lastLoadAtRef = useRef(0);
  const isLive = Boolean(camBaseUrl) && status === 'live';

  const reconnect = useCallback(() => setAttempt((n) => n + 1), []);

  // Apre lo stream; alla chiusura (nuovo tentativo, nuovo indirizzo, pagina
  // nascosta, smontaggio) svuota lo src per chiudere la connessione.
  useEffect(() => {
    const img = imgRef.current;
    if (!img || !camBaseUrl || !pageVisible) {
      setStatus('idle');
      return;
    }
    loadCountRef.current = 0;
    lastLoadAtRef.current = 0;
    setStatus('connecting');
    img.src = `${camBaseUrl}/stream.mjpg?cid=${PAGE_STREAM_ID}&n=${attempt}`;

    const check = setInterval(() => {
      if (img.naturalWidth > 0) setStatus((s) => (s === 'connecting' ? 'live' : s));
      // Watchdog solo dove "load" arriva a ogni fotogramma
      if (loadCountRef.current >= 3 && performance.now() - lastLoadAtRef.current > STALL_TIMEOUT_MS) {
        setAttempt((n) => n + 1);
      }
    }, 1000);

    return () => {
      clearInterval(check);
      img.removeAttribute('src');
      img.src = '';
    };
  }, [camBaseUrl, attempt, pageVisible]);

  // Dopo un errore si riprova da soli
  useEffect(() => {
    if (status !== 'error') return;
    const timer = setTimeout(reconnect, RETRY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [status, reconnect]);

  // Tablet in standby: chiude lo stream e lascia la banda agli altri.
  // Wi-Fi tornato: riconnessione immediata.
  useEffect(() => {
    const onVisibility = () => setPageVisible(!document.hidden);
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [reconnect]);

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const handleLoad = () => {
    loadCountRef.current += 1;
    lastLoadAtRef.current = performance.now();
    setStatus('live');
  };

  const handleError = () => {
    // Un errore dopo aver svuotato lo src non è un vero errore
    if (!imgRef.current?.getAttribute('src')) return;
    setStatus('error');
  };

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
  } else if (camBaseUrl && status === 'error') {
    waitingMessage = 'Il video si è interrotto. Mi sto ricollegando al rover…';
  } else if (camBaseUrl && status === 'connecting') {
    waitingMessage = 'Collegamento alla telecamera del rover…';
  }

  return (
    <div
      ref={containerRef}
      className="relative w-full aspect-video bg-monitor rounded-[10px] border-[6px] border-ink overflow-hidden"
    >
      <img
        ref={imgRef}
        alt="Video in diretta dalla telecamera del rover"
        onLoad={handleLoad}
        onError={handleError}
        className={`absolute inset-0 w-full h-full object-contain ${isLive ? '' : 'invisible'}`}
      />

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
        </div>
      )}

      <div className="absolute right-3 top-3 flex gap-2">
        {camBaseUrl && (
          <button
            type="button"
            onClick={reconnect}
            className="p-2 rounded-[4px] bg-monitor/70 text-white hover:bg-monitor cursor-pointer"
            aria-label="Ricollega il video"
            title="Ricollega il video"
          >
            <RotateCw className="w-5 h-5" aria-hidden />
          </button>
        )}
        <button
          type="button"
          onClick={toggleFullscreen}
          className="p-2 rounded-[4px] bg-monitor/70 text-white hover:bg-monitor cursor-pointer"
          aria-label={isFullscreen ? 'Esci da schermo intero' : 'Video a schermo intero'}
          title={isFullscreen ? 'Esci da schermo intero' : 'Video a schermo intero'}
        >
          {isFullscreen ? <Minimize2 className="w-5 h-5" aria-hidden /> : <Maximize2 className="w-5 h-5" aria-hidden />}
        </button>
      </div>
    </div>
  );
};
