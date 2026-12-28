/**
 * Nintendo Switch 2 Joy-Con 2 Web Bluetooth driver & report parser.
 *
 * Protocol constants and packet layouts verified against:
 *  - mascii/joy-con-2-web-bluetooth-api-demo
 *  - TheFrano/joycon2cpp
 *  - libsdl-org/SDL (SDL_hidapi_switch2.c)
 */

import {
  ACCEL_G_PER_LSB,
  GYRO_RAD_PER_LSB,
  RAD_TO_DEG,
  DEFAULT_AXIS_MAP,
  MahonyFilter,
  applyAxisMap,
  quatToEulerDeg,
} from "./imu.js";

export { AXIS_PRESETS, DEFAULT_AXIS_MAP, quatToCssMatrix3d } from "./imu.js";

export const NINTENDO_COMPANY_ID = 0x0553;

export const SERVICE_UUID = "ab7de9be-89fe-49ad-828f-118f09df7fd0";
export const INPUT_REPORT_UUID = "ab7de9be-89fe-49ad-828f-118f09df7fd2";
export const WRITE_COMMAND_UUID = "649d4ac9-8eb7-4e6c-af44-1ea54fe5f005";

export const PID_MAP = {
  L: [0x67, 0x20], // 0x2067 little-endian
  R: [0x66, 0x20], // 0x2066 little-endian
};

const MOUSE_WRAP_MAX = 65536;
const MOUSE_WRAP_HALF = MOUSE_WRAP_MAX / 2;
export const MOUSE_LIFT_THRESHOLD = 0x0c00;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function calcWrapDelta(current, previous) {
  let delta = current - previous;
  if (delta > MOUSE_WRAP_HALF) delta -= MOUSE_WRAP_MAX;
  else if (delta < -MOUSE_WRAP_HALF) delta += MOUSE_WRAP_MAX;
  return delta;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function cloneAxisMap(map = DEFAULT_AXIS_MAP) {
  return {
    src: [...map.src],
    invert: [...map.invert],
  };
}

export function createEmptyState(side, axisMap = DEFAULT_AXIS_MAP) {
  return {
    side,
    connected: false,
    connecting: false,
    deviceName: "",
    packetCount: 0,
    counter: 0,
    hz: 0,
    ledMask: side === "L" ? 0x01 : 0x03,
    buttons:
      side === "L"
        ? {
            up: false,
            down: false,
            left: false,
            right: false,
            l: false,
            zl: false,
            sl: false,
            sr: false,
            minus: false,
            capture: false,
            stick: false,
          }
        : {
            a: false,
            b: false,
            x: false,
            y: false,
            r: false,
            zr: false,
            sl: false,
            sr: false,
            plus: false,
            home: false,
            c: false,
            stick: false,
          },
    stick: {
      rawX: 2048,
      rawY: 2048,
      centerX: 2048,
      centerY: 2048,
      x: 0,
      y: 0,
      calibratedCenter: false,
    },
    mouse: {
      initialized: false,
      rawX: 0,
      rawY: 0,
      dx: 0,
      dy: 0,
      accX: 0,
      accY: 0,
      squal: 0,
      lod: 0,
      onSurface: false,
    },
    imu: {
      available: false,
      axisMap: cloneAxisMap(axisMap),
      filter: new MahonyFilter(),
      lastTimestampMs: null,
      accelRaw: { x: 0, y: 0, z: 0 },
      gyroRaw: { x: 0, y: 0, z: 0 },
      accelG: { x: 0, y: 0, z: 0 },
      gyroDps: { x: 0, y: 0, z: 0 },
      quat: { w: 1, x: 0, y: 0, z: 0 },
      pitch: 0,
      roll: 0,
      yaw: 0,
    },
    batteryMv: null,
    rawBytes: new Uint8Array(63),
    prevRawBytes: new Uint8Array(63),
    lastReportLen: 0,
  };
}

export function parseInputReport(dataView, state, nowMs = performance.now()) {
  const len = dataView.byteLength;
  if (len < 7) return state;

  // Snapshot previous bytes for diff highlighting
  const raw = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    raw[i] = dataView.getUint8(i);
  }
  state.prevRawBytes = state.rawBytes;
  state.rawBytes = raw;
  state.lastReportLen = len;
  state.packetCount++;
  state.counter = raw[0];

  // Buttons (bytes 4, 5, 6)
  const b4 = raw[4];
  const b5 = raw[5];
  const b6 = raw[6];

  if (state.side === "L") {
    state.buttons.down = (b6 & 0x01) !== 0;
    state.buttons.up = (b6 & 0x02) !== 0;
    state.buttons.right = (b6 & 0x04) !== 0;
    state.buttons.left = (b6 & 0x08) !== 0;
    state.buttons.sr = (b6 & 0x10) !== 0;
    state.buttons.sl = (b6 & 0x20) !== 0;
    state.buttons.l = (b6 & 0x40) !== 0;
    state.buttons.zl = (b6 & 0x80) !== 0;
    state.buttons.minus = (b5 & 0x01) !== 0;
    state.buttons.stick = (b5 & 0x08) !== 0;
    state.buttons.capture = (b5 & 0x20) !== 0;
  } else {
    state.buttons.y = (b4 & 0x01) !== 0;
    state.buttons.x = (b4 & 0x02) !== 0;
    state.buttons.b = (b4 & 0x04) !== 0;
    state.buttons.a = (b4 & 0x08) !== 0;
    state.buttons.sr = (b4 & 0x10) !== 0;
    state.buttons.sl = (b4 & 0x20) !== 0;
    state.buttons.r = (b4 & 0x40) !== 0;
    state.buttons.zr = (b4 & 0x80) !== 0;
    state.buttons.plus = (b5 & 0x02) !== 0;
    state.buttons.stick = (b5 & 0x04) !== 0;
    state.buttons.home = (b5 & 0x10) !== 0;
    state.buttons.c = (b5 & 0x40) !== 0;
  }

  // 12-bit packed analog stick (Left: bytes 10..12, Right: bytes 13..15)
  if (len >= 16) {
    const off = state.side === "L" ? 10 : 13;
    const rawX = ((raw[off + 1] & 0x0f) << 8) | raw[off];
    const rawY = (raw[off + 2] << 4) | ((raw[off + 1] & 0xf0) >> 4);
    state.stick.rawX = rawX;
    state.stick.rawY = rawY;

    // Auto-capture initial neutral center on first non-zero packet
    if (!state.stick.calibratedCenter && (rawX !== 0 || rawY !== 0)) {
      if (Math.abs(rawX - 2048) < 400 && Math.abs(rawY - 2048) < 400) {
        state.stick.centerX = rawX;
        state.stick.centerY = rawY;
      }
      state.stick.calibratedCenter = true;
    }

    const halfSpan = 1350; // Typical Joy-Con stick throw from center
    state.stick.x = clamp((rawX - state.stick.centerX) / halfSpan, -1, 1);
    state.stick.y = clamp((rawY - state.stick.centerY) / halfSpan, -1, 1);
  }

  // Optical mouse sensor (bytes 0x10..0x17: X, Y, surface quality, lift-off distance)
  if (len >= 0x18) {
    const rawX = dataView.getUint16(0x10, true);
    const rawY = dataView.getUint16(0x12, true);
    const squal = dataView.getUint16(0x14, true);
    const lod = dataView.getUint16(0x16, true);

    const lifted =
      lod >= MOUSE_LIFT_THRESHOLD ||
      (lod === 0x00ff && squal === 0) ||
      (lod === 0 && squal === 0);
    const onSurface = !lifted;

    if (!state.mouse.initialized) {
      state.mouse.rawX = rawX;
      state.mouse.rawY = rawY;
      state.mouse.dx = 0;
      state.mouse.dy = 0;
      state.mouse.initialized = true;
    } else {
      const dx = calcWrapDelta(rawX, state.mouse.rawX);
      const dy = calcWrapDelta(rawY, state.mouse.rawY);
      state.mouse.rawX = rawX;
      state.mouse.rawY = rawY;
      state.mouse.dx = dx;
      state.mouse.dy = dy;
      if (onSurface) {
        state.mouse.accX += dx;
        state.mouse.accY += dy;
      }
    }

    state.mouse.squal = squal;
    state.mouse.lod = lod;
    state.mouse.onSurface = onSurface;
  }

  // Battery voltage (bytes 0x1C..0x1D, mV if in plausible Li-ion range)
  if (len >= 0x1e) {
    const mv = dataView.getUint16(0x1c, true);
    state.batteryMv = mv >= 2800 && mv <= 4500 ? mv : null;
  }

  // 6-Axis IMU (bytes 0x30..0x3B when common report marker 0x29 === 0x01)
  if (len >= 0x3c && raw[0x29] === 0x01) {
    const ax = dataView.getInt16(0x30, true);
    const ay = dataView.getInt16(0x32, true);
    const az = dataView.getInt16(0x34, true);
    const gx = dataView.getInt16(0x36, true);
    const gy = dataView.getInt16(0x38, true);
    const gz = dataView.getInt16(0x3a, true);

    const hasNonZero =
      ax !== 0 || ay !== 0 || az !== 0 || gx !== 0 || gy !== 0 || gz !== 0;

    if (hasNonZero) {
      state.imu.available = true;
      state.imu.accelRaw = { x: ax, y: ay, z: az };
      state.imu.gyroRaw = { x: gx, y: gy, z: gz };

      // Map raw hardware axes into body frame (+X Right, +Y Up, +Z Front)
      const rawAccelG = {
        x: ax * ACCEL_G_PER_LSB,
        y: ay * ACCEL_G_PER_LSB,
        z: az * ACCEL_G_PER_LSB,
      };
      const rawGyroRad = {
        x: gx * GYRO_RAD_PER_LSB,
        y: gy * GYRO_RAD_PER_LSB,
        z: gz * GYRO_RAD_PER_LSB,
      };

      const accelG = applyAxisMap(rawAccelG, state.imu.axisMap);
      const gyroRad = applyAxisMap(rawGyroRad, state.imu.axisMap);

      state.imu.accelG = accelG;
      state.imu.gyroDps = {
        x: gyroRad.x * RAD_TO_DEG,
        y: gyroRad.y * RAD_TO_DEG,
        z: gyroRad.z * RAD_TO_DEG,
      };

      const dt =
        state.imu.lastTimestampMs === null
          ? 1 / 60
          : (nowMs - state.imu.lastTimestampMs) / 1000;
      state.imu.lastTimestampMs = nowMs;

      const q = state.imu.filter.update(accelG, gyroRad, dt);
      state.imu.quat = q;

      const euler = quatToEulerDeg(q);
      state.imu.pitch = euler.pitch;
      state.imu.roll = euler.roll;
      state.imu.yaw = euler.yaw;
    }
  }

  return state;
}

export class JoyCon2Connection {
  constructor(side, { onState, onLog, onDisconnect, axisMap = DEFAULT_AXIS_MAP }) {
    this.side = side;
    this.onState = onState;
    this.onLog = onLog || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.axisMap = cloneAxisMap(axisMap);
    this.state = createEmptyState(side, this.axisMap);
    this.device = null;
    this.server = null;
    this.writeChar = null;
    this.inputChar = null;
    this._hzWindowStart = 0;
    this._hzWindowPackets = 0;
    this._boundNotification = this._handleNotification.bind(this);
    this._boundDisconnect = this._handleDisconnect.bind(this);
  }

  setAxisMap(axisMap) {
    this.axisMap = cloneAxisMap(axisMap);
    this.state.imu.axisMap = cloneAxisMap(axisMap);
    this.state.imu.filter.reset();
    this.state.imu.lastTimestampMs = null;
    this.onState(this.state);
  }

  resetYaw() {
    this.state.imu.filter.resetYaw();
    const q = this.state.imu.filter.getDisplayQuat();
    this.state.imu.quat = q;
    const euler = quatToEulerDeg(q);
    this.state.imu.pitch = euler.pitch;
    this.state.imu.roll = euler.roll;
    this.state.imu.yaw = euler.yaw;
    this.onState(this.state);
  }

  async connect({ relaxedFilter = false } = {}) {
    if (!navigator.bluetooth) {
      throw new Error(
        "Web Bluetooth API is not supported in this browser. Use Google Chrome or Microsoft Edge.",
      );
    }

    this.state.connecting = true;
    this.onState(this.state);

    const isBluefy = navigator.userAgent.includes("Bluefy");
    let requestOptions;

    if (relaxedFilter) {
      requestOptions = {
        filters: [
          { manufacturerData: [{ companyIdentifier: NINTENDO_COMPANY_ID }] },
          { namePrefix: "Joy-Con" },
        ],
        optionalServices: [SERVICE_UUID],
      };
    } else if (isBluefy) {
      requestOptions = {
        filters: [{ name: `Joy-Con 2 (${this.side})` }],
        optionalServices: [SERVICE_UUID],
      };
    } else {
      requestOptions = {
        filters: [
          {
            manufacturerData: [
              {
                companyIdentifier: NINTENDO_COMPANY_ID,
                dataPrefix: new Uint8Array([
                  0x00,
                  0x00,
                  0x00,
                  0x00,
                  0x00,
                  ...PID_MAP[this.side],
                ]),
                mask: new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff]),
              },
            ],
          },
        ],
        optionalServices: [SERVICE_UUID],
      };
    }

    try {
      this.onLog(`Requesting Joy-Con 2 (${this.side}) via Web Bluetooth...`);
      const device = await navigator.bluetooth.requestDevice(requestOptions);
      if (!device.gatt) {
        throw new Error("Selected Bluetooth device does not expose a GATT server.");
      }

      this.device = device;
      this.device.addEventListener("gattserverdisconnected", this._boundDisconnect);
      this.state.deviceName = device.name || `Joy-Con 2 (${this.side})`;

      this.onLog(`Connecting GATT to "${this.state.deviceName}"...`);
      this.server = await device.gatt.connect();

      this.onLog(`Getting primary service ${SERVICE_UUID}...`);
      const service = await this.server.getPrimaryService(SERVICE_UUID);

      this.writeChar = await service.getCharacteristic(WRITE_COMMAND_UUID);
      this.inputChar = await service.getCharacteristic(INPUT_REPORT_UUID);

      this.onLog("Sending Joy-Con 2 init handshake (LED + feature mask + sensors)...");
      await this.setPlayerLeds(this.state.ledMask);
      await sleep(450);

      // Feature enable mask (buttons, sticks, optical mouse, IMU)
      await this.writeCommand(
        new Uint8Array([
          0x0c, 0x91, 0x01, 0x02, 0x00, 0x04, 0x00, 0x00, 0xff, 0x00, 0x00, 0x00,
        ]),
      );
      await sleep(450);

      // Start streaming full sensor reports
      await this.writeCommand(
        new Uint8Array([
          0x0c, 0x91, 0x01, 0x04, 0x00, 0x04, 0x00, 0x00, 0xff, 0x00, 0x00, 0x00,
        ]),
      );

      this.onLog("Subscribing to input report notifications...");
      this.inputChar.addEventListener(
        "characteristicvaluechanged",
        this._boundNotification,
      );
      await this.inputChar.startNotifications();

      this._hzWindowStart = performance.now();
      this._hzWindowPackets = 0;
      this.state.connected = true;
      this.state.connecting = false;
      this.onLog(`Joy-Con 2 (${this.side}) connected and streaming!`);
      this.onState(this.state);
    } catch (err) {
      this.state.connecting = false;
      this.state.connected = false;
      this.onState(this.state);
      throw err;
    }
  }

  async writeCommand(bytes) {
    if (!this.writeChar) return;
    if (typeof this.writeChar.writeValueWithoutResponse === "function") {
      await this.writeChar.writeValueWithoutResponse(bytes);
    } else {
      await this.writeChar.writeValue(bytes);
    }
  }

  async setPlayerLeds(mask) {
    this.state.ledMask = mask & 0x0f;
    const pkt = new Uint8Array([
      0x09,
      0x91,
      0x01,
      0x07,
      0x00,
      0x08,
      0x00,
      0x00,
      this.state.ledMask,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00,
      0x00,
    ]);
    await this.writeCommand(pkt);
    this.onState(this.state);
  }

  async playChime(sampleId = 0x04) {
    const pkt = new Uint8Array([
      0x0a,
      0x91,
      0x01,
      0x02,
      0x00,
      0x04,
      0x00,
      0x00,
      sampleId & 0xff,
      0x00,
      0x00,
      0x00,
    ]);
    await this.writeCommand(pkt);
  }

  recenterStick() {
    this.state.stick.centerX = this.state.stick.rawX;
    this.state.stick.centerY = this.state.stick.rawY;
    this.state.stick.calibratedCenter = true;
    this.onState(this.state);
  }

  resetMouseOrigin() {
    this.state.mouse.accX = 0;
    this.state.mouse.accY = 0;
    this.onState(this.state);
  }

  async disconnect() {
    if (this.inputChar) {
      try {
        this.inputChar.removeEventListener(
          "characteristicvaluechanged",
          this._boundNotification,
        );
        await this.inputChar.stopNotifications();
      } catch {
        // Ignore if already disconnected
      }
    }
    if (this.device) {
      try {
        this.device.removeEventListener(
          "gattserverdisconnected",
          this._boundDisconnect,
        );
        if (this.device.gatt?.connected) {
          this.device.gatt.disconnect();
        }
      } catch {
        // Ignore
      }
    }
    this._resetAfterDisconnect();
  }

  _handleNotification(event) {
    const dataView = event.target.value;
    if (!dataView) return;

    const now = performance.now();
    parseInputReport(dataView, this.state, now);

    this._hzWindowPackets++;
    const elapsed = now - this._hzWindowStart;
    if (elapsed >= 500) {
      this.state.hz = Math.round((this._hzWindowPackets * 1000) / elapsed);
      this._hzWindowPackets = 0;
      this._hzWindowStart = now;
    }

    this.onState(this.state);
  }

  _handleDisconnect() {
    this.onLog(`Joy-Con 2 (${this.side}) disconnected.`);
    this._resetAfterDisconnect();
    this.onDisconnect();
  }

  _resetAfterDisconnect() {
    const prevLed = this.state.ledMask;
    this.state = createEmptyState(this.side, this.axisMap);
    this.state.ledMask = prevLed;
    this.device = null;
    this.server = null;
    this.writeChar = null;
    this.inputChar = null;
    this.onState(this.state);
  }
}
