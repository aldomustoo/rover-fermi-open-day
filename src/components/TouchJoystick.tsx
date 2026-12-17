import React, { useRef, useState, useEffect, useCallback } from 'react';

interface TouchJoystickProps {
  enabled: boolean;
  onDriveCommand: (left: number, right: number) => void;
  onStop: () => void;
}

export const TouchJoystick: React.FC<TouchJoystickProps> = ({
  enabled,
  onDriveCommand,
  onStop,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [knobPos, setKnobPos] = useState({ x: 0, y: 0 });
  const activePointerId = useRef<number | null>(null);

  const maxRadius = 58; // raggio utile in pixel (contenitore 192px, manopola 80px)

  const updatePosition = useCallback(
    (clientX: number, clientY: number) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;

      let dx = clientX - centerX;
      let dy = clientY - centerY;

      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > maxRadius) {
        dx = (dx / distance) * maxRadius;
        dy = (dy / distance) * maxRadius;
      }

      setKnobPos({ x: dx, y: dy });

      // Convert to normalized coordinates:
      // x: -1 (full left) to +1 (full right)
      // y: +1 (full forward) to -1 (full reverse) -> screen Y is inverted
      const normX = dx / maxRadius;
      const normY = -dy / maxRadius;
      const normDist = Math.min(1, Math.hypot(normX, normY));

      // Deadzone centrale (8%) per evitare micro-scatti vicino allo zero
      const deadzone = 0.08;
      if (normDist < deadzone) {
        onDriveCommand(0, 0);
        return;
      }

      // Curva progressiva (expo) per partire piano e avere precisione alle basse velocità
      const scaledMag = (normDist - deadzone) / (1 - deadzone);
      const curvedMag = 0.25 * scaledMag + 0.75 * Math.pow(scaledMag, 2.2);
      const smoothX = (normX / normDist) * curvedMag;
      const smoothY = (normY / normDist) * curvedMag;

      // Sterzata morbida (0.62) per evitare rotazioni brusche
      const turnGain = 0.62;
      let left = smoothY + smoothX * turnGain;
      let right = smoothY - smoothX * turnGain;

      // Normalize if exceeding 1.0
      const maxVal = Math.max(Math.abs(left), Math.abs(right));
      if (maxVal > 1.0) {
        left /= maxVal;
        right /= maxVal;
      }

      const leftPercent = Math.round(left * 100);
      const rightPercent = Math.round(right * 100);

      onDriveCommand(leftPercent, rightPercent);
    },
    [maxRadius, onDriveCommand]
  );

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!enabled) return;
    activePointerId.current = e.pointerId;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setIsDragging(true);
    updatePosition(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDragging || activePointerId.current !== e.pointerId) return;
    updatePosition(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (activePointerId.current === e.pointerId) {
      activePointerId.current = null;
      setIsDragging(false);
      setKnobPos({ x: 0, y: 0 });
      onStop();
    }
  };

  useEffect(() => {
    if (!enabled && isDragging) {
      setIsDragging(false);
      setKnobPos({ x: 0, y: 0 });
      onStop();
    }
  }, [enabled, isDragging, onStop]);

  return (
    <div className="flex flex-col items-center">
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        role="application"
        aria-label="Joystick: trascina il cerchio per guidare il rover"
        aria-disabled={!enabled}
        className={`relative w-48 h-48 rounded-full flex items-center justify-center touch-none select-none border-2 ${
          enabled ? 'bg-[#c4c8c1] border-ink' : 'bg-[#cdd0ca] border-rule'
        }`}
      >
        {/* Assi avanti/indietro e sinistra/destra */}
        <div className="absolute inset-4 pointer-events-none" aria-hidden>
          <div className="absolute top-1/2 left-0 right-0 h-px bg-rule" />
          <div className="absolute left-1/2 top-0 bottom-0 w-px bg-rule" />
        </div>
        <span className="absolute top-2 text-xs text-muted pointer-events-none" aria-hidden>avanti</span>
        <span className="absolute bottom-2 text-xs text-muted pointer-events-none" aria-hidden>indietro</span>

        <div
          className={`pointer-events-none absolute w-20 h-20 rounded-full border-2 ${
            isDragging ? 'duration-0' : 'transition-transform duration-200 ease-out'
          } ${
            enabled
              ? isDragging
                ? 'bg-signal border-ink'
                : 'bg-ink border-ink'
              : 'bg-rule border-rule'
          }`}
          style={{ transform: `translate(${knobPos.x}px, ${knobPos.y}px)` }}
        />
      </div>

      <p className="mt-3 text-sm text-muted text-center">
        {enabled
          ? isDragging
            ? 'Rilascia per fermarti'
            : 'Trascina il cerchio per guidare'
          : 'Si attiva quando è il tuo turno'}
      </p>
    </div>
  );
};
