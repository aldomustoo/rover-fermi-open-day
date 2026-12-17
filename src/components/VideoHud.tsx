import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { startMjpegStream, type MjpegStatus } from '../services/mjpegStream';

interface VideoHudProps {
  camStreamUrl?: string;
  robotConnected: boolean;
}

export const VideoHud: React.FC<VideoHudProps> = ({ camStreamUrl, robotConnected }) => {
  const [streamStatus, setStreamStatus] = useState<MjpegStatus>('idle');
  const [streamFps, setStreamFps] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const videoCanvasRef = useRef<HTMLCanvasElement>(null);
  const isLive = Boolean(camStreamUrl) && streamStatus === 'live';

  // Stream MJPEG letto via fetch: chiusura esplicita della connessione, watchdog
  // anti-blocco e riconnessione automatica (vedi services/mjpegStream.ts)
  useEffect(() => {
    const canvas = videoCanvasRef.current;
    if (!camStreamUrl || !canvas) {
      setStreamStatus('idle');
      return;
    }
    const stop = startMjpegStream({
      url: camStreamUrl,
      canvas,
      onStatus: setStreamStatus,
      onFps: setStreamFps,
    });
    return () => {
      stop();
      setStreamStatus('idle');
    };
  }, [camStreamUrl]);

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
  if (camStreamUrl && (streamStatus === 'stalled' || streamStatus === 'error')) {
    waitingMessage = 'Il video si è interrotto. Mi sto ricollegando al rover…';
  } else if (camStreamUrl && streamStatus === 'connecting') {
    waitingMessage = 'Collegamento alla telecamera del rover…';
  } else if (camStreamUrl && !robotConnected) {
    waitingMessage = 'Il rover non risponde. Controlla che sia acceso.';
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
          <span className="text-[#9da19b]">{streamFps} fotogrammi/s</span>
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
