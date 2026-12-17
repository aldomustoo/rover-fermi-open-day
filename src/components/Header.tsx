import React from 'react';
import { Settings, BookOpen } from 'lucide-react';
import type { RobotState } from '../types';

interface HeaderProps {
  wsConnected: boolean;
  pingMs: number;
  robotState: RobotState;
  tabletsCount: number;
  myTabletName: string;
  onSelectTabletName: (name: string) => void;
  onOpenDocs: () => void;
  onOpenTeacherModal: () => void;
  onEmergencyStop: () => void;
}

const StatusLamp: React.FC<{ on: boolean; label: string; detail: string }> = ({ on, label, detail }) => (
  <span className="flex items-center gap-2" title={detail}>
    <span className={`lamp ${on ? 'bg-go' : 'bg-stop'}`} />
    <span>{label}</span>
    <span className="sr-only">{detail}</span>
  </span>
);

export const Header: React.FC<HeaderProps> = ({
  wsConnected,
  pingMs,
  robotState,
  tabletsCount,
  myTabletName,
  onSelectTabletName,
  onOpenDocs,
  onOpenTeacherModal,
  onEmergencyStop,
}) => {
  const robotOnline = wsConnected && robotState.connected;

  return (
    <header className="border-b-2 border-ink bg-panel">
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="mr-auto leading-tight">
          <h1 className="font-narrow font-bold text-xl sm:text-2xl">Rover del Fermi</h1>
          <p className="text-sm text-muted">Open Day di Telecomunicazioni, I.S. Enrico Fermi</p>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted hidden xl:inline">Questo tablet è</span>
          <select
            value={myTabletName}
            onChange={(e) => onSelectTabletName(e.target.value)}
            className="bg-plate border border-rule rounded-[4px] px-2 py-1.5 font-semibold cursor-pointer"
          >
            {[1, 2, 3, 4, 5, 6].map((num) => (
              <option key={num} value={`Tablet #${num}`}>
                Tablet {num}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center gap-4 text-sm">
          <StatusLamp
            on={wsConnected}
            label="Server"
            detail={wsConnected ? `Collegato, ${pingMs} ms, ${tabletsCount} tablet` : 'Server non raggiungibile'}
          />
          <StatusLamp
            on={robotOnline}
            label="Rover"
            detail={robotOnline ? `Collegato, CPU ${robotState.cpuTemp} °C` : 'Rover non collegato'}
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenDocs}
            aria-label="Come è fatto il rover"
            title="Come è fatto il rover"
            className="flex items-center gap-1.5 p-2 xl:px-3 rounded-[4px] text-sm hover:bg-plate cursor-pointer"
          >
            <BookOpen className="w-5 h-5" aria-hidden />
            <span className="hidden xl:inline">Come è fatto</span>
          </button>
          <button
            type="button"
            onClick={onOpenTeacherModal}
            className="p-2 rounded-[4px] hover:bg-plate cursor-pointer"
            aria-label="Impostazioni docenti"
            title="Impostazioni docenti"
          >
            <Settings className="w-5 h-5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={onEmergencyStop}
            className="ml-1 px-4 py-2 rounded-[4px] bg-stop text-white font-bold text-base border-2 border-ink active:translate-y-px cursor-pointer"
            title="Ferma subito i motori del rover"
          >
            Stop
          </button>
        </div>
        </div>
      </div>
    </header>
  );
};
