import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Radio, Compass, BatteryCharging, Gauge, Maximize2, RotateCw } from 'lucide-react';
import type { RobotState } from '../types';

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

interface VideoHudProps {
  robotState: RobotState;
  isMyTurn: boolean;
  activePilotName: string | null;
  timeRemainingSec: number;
  camStreamUrl?: string;
  leftMotorSpeed: number;
  rightMotorSpeed: number;
}

export const VideoHud: React.FC<VideoHudProps> = ({
  robotState,
  isMyTurn,
  activePilotName,
  timeRemainingSec,
  camStreamUrl,
  leftMotorSpeed,
  rightMotorSpeed,
}) => {
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('idle');
  const [attempt, setAttempt] = useState(0);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const loadCountRef = useRef(0);
  const lastLoadAtRef = useRef(0);
  const [heading, setHeading] = useState(142);
  const isLive = Boolean(camStreamUrl) && streamStatus === 'live';
  const isReconnecting = Boolean(camStreamUrl) && streamStatus === 'error';

  const reconnect = useCallback(() => setAttempt((n) => n + 1), []);

  // Video con un semplice <img> MJPEG (funziona su tutti i tablet, Safari compreso).
  // Lo src viene sempre svuotato prima di cambiarlo o di smontare l'immagine,
  // così il browser chiude davvero la connessione precedente.
  useEffect(() => {
    const img = imgRef.current;
    if (!img || !camStreamUrl || !pageVisible) {
      setStreamStatus('idle');
      return;
    }
    loadCountRef.current = 0;
    lastLoadAtRef.current = 0;
    setStreamStatus('connecting');
    const sep = camStreamUrl.includes('?') ? '&' : '?';
    img.src = `${camStreamUrl}${sep}cid=${PAGE_STREAM_ID}&n=${attempt}`;

    const check = setInterval(() => {
      if (img.naturalWidth > 0) setStreamStatus((s) => (s === 'connecting' ? 'live' : s));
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
  }, [camStreamUrl, attempt, pageVisible]);

  // Dopo un errore si riprova da soli
  useEffect(() => {
    if (streamStatus !== 'error') return;
    const timer = setTimeout(reconnect, RETRY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [streamStatus, reconnect]);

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

  const handleImgLoad = () => {
    loadCountRef.current += 1;
    lastLoadAtRef.current = performance.now();
    setStreamStatus('live');
  };

  const handleImgError = () => {
    // Un errore dopo aver svuotato lo src non è un vero errore
    if (!imgRef.current?.getAttribute('src')) return;
    setStreamStatus('error');
  };

  // Fallback interactive synthetic HUD canvas when hardware stream is waiting
  useEffect(() => {
    if (isLive) return; // niente animazione inutile sotto al video reale
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    let t = 0;

    const render = () => {
      t += 0.05;
      const w = canvas.width;
      const h = canvas.height;

      // Dark sci-fi camera background
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#090d16');
      grad.addColorStop(1, '#05070d');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Perspective ground grid for visual driving motion
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1;
      const horizonY = h * 0.52;

      // Horizon line
      ctx.beginPath();
      ctx.moveTo(0, horizonY);
      ctx.lineTo(w, horizonY);
      ctx.stroke();

      // Simulated motion lines when motors are engaged
      const speedOffset = (t * (leftMotorSpeed + rightMotorSpeed) * 0.2) % 30;
      for (let y = horizonY; y < h; y += 24) {
        const adjustedY = y + speedOffset;
        if (adjustedY >= horizonY && adjustedY < h) {
          ctx.beginPath();
          ctx.moveTo(0, adjustedY);
          ctx.lineTo(w, adjustedY);
          ctx.stroke();
        }
      }

      // Vanishing point perspective lines
      const cx = w / 2;
      for (let x = -w; x <= w * 2; x += 60) {
        ctx.beginPath();
        ctx.moveTo(cx, horizonY);
        ctx.lineTo(x, h);
        ctx.stroke();
      }

      // Crosshair Reticle in center
      const cy = h / 2;
      ctx.strokeStyle = isMyTurn ? '#10b981' : '#06b6d4';
      ctx.lineWidth = 1.5;

      // Circle
      ctx.beginPath();
      ctx.arc(cx, cy, 32, 0, Math.PI * 2);
      ctx.stroke();

      // Inner crosshair dots
      ctx.beginPath();
      ctx.moveTo(cx - 45, cy);
      ctx.lineTo(cx - 15, cy);
      ctx.moveTo(cx + 15, cy);
      ctx.lineTo(cx + 45, cy);
      ctx.moveTo(cx, cy - 45);
      ctx.lineTo(cx, cy - 15);
      ctx.moveTo(cx, cy + 15);
      ctx.lineTo(cx, cy + 45);
      ctx.stroke();

      // Center laser dot
      ctx.fillStyle = isMyTurn ? '#34d399' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(cx, cy, 3, 0, Math.PI * 2);
      ctx.fill();

      // Artificial Horizon pitch & roll indicators
      ctx.strokeStyle = '#38bdf888';
      ctx.lineWidth = 1;
      [-40, -20, 20, 40].forEach((offset) => {
        ctx.beginPath();
        ctx.moveTo(cx - 20, cy + offset);
        ctx.lineTo(cx + 20, cy + offset);
        ctx.stroke();
      });

      animId = requestAnimationFrame(render);
    };

    render();
    return () => cancelAnimationFrame(animId);
  }, [isMyTurn, leftMotorSpeed, rightMotorSpeed, isLive]);

  // Dynamic heading simulation on steering
  useEffect(() => {
    if (leftMotorSpeed !== 0 || rightMotorSpeed !== 0) {
      const delta = (leftMotorSpeed - rightMotorSpeed) * 0.05;
      setHeading((prev) => (prev + delta + 360) % 360);
    }
  }, [leftMotorSpeed, rightMotorSpeed]);

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  return (
    <div
      ref={containerRef}
      className="relative rounded-2xl overflow-hidden border border-slate-800 bg-slate-950 shadow-2xl flex flex-col items-center justify-center aspect-[16/10] sm:aspect-[16/9] w-full select-none"
    >
      {/* Video Content: Physical Stream or Synthetic HUD */}
      <canvas
        ref={canvasRef}
        width={960}
        height={540}
        className={`absolute inset-0 w-full h-full object-cover z-0 ${isLive ? 'invisible' : ''}`}
      />
      <img
        ref={imgRef}
        alt="CSI Camera Live Feed"
        onLoad={handleImgLoad}
        onError={handleImgError}
        className={`absolute inset-0 w-full h-full object-cover z-0 ${isLive ? '' : 'invisible'}`}
      />
      {isReconnecting && (
        <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
          <div className="bg-slate-900/85 text-amber-300 text-xs font-mono px-3 py-1.5 rounded-xl border border-amber-500/40 shadow-md animate-pulse">
            Riconnessione video in corso…
          </div>
        </div>
      )}

      {/* Subtle edge vignette so wide-angle stream edges stay bright and clear */}
      <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(circle_at_center,transparent_68%,rgba(2,6,23,0.30)_100%)] z-10" />

      {/* TOP HUD BAR */}
      <div className="absolute top-0 inset-x-0 p-3 sm:p-4 flex items-center justify-between text-xs font-mono z-20 pointer-events-none">
        {/* Camera info */}
        <div className="flex items-center gap-2 bg-slate-900/80 backdrop-blur-md px-3 py-1.5 rounded-xl border border-slate-700/60 text-slate-200 shadow-md">
          <Camera className="w-4 h-4 text-cyan-400 animate-pulse" />
          <span className="font-bold text-white">CSI-CAM 0</span>
          <span className="text-slate-400">|</span>
          {isLive ? (
            <span className="text-emerald-400 font-semibold">LIVE</span>
          ) : (
            <span className="text-amber-400 font-semibold">{camStreamUrl ? 'NO SIGNAL' : 'OFFLINE'}</span>
          )}
          <span className="text-slate-400 hidden sm:inline">|</span>
          <span className="text-slate-300 hidden sm:inline">960×540</span>
        </div>

        {/* Center Pilot Status Pill */}
        <div className="pointer-events-auto">
          {isMyTurn ? (
            <div className="flex items-center gap-2 bg-emerald-500/90 text-slate-950 px-4 py-1.5 rounded-full font-black text-xs sm:text-sm tracking-wide shadow-lg shadow-emerald-500/30 animate-pulse border border-emerald-300">
              <Radio className="w-4 h-4 animate-spin text-slate-950" />
              <span>TU SEI AI COMANDI!</span>
              <span className="bg-slate-950 text-emerald-400 px-2 py-0.5 rounded-full font-mono text-xs">
                {timeRemainingSec}s
              </span>
            </div>
          ) : activePilotName ? (
            <div className="flex items-center gap-2 bg-slate-900/90 text-slate-200 px-3.5 py-1.5 rounded-full text-xs border border-amber-500/50 shadow-md">
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
              <span className="text-slate-400">Pilota attuale:</span>
              <span className="font-bold text-amber-300">{activePilotName}</span>
              <span className="font-mono text-slate-400">({timeRemainingSec}s)</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 bg-slate-900/90 text-slate-300 px-3.5 py-1.5 rounded-full text-xs border border-slate-700 shadow-md">
              <span className="w-2 h-2 rounded-full bg-slate-500" />
              <span>Rover libero • Prenota per guidare</span>
            </div>
          )}
        </div>

        {/* Telemetry top-right */}
        <div className="flex items-center gap-2">
          <div className="hidden xs:flex items-center gap-2 bg-slate-900/80 backdrop-blur-md px-3 py-1.5 rounded-xl border border-slate-700/60 text-slate-200 shadow-md">
            <BatteryCharging className="w-4 h-4 text-emerald-400" />
            <span className="text-emerald-400 font-bold">{robotState.batteryPercent}%</span>
          </div>

          {camStreamUrl && (
            <button
              type="button"
              onClick={reconnect}
              className="pointer-events-auto p-1.5 rounded-xl bg-slate-900/80 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-700 transition"
              title="Ricollega il video"
              aria-label="Ricollega il video"
            >
              <RotateCw className="w-4 h-4" />
            </button>
          )}

          <button
            onClick={toggleFullscreen}
            className="pointer-events-auto p-1.5 rounded-xl bg-slate-900/80 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-700 transition"
            title="Schermo intero"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* BOTTOM HUD TELEMETRY BAR */}
      <div className="absolute bottom-0 inset-x-0 p-3 sm:p-4 flex items-end justify-between text-xs font-mono z-20 pointer-events-none">
        {/* Left Motor Gauge */}
        <div className="flex flex-col gap-1 bg-slate-900/80 backdrop-blur-md p-2 sm:p-2.5 rounded-xl border border-slate-700/60 shadow-lg text-[11px]">
          <div className="flex items-center justify-between gap-3 text-slate-300">
            <span className="flex items-center gap-1 font-semibold text-cyan-400">
              <Gauge className="w-3.5 h-3.5" /> M-SX:
            </span>
            <span className="font-bold text-white">{leftMotorSpeed}%</span>
          </div>
          <div className="w-24 sm:w-32 bg-slate-800 h-1.5 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-75 ${
                leftMotorSpeed >= 0 ? 'bg-cyan-400' : 'bg-rose-400'
              }`}
              style={{ width: `${Math.abs(leftMotorSpeed)}%` }}
            />
          </div>
        </div>

        {/* Center Compass / Heading */}
        <div className="flex items-center gap-2 bg-slate-900/80 backdrop-blur-md px-3 py-1.5 rounded-xl border border-slate-700/60 text-slate-300 shadow-lg text-xs">
          <Compass className="w-4 h-4 text-cyan-400" />
          <span className="text-slate-400">HDG:</span>
          <span className="font-bold text-white">{Math.round(heading)}°</span>
          <span className="text-cyan-400 font-bold">
            {heading > 315 || heading <= 45
              ? 'N'
              : heading <= 135
              ? 'E'
              : heading <= 225
              ? 'S'
              : 'W'}
          </span>
        </div>

        {/* Right Motor Gauge */}
        <div className="flex flex-col gap-1 bg-slate-900/80 backdrop-blur-md p-2 sm:p-2.5 rounded-xl border border-slate-700/60 shadow-lg text-[11px]">
          <div className="flex items-center justify-between gap-3 text-slate-300">
            <span className="flex items-center gap-1 font-semibold text-cyan-400">
              <Gauge className="w-3.5 h-3.5" /> M-DX:
            </span>
            <span className="font-bold text-white">{rightMotorSpeed}%</span>
          </div>
          <div className="w-24 sm:w-32 bg-slate-800 h-1.5 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-75 ${
                rightMotorSpeed >= 0 ? 'bg-cyan-400' : 'bg-rose-400'
              }`}
              style={{ width: `${Math.abs(rightMotorSpeed)}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
