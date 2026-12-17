import React, { useState, useEffect } from 'react';
import { X, CheckCircle2 } from 'lucide-react';
import type { QueueState, ShellyState, RobotState, MotorCalibration } from '../types';

interface TeacherSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  queueState: QueueState;
  shellyState: ShellyState;
  robotState: RobotState;
  motorCalibration: MotorCalibration;
  onUpdateConfig: (config: {
    pin: string;
    shellyIp?: string;
    slotDurationSec?: number;
    maxSpeedPercent?: number;
    safeMode?: boolean;
    robotIp?: string;
    motorCalibration?: MotorCalibration;
  }) => Promise<boolean>;
  onTestMotor: (pin: string, left: number, right: number) => Promise<boolean>;
  onEmergencyStop: () => void;
}

export const TeacherSettingsModal: React.FC<TeacherSettingsModalProps> = ({
  isOpen,
  onClose,
  queueState,
  shellyState,
  robotState,
  motorCalibration,
  onUpdateConfig,
  onTestMotor,
  onEmergencyStop,
}) => {
  const [pinInput, setPinInput] = useState('');
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [pinError, setPinError] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Form states
  const [shellyIp, setShellyIp] = useState(shellyState.ip || '');
  const [slotDuration, setSlotDuration] = useState(queueState.slotDurationSec);
  const [speedLimit, setSpeedLimit] = useState(queueState.maxSpeedPercent);
  const [robotIp, setRobotIp] = useState(robotState.ip || '192.168.1.100');
  const [cal, setCal] = useState<MotorCalibration>(motorCalibration);

  useEffect(() => {
    if (isOpen) {
      setShellyIp(shellyState.ip || '');
      setSlotDuration(queueState.slotDurationSec);
      setSpeedLimit(queueState.maxSpeedPercent);
      setRobotIp(robotState.ip || '192.168.1.100');
      setCal(motorCalibration);
      setStatusNotice(null);
    }
  }, [isOpen, shellyState.ip, queueState.slotDurationSec, queueState.maxSpeedPercent, robotState.ip, motorCalibration]);

  if (!isOpen) return null;

  const activePin = pinInput || 'fermi';

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    if (pinInput === 'fermi' || pinInput === 'FERMI2025' || pinInput === '1234') {
      setIsUnlocked(true);
      setPinError(false);
    } else {
      setPinError(true);
    }
  };

  const handleSave = async () => {
    const ok = await onUpdateConfig({
      pin: activePin,
      shellyIp,
      slotDurationSec: slotDuration,
      maxSpeedPercent: speedLimit,
      robotIp,
      motorCalibration: cal,
    });
    if (ok) {
      setSaveSuccess(true);
      setStatusNotice('Impostazioni salvate.');
      setTimeout(() => setSaveSuccess(false), 2000);
    }
  };

  const applyCalibrationLive = async (nextCal: MotorCalibration) => {
    setCal(nextCal);
    const ok = await onUpdateConfig({
      pin: activePin,
      motorCalibration: nextCal,
    });
    if (ok) {
      setStatusNotice('Calibrazione inviata al rover.');
    }
  };

  const triggerTest = async (label: string, left: number, right: number) => {
    if (!robotState.connected) {
      setStatusNotice('Il rover non è collegato: accendilo e riprova.');
      return;
    }
    const ok = await onTestMotor(activePin, left, right);
    setStatusNotice(
      ok
        ? `Prova inviata: ${label.toLowerCase()} (sinistro ${left}%, destro ${right}%).`
        : 'La prova non è partita: il server non ha risposto.'
    );
  };

  const choice = (active: boolean) =>
    `py-2.5 px-2 rounded-[4px] border text-sm cursor-pointer ${
      active ? 'bg-ink border-ink text-white font-semibold' : 'bg-panel border-rule hover:border-ink'
    }`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-ink/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="teacher-title"
    >
      <div className="bg-plate border-2 border-ink rounded-[8px] max-w-xl w-full max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-rule">
          <h2 id="teacher-title" className="font-narrow font-bold text-xl">
            Impostazioni docenti
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi"
            className="p-1.5 rounded-[4px] hover:bg-panel cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden />
          </button>
        </div>

        {!isUnlocked ? (
          <form onSubmit={handleUnlock} className="px-5 sm:px-6 py-5 flex flex-col gap-4">
            <p className="text-base text-muted max-w-[60ch]">
              Qui si cambiano durata dei turni, velocità e calibrazione dei motori. Serve il PIN dei docenti.
            </p>
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-semibold">PIN</span>
              <input
                type="password"
                inputMode="text"
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value);
                  setPinError(false);
                }}
                className="w-full px-3 py-2.5 rounded-[4px] bg-white border border-rule text-lg tracking-widest focus:border-ink"
                autoFocus
              />
              {pinError && <span className="text-sm text-stop">PIN non corretto.</span>}
            </label>
            <button
              type="submit"
              className="w-full py-3 rounded-[4px] bg-ink text-white font-semibold hover:bg-[#333733] cursor-pointer"
            >
              Sblocca
            </button>
          </form>
        ) : (
          <div className="overflow-y-auto px-5 sm:px-6 py-5 flex flex-col gap-7">
            <fieldset className="flex flex-col gap-2">
              <legend className="font-narrow font-bold text-lg mb-2">Durata di ogni turno</legend>
              <div className="grid grid-cols-4 gap-2">
                {[20, 30, 45, 60].map((sec) => (
                  <button key={sec} type="button" onClick={() => setSlotDuration(sec)} className={choice(slotDuration === sec)}>
                    {sec} s
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset className="flex flex-col gap-2">
              <legend className="font-narrow font-bold text-lg mb-2">Velocità massima dei motori</legend>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { val: 40, label: '40% lenta' },
                  { val: 55, label: '55% consigliata' },
                  { val: 75, label: '75%' },
                  { val: 100, label: '100% piena' },
                ].map((item) => (
                  <button key={item.val} type="button" onClick={() => setSpeedLimit(item.val)} className={choice(speedLimit === item.val)}>
                    {item.label}
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <legend className="font-narrow font-bold text-lg mb-2">Indirizzi in rete</legend>
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-semibold">Raspberry Pi del rover</span>
                <input
                  type="text"
                  value={robotIp}
                  onChange={(e) => setRobotIp(e.target.value)}
                  placeholder="192.168.1.100"
                  className="px-3 py-2 rounded-[4px] bg-white border border-rule font-mono focus:border-ink"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-semibold">Lampada (Shelly)</span>
                <input
                  type="text"
                  value={shellyIp}
                  onChange={(e) => setShellyIp(e.target.value)}
                  placeholder="Vuoto = indirizzo predefinito"
                  className="px-3 py-2 rounded-[4px] bg-white border border-rule font-mono focus:border-ink"
                />
              </label>
            </fieldset>

            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={handleSave}
                className="flex-1 py-3 rounded-[4px] bg-ink text-white font-semibold hover:bg-[#333733] cursor-pointer flex items-center justify-center gap-2"
              >
                {saveSuccess && <CheckCircle2 className="w-4 h-4" aria-hidden />}
                {saveSuccess ? 'Impostazioni salvate' : 'Salva impostazioni'}
              </button>
              <button
                type="button"
                onClick={() => {
                  onEmergencyStop();
                  setStatusNotice('Motori fermati.');
                }}
                className="py-3 px-5 rounded-[4px] bg-stop text-white font-semibold border-2 border-ink cursor-pointer"
              >
                Ferma i motori
              </button>
            </div>

            <fieldset className="flex flex-col gap-4 border-t border-rule pt-6">
              <legend className="sr-only">Calibrazione motori</legend>
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="font-narrow font-bold text-lg">Calibrazione motori</h3>
                <span className="flex items-center gap-2 text-sm">
                  <span className={`lamp ${robotState.connected ? 'bg-go' : 'bg-stop'}`} />
                  {robotState.connected ? `Rover collegato, CPU ${robotState.cpuTemp} °C` : 'Rover non collegato'}
                </span>
              </div>
              <p className="text-sm text-muted max-w-[60ch]">
                Queste modifiche arrivano subito al rover, senza premere Salva.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button type="button" aria-pressed={cal.invertLeft} onClick={() => applyCalibrationLive({ ...cal, invertLeft: !cal.invertLeft })} className={choice(cal.invertLeft)}>
                  Inverti sinistro
                </button>
                <button type="button" aria-pressed={cal.invertRight} onClick={() => applyCalibrationLive({ ...cal, invertRight: !cal.invertRight })} className={choice(cal.invertRight)}>
                  Inverti destro
                </button>
                <button type="button" aria-pressed={cal.swapMotors} onClick={() => applyCalibrationLive({ ...cal, swapMotors: !cal.swapMotors })} className={choice(cal.swapMotors)}>
                  Scambia sinistro e destro
                </button>
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-sm font-semibold">Spinta minima, se i motori ronzano ma non partono</span>
                <div className="grid grid-cols-4 gap-2">
                  {[
                    { val: 0, label: 'Nessuna' },
                    { val: 55, label: '55%' },
                    { val: 70, label: '70%' },
                    { val: 100, label: 'Sempre 100%' },
                  ].map((opt) => (
                    <button key={opt.val} type="button" onClick={() => applyCalibrationLive({ ...cal, minPwmPercent: opt.val })} className={choice(cal.minPwmPercent === opt.val)}>
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-sm font-semibold">Prova le ruote per un secondo, anche fuori turno</span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { label: 'Solo sinistra', l: 100, r: 0 },
                    { label: 'Solo destra', l: 0, r: 100 },
                    { label: 'Avanti', l: 100, r: 100 },
                    { label: 'Gira a destra', l: 85, r: -85 },
                  ].map((t) => (
                    <button key={t.label} type="button" onClick={() => triggerTest(t.label, t.l, t.r)} className={choice(false)}>
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
            </fieldset>

            {statusNotice && (
              <p className="text-sm border-l-4 border-ink pl-3" role="status">
                {statusNotice}
              </p>
            )}

            <button
              type="button"
              onClick={() => setIsUnlocked(false)}
              className="self-start text-sm underline underline-offset-4 cursor-pointer"
            >
              Blocca di nuovo
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
