import React, { useState } from 'react';
import { X, Copy, Check, Download } from 'lucide-react';

interface DocsGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const DocsGuideModal: React.FC<DocsGuideModalProps> = ({ isOpen, onClose }) => {
  const [activeTab, setActiveTab] = useState<'wiring' | 'python' | 'shelly' | 'launch'>('wiring');
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const pythonScriptPreview = `#!/usr/bin/env python3
# I.S. ENRICO FERMI MANTOVA - TELECOMUNICAZIONI
# PI 3B v1.2 (32-bit) + L298N + CAMERA MODULE 3 WIDE (TNBA2004 / IMX708)
# Esegui: python3 robot_controller.py --server ws://<IP_SERVER>:8080

import io, time, json, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import websocket
from gpiozero import PWMOutputDevice, DigitalOutputDevice
from picamera2 import Picamera2
from picamera2.encoders import MJPEGEncoder
from picamera2.outputs import FileOutput
from libcamera import controls, Transform

# Pinout L298N/L298D (BCM usata da gpiozero | tra parentesi Pin Fisico / WiringPi)
PIN_ENA, PIN_IN1, PIN_IN2 = 12, 23, 24  # Motore SX (Pin 32/wPi26, 16/wPi4, 18/wPi5)
PIN_ENB, PIN_IN3, PIN_IN4 = 13, 17, 27  # Motore DX (Pin 33/wPi23, 11/wPi0, 13/wPi2)

pwm_sx = PWMOutputDevice(PIN_ENA, frequency=100)
dir_sx1, dir_sx2 = DigitalOutputDevice(PIN_IN1), DigitalOutputDevice(PIN_IN2)
pwm_dx = PWMOutputDevice(PIN_ENB, frequency=100)
dir_dx1, dir_dx2 = DigitalOutputDevice(PIN_IN3), DigitalOutputDevice(PIN_IN4)

def set_motors(left, right):
    if left > 0: dir_sx1.on(); dir_sx2.off(); pwm_sx.value = abs(left)/100.0
    elif left < 0: dir_sx1.off(); dir_sx2.on(); pwm_sx.value = abs(left)/100.0
    else: dir_sx1.off(); dir_sx2.off(); pwm_sx.value = 0.0
    if right > 0: dir_dx1.on(); dir_dx2.off(); pwm_dx.value = abs(right)/100.0
    elif right < 0: dir_dx1.off(); dir_dx2.on(); pwm_dx.value = abs(right)/100.0
    else: dir_dx1.off(); dir_dx2.off(); pwm_dx.value = 0.0

# Camera Module 3 Wide (960x540 16:9 Full-FOV 2304x1296 + Fuoco iperfocale 2m)
picam2 = Picamera2()
picam2.configure(picam2.create_video_configuration(sensor={"output_size": (2304, 1296)}, main={"size": (960, 540)}))
picam2.set_controls({"AfMode": controls.AfModeEnum.Manual, "LensPosition": 0.5, "AeExposureMode": controls.AeExposureModeEnum.Normal})`;

  const copyToClipboard = () => {
    navigator.clipboard.writeText(pythonScriptPreview);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const downloadPythonFile = () => {
    const blob = new Blob([pythonScriptPreview], { type: 'text/x-python' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'robot_controller.py';
    a.click();
    URL.revokeObjectURL(url);
  };

  const tabs = [
    { id: 'wiring', label: 'Motori e telecamera' },
    { id: 'shelly', label: 'Lampada' },
    { id: 'python', label: 'Codice del rover' },
    { id: 'launch', label: 'Avvio' },
  ] as const;

  const pins: Array<[string, string, string, string, string]> = [
    ['ENA (togli il ponticello)', 'GPIO 12', '32', '26', 'Velocità motore sinistro (PWM)'],
    ['IN1', 'GPIO 23', '16', '4', 'Direzione motore sinistro A'],
    ['IN2', 'GPIO 24', '18', '5', 'Direzione motore sinistro B'],
    ['ENB (togli il ponticello)', 'GPIO 13', '33', '23', 'Velocità motore destro (PWM)'],
    ['IN3', 'GPIO 17', '11', '0', 'Direzione motore destro A'],
    ['IN4', 'GPIO 27', '13', '2', 'Direzione motore destro B'],
    ['GND', 'GND', '6, 14, 20', '–', 'Massa comune'],
  ];

  const Cmd: React.FC<{ children: React.ReactNode; note?: string }> = ({ children, note }) => (
    <div className="flex flex-col gap-1">
      {note && <span className="text-sm text-muted">{note}</span>}
      <code className="block bg-monitor text-[#e9ebe6] rounded-[4px] px-3 py-2 text-sm overflow-x-auto whitespace-pre select-text">
        {children}
      </code>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-ink/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="docs-title"
    >
      <div className="bg-plate border-2 border-ink rounded-[8px] max-w-3xl w-full max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-rule">
          <h2 id="docs-title" className="font-narrow font-bold text-xl">
            Come è fatto il rover
          </h2>
          <button type="button" onClick={onClose} aria-label="Chiudi" className="p-1.5 rounded-[4px] hover:bg-panel cursor-pointer">
            <X className="w-5 h-5" aria-hidden />
          </button>
        </div>

        <div className="flex gap-1 px-4 sm:px-5 border-b border-rule overflow-x-auto" role="tablist">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-3 text-sm whitespace-nowrap border-b-[3px] -mb-px cursor-pointer ${
                activeTab === tab.id ? 'border-ink font-semibold' : 'border-transparent text-muted hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="overflow-y-auto px-5 sm:px-6 py-5 text-base leading-relaxed flex flex-col gap-5 select-text">
          {activeTab === 'wiring' && (
            <>
              <p className="border-l-4 border-stop pl-3 max-w-[65ch]">
                Collega sempre un pin <strong>GND</strong> del Raspberry Pi al morsetto <strong>GND</strong> del
                ponte H L298N. Senza massa comune i motori tremano o non rispondono.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm border-collapse">
                  <thead>
                    <tr className="border-b-2 border-ink">
                      <th className="py-2 pr-4 font-semibold">L298N</th>
                      <th className="py-2 pr-4 font-semibold">GPIO (BCM)</th>
                      <th className="py-2 pr-4 font-semibold">Pin fisico</th>
                      <th className="py-2 pr-4 font-semibold">WiringPi</th>
                      <th className="py-2 font-semibold">A cosa serve</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pins.map((row) => (
                      <tr key={row[0]} className="border-b border-rule">
                        <td className="py-2 pr-4 font-semibold">{row[0]}</td>
                        <td className="py-2 pr-4">{row[1]}</td>
                        <td className="py-2 pr-4">{row[2]}</td>
                        <td className="py-2 pr-4 text-muted">{row[3]}</td>
                        <td className="py-2 text-muted">{row[4]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="max-w-[65ch]">
                <h3 className="font-narrow font-bold text-lg mb-1">Camera Module 3 Wide</h3>
                <p>
                  Solleva la clip del connettore CAMERA (tra HDMI e jack audio), inserisci il cavo piatto con i
                  contatti argentati verso la porta HDMI e richiudi la clip. La telecamera usa libcamera e trasmette
                  a 960×540 con tutto il grandangolo di 120°.
                </p>
              </div>
            </>
          )}

          {activeTab === 'shelly' && (
            <>
              <p className="max-w-[65ch]">
                La lampada è comandata da uno Shelly 1: un relè Wi-Fi a contatto pulito tra i morsetti I e O.
              </p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm max-w-[65ch]">
                <dt className="font-semibold">L e N</dt>
                <dd>Alimentazione del modulo, fase e neutro 230 V</dd>
                <dt className="font-semibold">I</dt>
                <dd>Fase di linea (oppure +12 V in continua)</dd>
                <dt className="font-semibold">O</dt>
                <dd>Verso il morsetto della lampada</dd>
              </dl>
              <Cmd note="Il server accende e spegne la lampada con questa richiesta in rete locale:">
                {'http://<IP_LAMPADA>/relay/0?turn=toggle'}
              </Cmd>
            </>
          )}

          {activeTab === 'python' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-muted">Estratto di raspberry_pi/robot_controller.py</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={copyToClipboard}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[4px] border border-rule bg-panel text-sm hover:border-ink cursor-pointer"
                  >
                    {copied ? <Check className="w-4 h-4" aria-hidden /> : <Copy className="w-4 h-4" aria-hidden />}
                    {copied ? 'Copiato' : 'Copia'}
                  </button>
                  <button
                    type="button"
                    onClick={downloadPythonFile}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[4px] bg-ink text-white text-sm cursor-pointer"
                  >
                    <Download className="w-4 h-4" aria-hidden />
                    Scarica
                  </button>
                </div>
              </div>
              <pre className="bg-monitor text-[#e9ebe6] rounded-[4px] p-3 text-xs leading-relaxed max-h-72 overflow-auto select-text">
                {pythonScriptPreview}
              </pre>
              <p className="text-sm text-muted max-w-[65ch]">
                Se il rover non riceve comandi per 0,7 secondi ferma i motori da solo, così un Wi-Fi che cade non lo
                lascia andare a sbattere.
              </p>
            </>
          )}

          {activeTab === 'launch' && (
            <>
              <section className="flex flex-col gap-2">
                <h3 className="font-narrow font-bold text-lg">Server in laboratorio</h3>
                <Cmd>{'npm install && npm run build\nPORT=8080 NODE_ENV=production npm start'}</Cmd>
              </section>
              <section className="flex flex-col gap-2">
                <h3 className="font-narrow font-bold text-lg">Raspberry Pi del rover</h3>
                <Cmd note="Controlla che la telecamera sia vista:">rpicam-hello --list-cameras</Cmd>
                <Cmd note="Installa le librerie:">sudo apt install -y python3-picamera2 python3-gpiozero python3-websocket</Cmd>
                <Cmd note="Avvia il rover indicando l'indirizzo del server:">python3 robot_controller.py --server ws://192.168.1.100:8080</Cmd>
              </section>
              <section className="flex flex-col gap-2 max-w-[65ch]">
                <h3 className="font-narrow font-bold text-lg">Tablet</h3>
                <p>
                  Su ogni tablet apri <code className="bg-panel px-1.5 rounded-[3px]">http://192.168.1.100:8080</code> e
                  scegli in alto il numero della postazione. Tutti vedono il video; guida un tablet alla volta, a turno.
                </p>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
