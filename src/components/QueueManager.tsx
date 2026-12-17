import React from 'react';
import type { QueueState } from '../types';

/** "Tablet #3" → "Tablet 3" */
export const tabletLabel = (name: string | null | undefined) => (name ?? '').replace('#', '');

interface TurnPanelProps {
  queueState: QueueState;
  myId: string;
  serverOnline: boolean;
  /** Rover acceso e collegato al server: senza, nessuno può prendere la guida. */
  roverOnline: boolean;
  onJoinQueue: () => void;
  onLeaveQueue: () => void;
}

/**
 * Il riquadro del turno: dice a chi guarda il tablet se può guidare adesso,
 * quando toccherà a lui, o chi sta guidando. Quando è il suo turno diventa
 * giallo segnale con il conto alla rovescia grande.
 */
export const TurnPanel: React.FC<TurnPanelProps> = ({
  queueState,
  myId,
  serverOnline,
  roverOnline,
  onJoinQueue,
  onLeaveQueue,
}) => {
  const isMyTurn = queueState.activePilotId === myId;
  const queueIndex = queueState.queue.findIndex((q) => q.id === myId);
  const isInQueue = queueIndex !== -1;
  const slot = queueState.slotDurationSec || 30;
  const remaining = Math.max(0, queueState.timeRemainingSec);
  const progress = Math.max(0, Math.min(100, (remaining / slot) * 100));

  if (isMyTurn) {
    return (
      <section className="bg-signal text-ink p-5 sm:p-6" aria-live="polite">
        <div className="flex items-end justify-between gap-4">
          <h2 className="font-wide font-black text-3xl sm:text-4xl leading-[0.95]">
            Tocca
            <br />a te
          </h2>
          <p className="text-right leading-none">
            <span className="block font-wide font-black text-7xl sm:text-8xl leading-[0.8]">{remaining}</span>
            <span className="text-base font-semibold">secondi</span>
          </p>
        </div>
        <div className="mt-4 h-2 bg-ink/15" aria-hidden>
          <div className="h-full bg-ink transition-[width] duration-1000 ease-linear" style={{ width: `${progress}%` }} />
        </div>
        {!roverOnline && (
          <p className="mt-3 text-base font-semibold">
            Il rover si è scollegato: il tempo è in pausa e riparte quando torna.
          </p>
        )}
        <button
          type="button"
          onClick={onLeaveQueue}
          className="mt-4 w-full py-2.5 rounded-[4px] border-2 border-ink font-semibold hover:bg-ink hover:text-signal cursor-pointer"
        >
          Passa il turno
        </button>
      </section>
    );
  }

  if (isInQueue) {
    const waitSec = queueIndex * slot + (queueState.activePilotId ? remaining : 0);
    return (
      <section className="p-5 sm:p-6" aria-live="polite">
        <h2 className="font-narrow font-bold text-2xl sm:text-3xl leading-tight">
          Sei {queueIndex + 1}° in coda
        </h2>
        <p className="mt-2 text-base text-muted">
          {roverOnline
            ? `Tocca a te tra circa ${waitSec} secondi. Il joystick si attiva da solo.`
            : 'Coda in pausa: il rover non è collegato. Riparte appena torna.'}
        </p>
        {queueState.activePilotName && (
          <p className="mt-3 text-base">Ora guida {tabletLabel(queueState.activePilotName)}.</p>
        )}
        <button
          type="button"
          onClick={onLeaveQueue}
          className="mt-5 w-full py-3 rounded-[4px] border border-rule bg-panel font-semibold hover:border-ink cursor-pointer"
        >
          Esci dalla coda
        </button>
      </section>
    );
  }

  const roverFree = !queueState.activePilotId;
  return (
    <section className="p-5 sm:p-6" aria-live="polite">
      {!roverOnline ? (
        <>
          <h2 className="font-narrow font-bold text-2xl sm:text-3xl leading-tight">Il rover è spento</h2>
          <p className="mt-2 text-base text-muted">
            La guida non è disponibile finché il rover non si collega al server.
          </p>
        </>
      ) : roverFree ? (
        <>
          <h2 className="font-narrow font-bold text-2xl sm:text-3xl leading-tight">Il rover è libero</h2>
          <p className="mt-2 text-base text-muted">Hai {slot} secondi per guidarlo.</p>
        </>
      ) : (
        <>
          <h2 className="font-narrow font-bold text-2xl sm:text-3xl leading-tight">
            Guida {tabletLabel(queueState.activePilotName)}
          </h2>
          <p className="mt-2 text-base text-muted">
            Ancora {remaining} secondi. Mettiti in coda per guidare dopo.
          </p>
        </>
      )}
      <button
        type="button"
        onClick={onJoinQueue}
        disabled={!serverOnline || !roverOnline}
        className="mt-5 w-full py-3.5 rounded-[4px] bg-ink text-white text-lg font-semibold hover:bg-[#333733] active:translate-y-px disabled:bg-rule disabled:text-muted cursor-pointer"
      >
        {roverFree ? 'Guida adesso' : 'Mettiti in coda'}
      </button>
      {!serverOnline && (
        <p className="mt-2 text-sm text-stop">Il tablet non è collegato al server. Controlla il Wi-Fi.</p>
      )}
    </section>
  );
};

interface QueueListProps {
  queueState: QueueState;
  myId: string;
}

/** Ordine di guida: chi guida ora e chi aspetta, nell'ordine in cui toccherà. */
export const QueueList: React.FC<QueueListProps> = ({ queueState, myId }) => {
  const isEmpty = !queueState.activePilotName && queueState.queue.length === 0;

  return (
    <section className="flex flex-wrap items-baseline gap-x-5 gap-y-2 text-base" aria-label="Ordine di guida">
      <h2 className="font-narrow font-bold text-lg">Ordine di guida</h2>
      {isEmpty ? (
        <p className="text-muted">Nessuno in coda.</p>
      ) : (
        <ol className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
          {queueState.activePilotName && (
            <li className="flex items-center gap-2">
              <span className="lamp bg-signal" />
              <span className={queueState.activePilotId === myId ? 'font-bold' : ''}>
                {tabletLabel(queueState.activePilotName)}
              </span>
              <span className="text-muted">guida</span>
            </li>
          )}
          {queueState.queue.map((item, idx) => (
            <li key={item.id} className="flex items-baseline gap-1.5">
              <span className="text-muted">{idx + 1}.</span>
              <span className={item.id === myId ? 'font-bold underline underline-offset-4' : ''}>
                {tabletLabel(item.name)}
              </span>
              {item.id === myId && <span className="text-muted">(tu)</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
};
