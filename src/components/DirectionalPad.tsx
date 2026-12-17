import React, { useState, useEffect, useRef } from 'react';
import { ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Square } from 'lucide-react';

interface DirectionalPadProps {
  enabled: boolean;
  onDriveCommand: (left: number, right: number) => void;
  onStop: () => void;
}

export const DirectionalPad: React.FC<DirectionalPadProps> = ({
  enabled,
  onDriveCommand,
  onStop,
}) => {
  const [activeBtn, setActiveBtn] = useState<string | null>(null);
  const activePointerId = useRef<number | null>(null);

  const startMove = (
    direction: 'forward' | 'backward' | 'left' | 'right',
    e?: React.PointerEvent
  ) => {
    if (!enabled) return;
    if (e) {
      e.preventDefault();
      activePointerId.current = e.pointerId;
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    }
    setActiveBtn(direction);

    switch (direction) {
      case 'forward':
        onDriveCommand(100, 100);
        break;
      case 'backward':
        onDriveCommand(-85, -85);
        break;
      case 'left':
        onDriveCommand(-70, 70); // Spin in place left (controllato)
        break;
      case 'right':
        onDriveCommand(70, -70); // Spin in place right (controllato)
        break;
    }
  };

  const endMove = (e?: React.PointerEvent) => {
    if (e && activePointerId.current !== null && activePointerId.current !== e.pointerId) {
      return;
    }
    activePointerId.current = null;
    setActiveBtn(null);
    onStop();
  };

  // Keyboard support (WASD / Arrow keys) for PC/Mac testing
  useEffect(() => {
    if (!enabled) {
      setActiveBtn(null);
      return;
    }

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.repeat) return;
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return;
      switch (ev.key) {
        case 'ArrowUp':
        case 'w':
        case 'W':
          ev.preventDefault();
          startMove('forward');
          break;
        case 'ArrowDown':
        case 's':
        case 'S':
          ev.preventDefault();
          startMove('backward');
          break;
        case 'ArrowLeft':
        case 'a':
        case 'A':
          ev.preventDefault();
          startMove('left');
          break;
        case 'ArrowRight':
        case 'd':
        case 'D':
          ev.preventDefault();
          startMove('right');
          break;
        case ' ':
          ev.preventDefault();
          endMove();
          break;
      }
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'w', 'W', 'a', 'A', 's', 'S', 'd', 'D'].includes(
          ev.key
        )
      ) {
        endMove();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [enabled]);

  const padButton = (dir: 'forward' | 'backward' | 'left' | 'right', label: string, Icon: typeof ArrowUp) => (
    <button
      type="button"
      disabled={!enabled}
      onPointerDown={(e) => startMove(dir, e)}
      onPointerUp={endMove}
      onPointerCancel={endMove}
      aria-label={label}
      title={label}
      className={`rounded-[6px] border-2 flex items-center justify-center touch-none select-none ${
        activeBtn === dir
          ? 'bg-signal border-ink text-ink'
          : enabled
          ? 'bg-ink border-ink text-white cursor-pointer'
          : 'bg-rule border-rule text-plate'
      }`}
    >
      <Icon className="w-7 h-7" aria-hidden />
    </button>
  );

  return (
    <div className="flex flex-col items-center">
      <div className="grid grid-cols-3 gap-2 w-48 h-48">
        <div />
        {padButton('forward', 'Avanti (W o freccia su)', ArrowUp)}
        <div />
        {padButton('left', 'Ruota a sinistra (A o freccia sinistra)', ArrowLeft)}
        <button
          type="button"
          disabled={!enabled}
          onClick={() => endMove()}
          aria-label="Ferma i motori (barra spaziatrice)"
          title="Ferma i motori (barra spaziatrice)"
          className={`rounded-[6px] border-2 flex items-center justify-center ${
            enabled ? 'bg-plate border-ink text-stop cursor-pointer' : 'bg-plate border-rule text-rule'
          }`}
        >
          <Square className="w-5 h-5 fill-current" aria-hidden />
        </button>
        {padButton('right', 'Ruota a destra (D o freccia destra)', ArrowRight)}
        <div />
        {padButton('backward', 'Indietro (S o freccia giù)', ArrowDown)}
        <div />
      </div>

      <p className="mt-3 text-sm text-muted text-center">
        {enabled ? 'Tieni premuto un tasto per muoverti' : 'Si attiva quando è il tuo turno'}
      </p>
    </div>
  );
};
