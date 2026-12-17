#!/usr/bin/env python3
"""
================================================================================
I.S. ENRICO FERMI - MANTOVA | DIPARTIMENTO DI TELECOMUNICAZIONI
OPEN DAY - ROVER ROBOT CONTROLLER (L298N + CAMERA MODULE 3 WIDE + WEBSOCKET)
================================================================================
Ottimizzato per:
- Raspberry Pi 3 Model B v1.2 (Raspberry Pi OS 32-bit Desktop)
- Telecamera CSI: Raspberry Pi Camera Module 3 Wide (Sensore IMX708 / TNBA2004)
- Driver Motori: Ponte H L298N con PWM Hardware/Software (gpiozero)

Funzionalità:
1. Client WebSocket ultra-low-latency verso il server centrale (WebUI porta 8080/3000)
2. Controllo bidirezionale motori con ponte H L298N (PWM per regolazione velocità)
3. Watchdog di sicurezza hardware (arresto immediato se si perde il segnale > 400ms)
4. Server HTTP Multi-Thread (ThreadingHTTPServer) per servire fino a 6+ tablet
   contemporaneamente con streaming MJPEG nativo da Picamera2 (latenza minima)
5. Autofocus continuo (PDAF) e formato 16:9 (640x360) per mantenere tutto il
   campo visivo grandangolare (120°) del modulo Camera 3 Wide TNBA2004.
"""

import io
import os
import sys
import time
import json
import socket
import signal
import logging
import argparse
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Gestione librerie GPIO (gpiozero preinstallata su Raspberry Pi OS Desktop)
HAS_GPIO = False
try:
    from gpiozero import Device, PWMOutputDevice, DigitalOutputDevice
    HAS_GPIO = True
except (ImportError, Exception):
    HAS_GPIO = False

# Gestione Picamera2 & libcamera per Camera Module 3 Wide (IMX708)
HAS_CAMERA = False
HAS_LIBCAMERA_CONTROLS = False
try:
    from picamera2 import Picamera2
    from picamera2.encoders import MJPEGEncoder
    from picamera2.outputs import FileOutput
    HAS_CAMERA = True
    try:
        from libcamera import controls, Transform
        HAS_LIBCAMERA_CONTROLS = True
    except ImportError:
        HAS_LIBCAMERA_CONTROLS = False
        Transform = None
except (ImportError, Exception):
    HAS_CAMERA = False

import websocket  # pip install websocket-client

logging.basicConfig(
    level=logging.INFO,
    format='[%(asctime)s] [%(levelname)s] [FERMI-ROBOT] %(message)s',
    datefmt='%H:%M:%S'
)

# ==============================================================================
# CONFIGURAZIONE PIN L298N / L298D (Numerazione GPIO BCM usata da gpiozero)
# Nota: tra parentesi il numero di Pin Fisico e l'equivalente WiringPi
# ==============================================================================
# Motore Sinistro:
PIN_ENA = 12  # PWM Velocità Sinistra  (Pin fisico 32 | WiringPi GPIO 26)
PIN_IN1 = 23  # Direzione Sinistra A   (Pin fisico 16 | WiringPi GPIO 4)
PIN_IN2 = 24  # Direzione Sinistra B   (Pin fisico 18 | WiringPi GPIO 5)

# Motore Destro:
PIN_ENB = 13  # PWM Velocità Destra    (Pin fisico 33 | WiringPi GPIO 23)
PIN_IN3 = 17  # Direzione Destra A     (Pin fisico 11 | WiringPi GPIO 0)
PIN_IN4 = 27  # Direzione Destra B     (Pin fisico 13 | WiringPi GPIO 2)


# ==============================================================================
# CLASSE DRIVER MOTORI L298N CON WATCHDOG FAIL-SAFE
# ==============================================================================
class L298NMotorDriver:
    def __init__(
        self,
        ena=PIN_ENA,
        in1=PIN_IN1,
        in2=PIN_IN2,
        enb=PIN_ENB,
        in3=PIN_IN3,
        in4=PIN_IN4,
        pwm_freq=100,
        use_pwm=True,
        invert_left=True,
        invert_right=True,
        swap_motors=True,
        min_pwm_percent=0,
        ramp_rate=110.0,
    ):
        self.ena_pin = ena
        self.in1_pin = in1
        self.in2_pin = in2
        self.enb_pin = enb
        self.in3_pin = in3
        self.in4_pin = in4
        self.use_pwm = use_pwm
        self.invert_left = invert_left
        self.invert_right = invert_right
        self.swap_motors = swap_motors
        self.min_pwm_percent = max(0, min(100, int(min_pwm_percent)))
        self.ramp_rate = max(20.0, min(1000.0, float(ramp_rate)))  # %/sec in accelerazione (partenza dolce)
        self.decel_rate = 380.0  # %/sec in frenata/rilascio (arresto pronto)
        self.last_command_time = time.time()
        self.watchdog_timeout = 0.70  # 700ms senza comandi/keepalive = STOP immediato
        self.is_stopped = True
        self.target_left = 0.0
        self.target_right = 0.0
        self.current_left = 0.0
        self.current_right = 0.0
        self.last_logged = (0, 0)
        self._lock = threading.Lock()

        if HAS_GPIO:
            logging.info(
                f"Inizializzazione GPIO L298N ({type(Device.pin_factory).__name__}): "
                f"ENA={ena}, IN1={in1}, IN2={in2} | ENB={enb}, IN3={in3}, IN4={in4} "
                f"({'PWM ' + str(pwm_freq) + 'Hz' if use_pwm else 'DIGITALE ON/OFF'}) | "
                f"invert_left={invert_left}, invert_right={invert_right}, swap_motors={swap_motors}, "
                f"min_pwm={self.min_pwm_percent}%, soft_start={self.ramp_rate:.0f}%/s"
            )
            opened = []
            try:
                if use_pwm:
                    self.pwm_left = PWMOutputDevice(self.ena_pin, frequency=pwm_freq)
                else:
                    self.pwm_left = DigitalOutputDevice(self.ena_pin)
                opened.append(self.pwm_left)
                self.dir_left1 = DigitalOutputDevice(self.in1_pin)
                opened.append(self.dir_left1)
                self.dir_left2 = DigitalOutputDevice(self.in2_pin)
                opened.append(self.dir_left2)

                if use_pwm:
                    self.pwm_right = PWMOutputDevice(self.enb_pin, frequency=pwm_freq)
                else:
                    self.pwm_right = DigitalOutputDevice(self.enb_pin)
                opened.append(self.pwm_right)
                self.dir_right1 = DigitalOutputDevice(self.in3_pin)
                opened.append(self.dir_right1)
                self.dir_right2 = DigitalOutputDevice(self.in4_pin)
                opened.append(self.dir_right2)
            except Exception as e:
                for dev in opened:
                    try:
                        dev.close()
                    except Exception:
                        pass
                logging.error(
                    f"Errore inizializzazione gpiozero ({e}). Verifica che non ci sia un altro "
                    f"script/servizio attivo sui pin GPIO. Modalità simulazione attiva."
                )
                self.pwm_left = None
        else:
            logging.warning("Librerie GPIO non rilevate (es. PC). Attiva modalità simulata.")
            self.pwm_left = None

        self.running = True
        self.watchdog_thread = threading.Thread(target=self._control_loop, daemon=True)
        self.watchdog_thread.start()

    def _calc_duty(self, speed_abs: float):
        if speed_abs <= 0.5:
            return 0.0 if self.use_pwm else 0
        if not self.use_pwm or self.min_pwm_percent >= 100:
            return 1.0 if self.use_pwm else 1
        if self.min_pwm_percent > 0:
            effective = self.min_pwm_percent + (speed_abs / 100.0) * (100 - self.min_pwm_percent)
            return min(1.0, effective / 100.0)
        return min(1.0, speed_abs / 100.0)

    def _step_ramp(self, current: float, target: float, dt: float) -> float:
        diff = target - current
        if abs(diff) < 0.5:
            return target
        # Se stiamo frenando verso 0 o invertendo marcia, decelera rapidamente prima di riaccelerare
        is_braking = (abs(target) < abs(current)) or (current * target < 0)
        rate = self.decel_rate if is_braking else self.ramp_rate
        step = rate * dt
        if abs(diff) <= step:
            return target
        return current + (step if diff > 0 else -step)

    def _apply_hw_outputs(self):
        if not self.pwm_left:
            return

        hw_left = -self.current_left if self.invert_left else self.current_left
        hw_right = -self.current_right if self.invert_right else self.current_right
        if self.swap_motors:
            hw_left, hw_right = hw_right, hw_left

        try:
            # Motore Sinistro
            if hw_left > 0.5:
                self.dir_left1.on()
                self.dir_left2.off()
                self.pwm_left.value = self._calc_duty(abs(hw_left))
            elif hw_left < -0.5:
                self.dir_left1.off()
                self.dir_left2.on()
                self.pwm_left.value = self._calc_duty(abs(hw_left))
            else:
                self.dir_left1.off()
                self.dir_left2.off()
                self.pwm_left.value = 0 if not self.use_pwm else 0.0

            # Motore Destro
            if hw_right > 0.5:
                self.dir_right1.on()
                self.dir_right2.off()
                self.pwm_right.value = self._calc_duty(abs(hw_right))
            elif hw_right < -0.5:
                self.dir_right1.off()
                self.dir_right2.on()
                self.pwm_right.value = self._calc_duty(abs(hw_right))
            else:
                self.dir_right1.off()
                self.dir_right2.off()
                self.pwm_right.value = 0 if not self.use_pwm else 0.0
        except Exception as err:
            logging.error(f"Errore comando motori: {err}")

    def set_calibration(self, invert_left=None, invert_right=None, swap_motors=None, min_pwm_percent=None):
        with self._lock:
            if isinstance(invert_left, bool):
                self.invert_left = invert_left
            if isinstance(invert_right, bool):
                self.invert_right = invert_right
            if isinstance(swap_motors, bool):
                self.swap_motors = swap_motors
            if min_pwm_percent is not None:
                self.min_pwm_percent = max(0, min(100, int(min_pwm_percent)))
            self._apply_hw_outputs()
            logging.info(
                f"[CALIBRATION] Aggiornata live -> invert_left={self.invert_left}, "
                f"invert_right={self.invert_right}, swap_motors={self.swap_motors}, min_pwm={self.min_pwm_percent}%"
            )

    def set_motors(self, left_speed: int, right_speed: int, immediate: bool = False):
        """
        left_speed e right_speed: da -100 (retro max) a +100 (avanti max). 0 = stop.
        Con immediate=False applica una rampa progressiva (partenza dolce).
        """
        with self._lock:
            self.last_command_time = time.time()
            left_speed = max(-100, min(100, int(left_speed)))
            right_speed = max(-100, min(100, int(right_speed)))
            self.target_left = float(left_speed)
            self.target_right = float(right_speed)
            self.is_stopped = (left_speed == 0 and right_speed == 0 and abs(self.current_left) < 0.5 and abs(self.current_right) < 0.5)

            if (left_speed, right_speed) != self.last_logged:
                self.last_logged = (left_speed, right_speed)
                logging.info(f"[DRIVE] Target Motori -> SX={left_speed}% | DX={right_speed}%")

            if immediate:
                self.current_left = float(left_speed)
                self.current_right = float(right_speed)
                self.is_stopped = (left_speed == 0 and right_speed == 0)
                self._apply_hw_outputs()

    def stop(self, immediate: bool = True):
        if not self.is_stopped or self.target_left != 0 or self.target_right != 0:
            self.set_motors(0, 0, immediate=immediate)

    def _control_loop(self):
        tick_sec = 0.03
        last_tick = time.time()
        while self.running:
            time.sleep(tick_sec)
            now = time.time()
            dt = min(0.1, max(0.01, now - last_tick))
            last_tick = now
            with self._lock:
                # Watchdog fail-safe
                if (self.target_left != 0 or self.target_right != 0 or abs(self.current_left) > 0.5 or abs(self.current_right) > 0.5):
                    if (now - self.last_command_time) > self.watchdog_timeout:
                        logging.debug("Watchdog timeout: arresto motori per sicurezza.")
                        self.target_left = 0.0
                        self.target_right = 0.0
                        self.current_left = 0.0
                        self.current_right = 0.0
                        self.last_logged = (0, 0)
                        self.is_stopped = True
                        self._apply_hw_outputs()
                        continue

                if self.current_left != self.target_left or self.current_right != self.target_right:
                    self.current_left = self._step_ramp(self.current_left, self.target_left, dt)
                    self.current_right = self._step_ramp(self.current_right, self.target_right, dt)
                    self.is_stopped = (
                        self.target_left == 0 and self.target_right == 0
                        and abs(self.current_left) < 0.5 and abs(self.current_right) < 0.5
                    )
                    self._apply_hw_outputs()

    def cleanup(self):
        self.running = False
        self.set_motors(0, 0, immediate=True)
        if self.pwm_left:
            try:
                self.pwm_left.close()
                self.dir_left1.close()
                self.dir_left2.close()
                self.pwm_right.close()
                self.dir_right1.close()
                self.dir_right2.close()
            except Exception:
                pass


# ==============================================================================
# STREAMING VIDEO CAMERA MODULE 3 WIDE (MJPEG ZERO-LATENCY + 6 TABLET SIMULTANEI)
# ==============================================================================
class StreamingOutput(io.BufferedIOBase):
    """Buffer condiviso thread-safe: notifica istantaneamente tutti i 6 tablet."""
    def __init__(self):
        self.frame = None
        self.frame_id = 0
        self.condition = threading.Condition()

    def write(self, buf):
        with self.condition:
            self.frame = bytes(buf)
            self.frame_id += 1
            self.condition.notify_all()
        return len(buf)


stream_output = StreamingOutput()


# ------------------------------------------------------------------------------
# Registro client stream: evita le connessioni "fantasma" che saturano il Wi-Fi.
# Quando un tablet ricarica la pagina o si riconnette, la vecchia connessione TCP
# spesso resta aperta lato Pi (il tablet non manda mai FIN/RST): continuerebbe a
# ricevere video finché il tablet non spegne il Wi-Fi. Qui ogni nuova connessione
# dallo stesso IP chiude subito le più vecchie oltre il limite consentito.
# ------------------------------------------------------------------------------
STREAM_MAX_PER_IP = 2        # 2 = permette una seconda scheda/finestra sullo stesso dispositivo
STREAM_MAX_TOTAL = 12        # limite globale di sicurezza per il Pi 3B
STREAM_SNDBUF_BYTES = 64 * 1024   # buffer TCP piccolo: si scartano frame invece di accumulare secondi di ritardo
STREAM_WRITE_TIMEOUT_S = 4.0      # client che non riceve nulla per 4s = connessione morta
STREAM_TCP_USER_TIMEOUT_MS = 6000 # dati non confermati per 6s = peer sparito (tablet in standby / fuori copertura)

_TCP_USER_TIMEOUT = getattr(socket, "TCP_USER_TIMEOUT", 18)  # 18 = valore Linux


class StreamClientRegistry:
    def __init__(self):
        self.lock = threading.Lock()
        self.clients = []  # lista di dict {id, ip, sock, kicked}
        self.next_id = 0

    def register(self, ip, sock):
        to_kick = []
        with self.lock:
            self.next_id += 1
            client = {"id": self.next_id, "ip": ip, "sock": sock, "kicked": threading.Event()}
            self.clients.append(client)
            same_ip = [c for c in self.clients if c["ip"] == ip]
            if len(same_ip) > STREAM_MAX_PER_IP:
                to_kick.extend(same_ip[:len(same_ip) - STREAM_MAX_PER_IP])
            overflow = len(self.clients) - STREAM_MAX_TOTAL
            if overflow > 0:
                for c in self.clients:
                    if overflow <= 0:
                        break
                    if c is not client and c not in to_kick:
                        to_kick.append(c)
                        overflow -= 1
            total = len(self.clients)
        for c in to_kick:
            self._kick(c)
        logging.info(f"Stream video: nuovo client {ip} (client attivi: {total - len(to_kick)})")
        return client

    def unregister(self, client):
        with self.lock:
            if client in self.clients:
                self.clients.remove(client)
            total = len(self.clients)
        logging.info(f"Stream video: client {client['ip']} disconnesso (client attivi: {total})")

    @staticmethod
    def _kick(client):
        client["kicked"].set()
        try:
            # Sblocca subito un'eventuale write() bloccata sulla vecchia connessione
            client["sock"].shutdown(socket.SHUT_RDWR)
        except Exception:
            pass


stream_registry = StreamClientRegistry()


class ReuseThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 16


class MJPEGStreamHandler(BaseHTTPRequestHandler):
    # HTTP/1.0: ogni stream usa la propria connessione e viene chiusa a fine stream
    protocol_version = "HTTP/1.0"

    def do_GET(self):
        path = self.path.split('?', 1)[0]
        # /stream.bin: stesso flusso ma con Content-Type neutro. Safari/WebKit (tutti i
        # browser su iPad) tratta multipart/x-mixed-replace in modo speciale e con
        # fetch() non consegna i fotogrammi: la WebUI legge quindi /stream.bin.
        # /stream.mjpg resta per <img>, VLC e browser da PC.
        if path in ['/stream.mjpg', '/stream', '/', '/stream.bin']:
            raw_stream = (path == '/stream.bin')
            sock = self.connection
            for level, opt, val in (
                (socket.IPPROTO_TCP, socket.TCP_NODELAY, 1),
                (socket.SOL_SOCKET, socket.SO_SNDBUF, STREAM_SNDBUF_BYTES),
                (socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1),
                (socket.IPPROTO_TCP, _TCP_USER_TIMEOUT, STREAM_TCP_USER_TIMEOUT_MS),
            ):
                try:
                    sock.setsockopt(level, opt, val)
                except Exception:
                    pass
            try:
                sock.settimeout(STREAM_WRITE_TIMEOUT_S)
            except Exception:
                pass

            client = stream_registry.register(self.client_address[0], sock)
            try:
                self.send_response(200)
                self.send_header('Age', '0')
                self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate, private')
                self.send_header('Pragma', 'no-cache')
                self.send_header('Access-Control-Allow-Origin', '*')
                self.send_header('Connection', 'close')
                if raw_stream:
                    self.send_header('Content-Type', 'application/octet-stream')
                    self.send_header('X-Content-Type-Options', 'nosniff')
                else:
                    self.send_header('Content-Type', 'multipart/x-mixed-replace; boundary=FRAME')
                self.end_headers()
                last_sent_id = -1
                while not client["kicked"].is_set():
                    with stream_output.condition:
                        if stream_output.frame_id == last_sent_id or stream_output.frame is None:
                            stream_output.condition.wait(timeout=2.0)
                        if stream_output.frame is None or stream_output.frame_id == last_sent_id:
                            continue
                        # Sempre l'ultimo frame disponibile: i client lenti saltano frame
                        # invece di accumulare ritardo
                        frame = stream_output.frame
                        last_sent_id = stream_output.frame_id
                    header = (
                        b'--FRAME\r\nContent-Type: image/jpeg\r\nContent-Length: '
                        + str(len(frame)).encode('ascii') + b'\r\n\r\n'
                    )
                    self.wfile.write(header)
                    self.wfile.write(frame)
                    self.wfile.write(b'\r\n')
                    self.wfile.flush()
            except Exception:
                pass
            finally:
                stream_registry.unregister(client)
                self.close_connection = True
        elif path == '/snapshot.jpg':
            frame = stream_output.frame
            if frame:
                self.send_response(200)
                self.send_header('Content-Type', 'image/jpeg')
                self.send_header('Content-Length', str(len(frame)))
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Access-Control-Allow-Origin', '*')
                self.end_headers()
                self.wfile.write(frame)
            else:
                self.send_response(503)
                self.end_headers()
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, format, *args):
        return


def start_camera_capture(
    width=960,
    height=540,
    fps=15,
    bitrate=2500000,
    encoder_type="mjpeg",
    jpeg_quality=80,
    rotate_180=False,
    focus_mode="manual",
    lens_position=0.5,
):
    """
    Configura Picamera2 ottimizzata per Camera Module 3 Wide (TNBA2004 / IMX708)
    su Raspberry Pi 3 B v1.2 (32-bit):
    - Forza il readout sensore full-FOV 2x2 binned (2304x1296) per evitare il crop
      centrale 1536x864 e raccogliere più luce con meno rumore.
    - Risoluzione 960x540 (qHD 16:9) @ 15fps con bitrate 2.5 Mbps: ~21 KB/frame.
      Con 6 tablet sono ~15 Mbps totali, sostenibili dal Wi-Fi 2.4 GHz del Pi 3B
      (a 5.5 Mbps x 6 = 33 Mbps il Wi-Fi si saturava e lo stream si bloccava).
    - Esposizione Normal + anti-sfarfallio 50Hz per interni scolastici puliti.
    - Fuoco fisso iperfocale (0.5 diottrie = ~2m -> nitido da ~65cm a infinito).
    """
    if HAS_CAMERA:
        logging.info(
            f"Avvio CSI Camera Module 3 Wide ({width}x{height} @ {fps}fps, "
            f"encoder={encoder_type}, bitrate={bitrate/1e6:.1f}Mbps, rotate_180={rotate_180}, "
            f"focus={focus_mode}, lens={lens_position})..."
        )
        try:
            picam2 = Picamera2()
            config_kwargs = {
                "main": {"size": (width, height)},
                "controls": {"FrameRate": fps},
                "buffer_count": 4,
            }
            if rotate_180 and Transform is not None:
                config_kwargs["transform"] = Transform(hflip=1, vflip=1)

            # Forza readout 2304x1296 su IMX708 per mantenere tutto il grandangolo 120° senza crop
            try:
                sensor_modes = getattr(picam2, "sensor_modes", []) or []
                has_full_fov_binning = any(
                    m.get("size") == (2304, 1296) for m in sensor_modes if isinstance(m, dict)
                )
                if has_full_fov_binning:
                    config_kwargs["sensor"] = {"output_size": (2304, 1296)}
                    logging.info("Modalità sensore selezionata: 2304x1296 (2x2 binned, Full FOV 120°)")
            except Exception as mode_err:
                logging.debug(f"Auto-selezione sensor_modes: {mode_err}")

            try:
                video_config = picam2.create_video_configuration(**config_kwargs)
            except TypeError:
                config_kwargs.pop("sensor", None)
                config_kwargs.pop("buffer_count", None)
                video_config = picam2.create_video_configuration(**config_kwargs)

            picam2.configure(video_config)

            # Controlli ottica, esposizione pulita e nitidezza per interni
            if HAS_LIBCAMERA_CONTROLS:
                cam_controls = {}
                if focus_mode == "continuous":
                    cam_controls["AfMode"] = controls.AfModeEnum.Continuous
                    cam_controls["AfSpeed"] = controls.AfSpeedEnum.Normal
                    if hasattr(controls, "AfRangeEnum"):
                        cam_controls["AfRange"] = controls.AfRangeEnum.Normal
                elif focus_mode == "auto":
                    cam_controls["AfMode"] = controls.AfModeEnum.Auto
                else:
                    # 0.5 diottrie (~2m) mantiene a fuoco da ~65cm a infinito su Wide 2.75mm f/2.2
                    cam_controls["AfMode"] = controls.AfModeEnum.Manual
                    cam_controls["LensPosition"] = float(lens_position)

                # Esposizione Normal: evita gain/ISO altissimi che sgranano l'immagine al chiuso
                if hasattr(controls, "AeExposureModeEnum"):
                    cam_controls["AeExposureMode"] = controls.AeExposureModeEnum.Normal
                if hasattr(controls, "AeFlickerModeEnum"):
                    try:
                        cam_controls["AeFlickerMode"] = controls.AeFlickerModeEnum.Manual
                        cam_controls["AeFlickerPeriod"] = 10000  # 50Hz rete elettrica EU/IT
                    except Exception:
                        pass

                cam_controls["Sharpness"] = 1.3
                cam_controls["Contrast"] = 1.05
                cam_controls["Saturation"] = 1.05

                for ctrl_key, ctrl_val in cam_controls.items():
                    try:
                        picam2.set_controls({ctrl_key: ctrl_val})
                    except Exception as ctrl_err:
                        logging.warning(f"Controllo camera {ctrl_key} non applicato: {ctrl_err}")
                logging.info(f"Controlli camera applicati: {', '.join(cam_controls.keys())}")

            if encoder_type == "jpeg":
                from picamera2.encoders import JpegEncoder
                encoder = JpegEncoder(q=max(40, min(95, int(jpeg_quality))), num_threads=2)
                logging.info(f"Encoder selezionato: JpegEncoder qualità costante Q={jpeg_quality}")
            else:
                encoder = MJPEGEncoder(bitrate=int(bitrate))
                logging.info(f"Encoder selezionato: MJPEGEncoder hardware @ {bitrate/1e6:.1f} Mbps")

            picam2.start_recording(encoder, FileOutput(stream_output))
            if focus_mode == "auto":
                try:
                    picam2.autofocus_cycle(wait=False)
                except Exception:
                    pass
            logging.info("Streaming MJPEG avviato con successo!")
            return picam2
        except Exception as e:
            logging.warning(f"Errore hardware CSI Camera ({e}). Attivazione flusso test pattern.")

    # Fallback test pattern se eseguito senza telecamera collegata
    def fallback_loop():
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            logging.warning("Pillow non installato: stream fallback disabilitato.")
            return

        logging.info("Generazione test pattern video Fermi Mantova...")
        t = 0
        while True:
            t += 1
            img = Image.new('RGB', (width, height), color=(15, 23, 42))
            draw = ImageDraw.Draw(img)
            for x in range(0, width, 40):
                draw.line([(x, 0), (x, height)], fill=(30, 41, 59), width=1)
            for y in range(0, height, 40):
                draw.line([(0, y), (width, y)], fill=(30, 41, 59), width=1)

            cx, cy = width // 2, height // 2
            draw.line([(cx - 25, cy), (cx + 25, cy)], fill=(16, 185, 129), width=2)
            draw.line([(cx, cy - 25), (cx, cy + 25)], fill=(16, 185, 129), width=2)
            draw.ellipse([(cx - 18, cy - 18), (cx + 18, cy + 18)], outline=(16, 185, 129), width=2)
            draw.text((16, 16), "I.S. E. FERMI MANTOVA - CAMERA 3 WIDE TEST", fill=(241, 245, 249))
            draw.text((16, 36), f"{width}x{height} 16:9 | {fps} FPS | FRAME {t:06d}", fill=(56, 189, 248))

            buf = io.BytesIO()
            img.save(buf, format='JPEG', quality=80)
            stream_output.write(buf.getvalue())
            time.sleep(1.0 / fps)

    threading.Thread(target=fallback_loop, daemon=True).start()
    return None


# ==============================================================================
# TELEMETRIA SISTEMA RASPBERRY PI 3 B v1.2
# ==============================================================================
def get_cpu_temperature():
    try:
        with open("/sys/class/thermal/thermal_zone0/temp", "r") as f:
            return round(float(f.read().strip()) / 1000.0, 1)
    except Exception:
        return 45.0


def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


# ==============================================================================
# CLIENT WEBSOCKET VERSO LA DASHBOARD CENTRALE
# ==============================================================================
stop_event = threading.Event()
active_ws_app = None


def run_websocket_client(server_url: str, motor_driver: L298NMotorDriver):
    global active_ws_app
    while not stop_event.is_set():
        try:
            base = server_url.rstrip('/')
            ws_url = f"{base}/ws?role=robot"
            logging.info(f"Connessione al server centrale: {ws_url}...")

            def on_open(ws):
                logging.info(">> Robot connesso con successo al server centrale!")

                def telemetry_worker():
                    while not stop_event.is_set() and ws.sock and ws.sock.connected:
                        try:
                            msg = {
                                "type": "telemetry",
                                "temp": get_cpu_temperature(),
                                "battery": 92,
                                "ip": get_local_ip(),
                                "timestamp": time.time()
                            }
                            ws.send(json.dumps(msg))
                        except Exception:
                            break
                        stop_event.wait(2.0)

                threading.Thread(target=telemetry_worker, daemon=True).start()

            def on_message(ws, raw):
                try:
                    data = json.loads(raw)
                    msg_type = data.get("type")
                    if msg_type == "drive":
                        left = int(data.get("left", 0))
                        right = int(data.get("right", 0))
                        is_emergency = bool(data.get("emergency"))
                        motor_driver.set_motors(left, right, immediate=is_emergency)
                    elif msg_type == "calibration":
                        motor_driver.set_calibration(
                            invert_left=data.get("invertLeft"),
                            invert_right=data.get("invertRight"),
                            swap_motors=data.get("swapMotors"),
                            min_pwm_percent=data.get("minPwmPercent"),
                        )
                    elif msg_type == "ping":
                        ws.send(json.dumps({"type": "pong"}))
                except Exception as e:
                    logging.error(f"Errore parsing messaggio server: {e}")

            def on_error(ws, error):
                if not stop_event.is_set():
                    logging.warning(f"Avviso WebSocket: {error}")
                motor_driver.set_motors(0, 0)

            def on_close(ws, close_status_code, close_msg):
                if not stop_event.is_set():
                    logging.warning("Connessione con il server chiusa. Arresto motori per sicurezza.")
                motor_driver.set_motors(0, 0)

            active_ws_app = websocket.WebSocketApp(
                ws_url,
                on_open=on_open,
                on_message=on_message,
                on_error=on_error,
                on_close=on_close
            )
            # Timeout ping tollerante: con Wi-Fi carico 2s causavano riconnessioni a raffica.
            # La sicurezza motori resta garantita dal watchdog indipendente (700ms).
            active_ws_app.run_forever(ping_interval=5, ping_timeout=4)

        except Exception as e:
            if not stop_event.is_set():
                logging.error(f"Eccezione di connessione: {e}")
            motor_driver.set_motors(0, 0)
        finally:
            active_ws_app = None

        if not stop_event.is_set():
            logging.info("Tentativo di riconnessione tra 3 secondi...")
            stop_event.wait(3.0)


# ==============================================================================
# MAIN ENTRY POINT
# ==============================================================================
def main():
    parser = argparse.ArgumentParser(description="Fermi Mantova - Rover Open Day Controller (Pi 3B + Cam 3 Wide)")
    parser.add_argument("--server", default="ws://192.168.1.100:8080", help="URL WebSocket server (es. ws://192.168.1.100:8080)")
    parser.add_argument("--cam-port", type=int, default=8081, help="Porta HTTP stream MJPEG telecamera CSI")
    parser.add_argument("--width", type=int, default=960, help="Larghezza video (default 960 per 16:9 Wide nitido)")
    parser.add_argument("--height", type=int, default=540, help="Altezza video (default 540 per 16:9 Wide nitido)")
    parser.add_argument("--fps", type=int, default=15, help="Frame rate video (default 15fps)")
    parser.add_argument("--bitrate", type=int, default=2500000, help="Bitrate MJPEG hardware in bps PER TABLET (default 2500000 = 2.5 Mbps; x6 tablet = 15 Mbps)")
    parser.add_argument("--encoder", choices=["mjpeg", "jpeg"], default="mjpeg", help="Encoder video: mjpeg hardware (default) o jpeg qualità costante")
    parser.add_argument("--jpeg-quality", type=int, default=80, help="Qualità JPEG 40-95 usata con --encoder jpeg (default 80)")
    parser.add_argument("--rotate-180", action="store_true", dest="rotate_180", default=False, help="Abilita rotazione 180° se la camera è capovolta (default: dritta)")
    parser.add_argument("--focus-mode", choices=["manual", "auto", "continuous"], default="manual", help="Fuoco Camera 3: manual iperfocale (default), auto all'avvio o continuous")
    parser.add_argument("--lens-position", type=float, default=0.5, help="Posizione lente manuale in diottrie (default 0.5 = ~2m, nitido da 65cm a infinito)")
    parser.add_argument("--pwm-freq", type=int, default=100, help="Frequenza PWM L298N/L298D in Hz (default 100)")
    parser.add_argument("--no-pwm", action="store_true", help="Usa ENA/ENB in modalità digitale pura ON/OFF (senza PWM)")
    parser.add_argument("--min-pwm", type=int, default=0, help="Soglia minima PWM anti-stallo (es. 55, 70 o 100)")
    parser.add_argument("--ramp-rate", type=float, default=110.0, help="Velocità rampa soft-start in %%/s (default 110, più basso = partenza più lenta)")
    parser.add_argument("--no-invert-left", action="store_false", dest="invert_left", default=True, help="Non invertire polarità motore sinistro (default: invertito)")
    parser.add_argument("--no-invert-right", action="store_false", dest="invert_right", default=True, help="Non invertire polarità motore destro (default: invertito)")
    parser.add_argument("--no-swap-motors", action="store_false", dest="swap_motors", default=True, help="Non scambiare canale sinistro e destro (default: scambiati)")
    parser.add_argument("--test-motors", action="store_true", help="Esegue un test diretto dei motori L298N e poi esce")
    parser.add_argument("--ena", type=int, default=PIN_ENA, help="GPIO BCM per ENA (sinistro)")
    parser.add_argument("--in1", type=int, default=PIN_IN1, help="GPIO BCM per IN1 (sinistro)")
    parser.add_argument("--in2", type=int, default=PIN_IN2, help="GPIO BCM per IN2 (sinistro)")
    parser.add_argument("--enb", type=int, default=PIN_ENB, help="GPIO BCM per ENB (destro)")
    parser.add_argument("--in3", type=int, default=PIN_IN3, help="GPIO BCM per IN3 (destro)")
    parser.add_argument("--in4", type=int, default=PIN_IN4, help="GPIO BCM per IN4 (destro)")
    args = parser.parse_args()

    print("\n" + "=" * 66)
    print("   I.S. ENRICO FERMI - MANTOVA | INDIRIZZO TELECOMUNICAZIONI")
    print("   ROVER OPEN DAY | PI 3B v1.2 + L298N + CAMERA 3 WIDE (TNBA2004)")
    print("=" * 66 + "\n")

    motor_driver = L298NMotorDriver(
        ena=args.ena, in1=args.in1, in2=args.in2,
        enb=args.enb, in3=args.in3, in4=args.in4,
        pwm_freq=args.pwm_freq, use_pwm=(not args.no_pwm),
        invert_left=args.invert_left, invert_right=args.invert_right,
        swap_motors=args.swap_motors, min_pwm_percent=args.min_pwm,
        ramp_rate=args.ramp_rate
    )

    if args.test_motors:
        logging.info("=== AVVIO TEST MOTORI DIRETTO (SENZA SERVER) ===")
        try:
            for label, l_spd, r_spd in [
                ("Motore SINISTRO avanti 100%", 100, 0),
                ("Motore SINISTRO indietro 100%", -100, 0),
                ("Motore DESTRO avanti 100%", 0, 100),
                ("Motore DESTRO indietro 100%", 0, -100),
                ("Entrambi AVANTI 100%", 100, 100),
            ]:
                logging.info(f"TEST: {label}")
                for i in range(4):
                    motor_driver.set_motors(l_spd, r_spd, immediate=True)
                    if i == 0 and motor_driver.pwm_left:
                        logging.info(
                            f"   Stato Pin -> ENA={motor_driver.pwm_left.value} "
                            f"IN1={motor_driver.dir_left1.value} IN2={motor_driver.dir_left2.value} | "
                            f"ENB={motor_driver.pwm_right.value} "
                            f"IN3={motor_driver.dir_right1.value} IN4={motor_driver.dir_right2.value}"
                        )
                    time.sleep(0.35)
                motor_driver.set_motors(0, 0, immediate=True)
                time.sleep(0.5)
        finally:
            motor_driver.cleanup()
        logging.info("=== TEST MOTORI COMPLETATO ===")
        return

    picam2_instance = start_camera_capture(
        width=args.width,
        height=args.height,
        fps=args.fps,
        bitrate=args.bitrate,
        encoder_type=args.encoder,
        jpeg_quality=args.jpeg_quality,
        rotate_180=args.rotate_180,
        focus_mode=args.focus_mode,
        lens_position=args.lens_position,
    )

    # ReuseThreadingHTTPServer permette a tutti i 6 tablet di ricevere lo stream e previene Errno 98 al riavvio
    try:
        cam_server = ReuseThreadingHTTPServer(('0.0.0.0', args.cam_port), MJPEGStreamHandler)
    except OSError as bind_err:
        logging.error(
            f"Porta {args.cam_port} già occupata ({bind_err}). "
            f"Chiudi il processo precedente (es: pkill -f robot_controller.py o sudo systemctl stop fermi_rover)."
        )
        motor_driver.cleanup()
        if picam2_instance:
            try:
                picam2_instance.stop_recording()
                picam2_instance.close()
            except Exception:
                pass
        sys.exit(1)

    local_ip = get_local_ip()
    logging.info(f"Stream video MJPEG Multi-Tablet su: http://{local_ip}:{args.cam_port}/stream.mjpg")
    threading.Thread(target=cam_server.serve_forever, daemon=True).start()

    def handle_exit_signal(signum, _frame):
        logging.info(f"Segnale di arresto ricevuto ({signum}). Chiusura sicura in corso...")
        stop_event.set()
        motor_driver.set_motors(0, 0)
        if active_ws_app:
            try:
                active_ws_app.close()
            except Exception:
                pass

    signal.signal(signal.SIGINT, handle_exit_signal)
    signal.signal(signal.SIGTERM, handle_exit_signal)

    try:
        run_websocket_client(args.server, motor_driver)
    except KeyboardInterrupt:
        stop_event.set()
        logging.info("Interruzione richiesta da utente (Ctrl+C). Arresto sicuro.")
    finally:
        stop_event.set()
        motor_driver.cleanup()
        if picam2_instance:
            try:
                picam2_instance.stop_recording()
                picam2_instance.close()
            except Exception:
                pass
        try:
            cam_server.shutdown()
            cam_server.server_close()
        except Exception:
            pass
        logging.info("Arresto completato. GPIO, porta 8081 e Camera rilasciati.")


if __name__ == "__main__":
    main()
