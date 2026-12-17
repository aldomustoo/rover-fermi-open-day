import React, { useState } from 'react';
import type { ShellyState } from '../types';
import { playRelayClick } from '../services/sound';

interface ShellyCardProps {
  shellyState: ShellyState;
  onToggle: () => Promise<void>;
}

/** Interruttore della lampada sul banco: chiunque può accenderla, anche fuori turno. */
export const ShellyCard: React.FC<ShellyCardProps> = ({ shellyState, onToggle }) => {
  const [isToggling, setIsToggling] = useState(false);
  const isOn = shellyState.isOn;

  const handleToggle = async () => {
    if (isToggling) return;
    setIsToggling(true);
    playRelayClick(!isOn);
    try {
      await onToggle();
    } finally {
      setIsToggling(false);
    }
  };

  return (
    <section className="p-5 sm:p-6 flex items-center justify-between gap-4">
      <div>
        <h2 className="font-narrow font-bold text-lg">Lampada</h2>
        <p className="text-sm text-muted">
          {shellyState.reachable ? (isOn ? 'Accesa' : 'Spenta') : 'Non risponde: controlla che sia alimentata'}
        </p>
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-label={isOn ? 'Spegni la lampada' : 'Accendi la lampada'}
        onClick={handleToggle}
        disabled={isToggling}
        className={`relative w-[88px] h-11 shrink-0 rounded-[6px] border-2 border-ink cursor-pointer ${
          isOn ? 'bg-ink' : 'bg-plate'
        }`}
      >
        <span
          className={`absolute top-1 w-9 h-[30px] rounded-[3px] transition-[left] duration-150 ${
            isOn ? 'left-[44px] bg-white' : 'left-1 bg-ink'
          }`}
          aria-hidden
        />
        <span
          className={`absolute inset-y-0 flex items-center text-xs font-semibold ${
            isOn ? 'left-2 text-white' : 'right-2 text-muted'
          }`}
          aria-hidden
        >
          {isOn ? 'on' : 'off'}
        </span>
      </button>
    </section>
  );
};
