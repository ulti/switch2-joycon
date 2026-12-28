import {
  AXIS_PRESETS,
  DEFAULT_AXIS_MAP,
  JoyCon2Connection,
  cloneAxisMap,
  createEmptyState,
  parseInputReport,
} from "./joycon2.js";
import { ACCEL_G_PER_LSB, GYRO_RAD_PER_LSB } from "./imu.js";
import { drawJoyCon3D } from "./prism3d.js";

const SIDES = ["L", "R"];

const BUTTON_LABELS = {
  L: {
    up: "Up",
    down: "Down",
    left: "Left",
    right: "Right",
    l: "L",
    zl: "ZL",
    sl: "SL",
    sr: "SR",
    minus: "−",
    capture: "Capture",
    stick: "L3",
  },
  R: {
    a: "A",
    b: "B",
    x: "X",
    y: "Y",
    r: "R",
    zr: "ZR",
    sl: "SL",
    sr: "SR",
    plus: "+",
    home: "Home",
    c: "C",
    stick: "R3",
  },
};

const STICK_CENTER = {
  L: { x: 84, y: 128 },
  R: { x: 96, y: 230 },
};

const BODY_AXIS_LABELS = ["X (Right)", "Y (Up)", "Z (Front)"];
const RAW_AXIS_LABELS = ["Raw X", "Raw Y", "Raw Z"];

const el = (id) => document.getElementById(id);

function loadSavedAxisMap(side) {
  try {
    const raw = localStorage.getItem(`jc2-axis-map-${side}`);
    if (!raw) return cloneAxisMap(DEFAULT_AXIS_MAP);
    const parsed = JSON.parse(raw);
    if (
      Array.isArray(parsed?.src) &&
      parsed.src.length === 3 &&
      Array.isArray(parsed?.invert) &&
      parsed.invert.length === 3
    ) {
      return cloneAxisMap(parsed);
    }
  } catch {
    // Ignore storage errors
  }
  return cloneAxisMap(DEFAULT_AXIS_MAP);
}

function saveAxisMap(side, map) {
  try {
    localStorage.setItem(`jc2-axis-map-${side}`, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

const axisMaps = {
  L: loadSavedAxisMap("L"),
  R: loadSavedAxisMap("R"),
};

// Log helpers
const logOutput = el("logOutput");
function appendLog(msg) {
  const ts = new Date().toLocaleTimeString();
  logOutput.textContent += `[${ts}] ${msg}\n`;
  logOutput.scrollTop = logOutput.scrollHeight;
}

el("clearLogBtn").addEventListener("click", () => {
  logOutput.textContent = "";
});

// Error banner
const errorBanner = el("errorBanner");
const errorText = el("errorText");
function showError(err) {
  const message = err instanceof Error ? err.message : String(err);
  errorText.textContent = message;
  errorBanner.classList.remove("hidden");
  appendLog(`ERROR: ${message}`);
}
function clearError() {
  errorBanner.classList.add("hidden");
}
el("dismissErrorBtn").addEventListener("click", clearError);

// Browser support check
if (!navigator.bluetooth) {
  el("unsupportedBanner").classList.remove("hidden");
}

// Mouse canvas trails
const mouseTrails = {
  L: [],
  R: [],
};

// Build raw 63-byte hex grids
function byteRegionClass(i) {
  if (i >= 4 && i <= 6) return "reg-btn";
  if (i >= 10 && i <= 15) return "reg-stk";
  if (i >= 16 && i <= 23) return "reg-mse";
  if (i >= 0x30 && i <= 0x3b) return "reg-imu";
  return "";
}

const hexCells = { L: [], R: [] };
for (const side of SIDES) {
  const grid = el(`hex-${side}`);
  for (let i = 0; i < 63; i++) {
    const cell = document.createElement("div");
    cell.className = `hex-cell ${byteRegionClass(i)}`;
    cell.title = `Offset 0x${i.toString(16).padStart(2, "0").toUpperCase()} (${i})`;
    cell.innerHTML = `<span class="idx">${i.toString(16).padStart(2, "0")}</span><span class="val">00</span>`;
    grid.appendChild(cell);
    hexCells[side].push(cell);
  }
}

// Track latest state & render via requestAnimationFrame to stay silky at 60fps
const latestState = {
  L: createEmptyState("L", axisMaps.L),
  R: createEmptyState("R", axisMaps.R),
};
const dirty = { L: true, R: true };

// Build per-side IMU axis remap controls
function syncRemapUI(side) {
  const container = el(`remap-${side}`);
  const map = axisMaps[side];
  for (let i = 0; i < 3; i++) {
    const sel = container.querySelector(`select[data-axis="${i}"]`);
    const chk = container.querySelector(`input[data-axis="${i}"]`);
    if (sel) sel.value = String(map.src[i]);
    if (chk) chk.checked = Boolean(map.invert[i]);
  }
}

function applyNewAxisMap(side, nextMap) {
  axisMaps[side] = cloneAxisMap(nextMap);
  saveAxisMap(side, axisMaps[side]);
  syncRemapUI(side);

  if (simRunning) {
    latestState[side].imu.axisMap = cloneAxisMap(axisMaps[side]);
    latestState[side].imu.filter.reset();
    latestState[side].imu.lastTimestampMs = null;
    dirty[side] = true;
  } else {
    connections[side].setAxisMap(axisMaps[side]);
  }
  appendLog(
    `Updated Joy-Con 2 (${side}) IMU axis map: [${axisMaps[side].src
      .map((s, i) => `${axisMaps[side].invert[i] ? "-" : "+"}${RAW_AXIS_LABELS[s].slice(-1)}`)
      .join(", ")}]`,
  );
}

for (const side of SIDES) {
  const container = el(`remap-${side}`);
  for (let i = 0; i < 3; i++) {
    const row = document.createElement("div");
    row.className = "remap-row";
    row.innerHTML = `
      <span>${BODY_AXIS_LABELS[i]}</span>
      <select data-axis="${i}">
        <option value="0">${RAW_AXIS_LABELS[0]}</option>
        <option value="1">${RAW_AXIS_LABELS[1]}</option>
        <option value="2">${RAW_AXIS_LABELS[2]}</option>
      </select>
      <label><input type="checkbox" data-axis="${i}" /> Invert</label>
    `;
    container.appendChild(row);
  }
  syncRemapUI(side);

  container.addEventListener("change", (e) => {
    const axis = Number(e.target.dataset.axis);
    if (Number.isNaN(axis)) return;
    const next = cloneAxisMap(axisMaps[side]);
    if (e.target.tagName === "SELECT") {
      next.src[axis] = Number(e.target.value);
    } else if (e.target.type === "checkbox") {
      next.invert[axis] = e.target.checked;
    }
    applyNewAxisMap(side, next);
  });

  const presetsEl = document.querySelector(`.remap-presets[data-side="${side}"]`);
  presetsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-preset]");
    if (!btn) return;
    const preset = AXIS_PRESETS[btn.dataset.preset];
    if (preset) applyNewAxisMap(side, preset);
  });
}

function setSignedBar(barEl, ratio) {
  const clamped = Math.max(-1, Math.min(1, ratio));
  const pct = Math.abs(clamped) * 50;
  if (clamped >= 0) {
    barEl.style.left = "50%";
    barEl.style.width = `${pct}%`;
  } else {
    barEl.style.left = `${50 - pct}%`;
    barEl.style.width = `${pct}%`;
  }
}

function drawMouseCanvas(side, state) {
  const canvas = el(`mouse-canvas-${side}`);
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  const color = side === "L" ? "#0ab9e6" : "#ff4433";

  ctx.clearRect(0, 0, w, h);

  // Subtle grid
  ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w / 2, 0);
  ctx.lineTo(w / 2, h);
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();

  // Map accumulated position onto canvas (wrapped smoothly inside bounds)
  const scale = 18;
  const px = (((w / 2 + state.mouse.accX / scale) % w) + w) % w;
  const py = (((h / 2 + state.mouse.accY / scale) % h) + h) % h;

  const trail = mouseTrails[side];
  if (state.mouse.onSurface && (state.mouse.dx !== 0 || state.mouse.dy !== 0)) {
    trail.push({ x: px, y: py });
    if (trail.length > 28) trail.shift();
  }

  for (let i = 0; i < trail.length; i++) {
    const pt = trail[i];
    const alpha = ((i + 1) / trail.length) * 0.55;
    ctx.fillStyle =
      side === "L" ? `rgba(10,185,230,${alpha})` : `rgba(255,68,51,${alpha})`;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Current pointer dot
  ctx.fillStyle = state.mouse.onSurface ? color : "#64748b";
  ctx.beginPath();
  ctx.arc(px, py, 4.5, 0, Math.PI * 2);
  ctx.fill();
}

function renderSide(side) {
  const state = latestState[side];

  // Connection header
  const dot = el(`dot-${side}`);
  dot.className = "status-dot";
  if (state.connected) dot.classList.add("connected");
  else if (state.connecting) dot.classList.add("connecting");

  const meta = el(`meta-${side}`);
  if (state.connecting) {
    meta.textContent = "Connecting...";
  } else if (state.connected) {
    meta.textContent = `${state.deviceName} · ${state.packetCount} pkts`;
  } else {
    meta.textContent = "Disconnected";
  }

  el(`connect-${side}`).classList.toggle("hidden", state.connected);
  el(`connect-${side}`).disabled = state.connecting;
  el(`disconnect-${side}`).classList.toggle("hidden", !state.connected);
  el(`chime-${side}`).disabled = !state.connected || simRunning;

  el(`hz-${side}`).textContent = `${state.hz} Hz`;

  const battEl = el(`batt-${side}`);
  if (state.batteryMv !== null) {
    battEl.textContent = `${(state.batteryMv / 1000).toFixed(2)} V`;
    battEl.classList.remove("hidden");
  } else {
    battEl.classList.add("hidden");
  }

  // LED buttons state
  const ledContainer = document.querySelector(`.led-buttons[data-side="${side}"]`);
  for (const btn of ledContainer.querySelectorAll(".led-btn")) {
    const bit = Number(btn.dataset.bit);
    btn.classList.toggle("active", (state.ledMask & bit) !== 0);
  }

  // SVG buttons + pressed pills
  const svg = el(`svg-${side}`);
  const pressedLabels = [];
  for (const [key, isDown] of Object.entries(state.buttons)) {
    const shape = svg.querySelector(`[data-btn="${key}"]`);
    if (shape) shape.classList.toggle("pressed", isDown);
    if (isDown) pressedLabels.push(BUTTON_LABELS[side][key] || key);
  }

  const pillsEl = el(`pills-${side}`);
  if (pressedLabels.length === 0) {
    pillsEl.innerHTML = `<span class="muted">No buttons pressed</span>`;
  } else {
    pillsEl.innerHTML = pressedLabels
      .map((label) => `<span class="btn-pill">${label}</span>`)
      .join("");
  }

  // SVG stick cap position (screen Y is inverted relative to Joy-Con Y-up)
  const cap = el(`stick-cap-${side}`);
  const base = STICK_CENTER[side];
  const capDx = state.stick.x * 11;
  const capDy = -state.stick.y * 11;
  cap.setAttribute(
    "transform",
    `translate(${(base.x + capDx).toFixed(1)}, ${(base.y + capDy).toFixed(1)})`,
  );

  // Stick XY pad
  const stickDot = el(`stick-dot-${side}`);
  stickDot.style.left = `${50 + state.stick.x * 42}%`;
  stickDot.style.top = `${50 - state.stick.y * 42}%`;
  el(`stick-nx-${side}`).textContent = state.stick.x.toFixed(2);
  el(`stick-ny-${side}`).textContent = state.stick.y.toFixed(2);
  el(`stick-raw-${side}`).textContent = `${state.stick.rawX}, ${state.stick.rawY}`;

  // Optical Mouse
  const surfEl = el(`surface-${side}`);
  surfEl.textContent = state.mouse.onSurface ? "On Surface" : "Lifted";
  surfEl.classList.toggle("on-surface", state.mouse.onSurface);
  el(`mouse-delta-${side}`).textContent = `${state.mouse.dx}, ${state.mouse.dy}`;
  el(`mouse-acc-${side}`).textContent = `${state.mouse.accX}, ${state.mouse.accY}`;
  el(`mouse-raw-${side}`).textContent = `${state.mouse.rawX}, ${state.mouse.rawY}`;
  const sqHex = state.mouse.squal.toString(16).padStart(4, "0");
  const lodHex = state.mouse.lod.toString(16).padStart(4, "0");
  el(`mouse-cov-${side}`).textContent = `0x${sqHex} / 0x${lodHex}`;
  drawMouseCanvas(side, state);

  // IMU (quaternion 3D canvas — zero gimbal lock, zero CSS 3D overflow glitches)
  el(`imu-status-${side}`).textContent = state.imu.available
    ? `P ${state.imu.pitch.toFixed(0)}° · R ${state.imu.roll.toFixed(0)}° · Y ${state.imu.yaw.toFixed(0)}°`
    : "Waiting...";
  drawJoyCon3D(el(`tilt-${side}`), state.imu.quat, side);
  const q = state.imu.quat;
  el(`quat-${side}`).textContent = `(${q.w.toFixed(2)}, ${q.x.toFixed(2)}, ${q.y.toFixed(2)}, ${q.z.toFixed(2)})`;

  setSignedBar(el(`ax-bar-${side}`), state.imu.accelG.x / 2);
  setSignedBar(el(`ay-bar-${side}`), state.imu.accelG.y / 2);
  setSignedBar(el(`az-bar-${side}`), state.imu.accelG.z / 2);
  el(`ax-val-${side}`).textContent = `${state.imu.accelG.x.toFixed(2)}g`;
  el(`ay-val-${side}`).textContent = `${state.imu.accelG.y.toFixed(2)}g`;
  el(`az-val-${side}`).textContent = `${state.imu.accelG.z.toFixed(2)}g`;

  setSignedBar(el(`gx-bar-${side}`), state.imu.gyroDps.x / 400);
  setSignedBar(el(`gy-bar-${side}`), state.imu.gyroDps.y / 400);
  setSignedBar(el(`gz-bar-${side}`), state.imu.gyroDps.z / 400);
  el(`gx-val-${side}`).textContent = `${Math.round(state.imu.gyroDps.x)}°/s`;
  el(`gy-val-${side}`).textContent = `${Math.round(state.imu.gyroDps.y)}°/s`;
  el(`gz-val-${side}`).textContent = `${Math.round(state.imu.gyroDps.z)}°/s`;

  // Raw hex grid (only update cells when open to keep CPU tiny)
  el(`raw-len-${side}`).textContent = String(state.lastReportLen);
  el(`raw-seq-${side}`).textContent = String(state.counter);
  const details = el(`hex-${side}`).closest("details");
  if (details && details.open) {
    const cells = hexCells[side];
    for (let i = 0; i < cells.length; i++) {
      const val = i < state.rawBytes.length ? state.rawBytes[i] : 0;
      const prev = i < state.prevRawBytes.length ? state.prevRawBytes[i] : 0;
      const cell = cells[i];
      cell.querySelector(".val").textContent = val.toString(16).padStart(2, "0").toUpperCase();
      cell.classList.toggle("changed", val !== prev && state.packetCount > 1);
    }
  }
}

function frameLoop() {
  for (const side of SIDES) {
    if (dirty[side]) {
      dirty[side] = false;
      renderSide(side);
    }
  }
  requestAnimationFrame(frameLoop);
}
requestAnimationFrame(frameLoop);

// Real BLE Connections
const connections = {};
for (const side of SIDES) {
  connections[side] = new JoyCon2Connection(side, {
    axisMap: axisMaps[side],
    onState: (state) => {
      latestState[side] = state;
      dirty[side] = true;
    },
    onLog: appendLog,
    onDisconnect: () => {
      mouseTrails[side] = [];
      dirty[side] = true;
    },
  });

  el(`connect-${side}`).addEventListener("click", async () => {
    clearError();
    if (simRunning) stopSimulation();
    try {
      const relaxedFilter = el("relaxedFilterToggle").checked;
      await connections[side].connect({ relaxedFilter });
    } catch (err) {
      if (err?.name === "NotFoundError") {
        appendLog(`Picker cancelled for Joy-Con 2 (${side}).`);
      } else {
        showError(err);
      }
    }
  });

  el(`disconnect-${side}`).addEventListener("click", async () => {
    if (simRunning) {
      stopSimulation();
      return;
    }
    await connections[side].disconnect();
  });

  el(`recenter-${side}`).addEventListener("click", () => {
    if (simRunning) {
      latestState[side].stick.centerX = latestState[side].stick.rawX;
      latestState[side].stick.centerY = latestState[side].stick.rawY;
      dirty[side] = true;
      return;
    }
    connections[side].recenterStick();
    appendLog(`Recentered Joy-Con 2 (${side}) stick.`);
  });

  el(`reset-mouse-${side}`).addEventListener("click", () => {
    mouseTrails[side] = [];
    if (simRunning) {
      latestState[side].mouse.accX = 0;
      latestState[side].mouse.accY = 0;
      dirty[side] = true;
      return;
    }
    connections[side].resetMouseOrigin();
  });

  el(`reset-yaw-${side}`).addEventListener("click", () => {
    if (simRunning) {
      latestState[side].imu.filter.resetYaw();
      latestState[side].imu.quat = latestState[side].imu.filter.getDisplayQuat();
      dirty[side] = true;
      return;
    }
    connections[side].resetYaw();
    appendLog(`Reset yaw heading for Joy-Con 2 (${side}).`);
  });

  el(`chime-${side}`).addEventListener("click", async () => {
    try {
      await connections[side].playChime(0x04);
      appendLog(`Sent chime command to Joy-Con 2 (${side}).`);
    } catch (err) {
      showError(err);
    }
  });

  const ledGroup = document.querySelector(`.led-buttons[data-side="${side}"]`);
  ledGroup.addEventListener("click", async (e) => {
    const btn = e.target.closest(".led-btn");
    if (!btn) return;
    const bit = Number(btn.dataset.bit);
    const nextMask = latestState[side].ledMask ^ bit;
    latestState[side].ledMask = nextMask;
    dirty[side] = true;
    if (connections[side].state.connected) {
      try {
        await connections[side].setPlayerLeds(nextMask);
        appendLog(`Set Joy-Con 2 (${side}) LEDs to 0x${nextMask.toString(16).padStart(2, "0")}.`);
      } catch (err) {
        showError(err);
      }
    }
  });

  // Re-render raw hex when details panel is expanded
  el(`hex-${side}`).closest("details").addEventListener("toggle", () => {
    dirty[side] = true;
  });
}

// Built-in Packet Simulator (generates authentic 63-byte Joy-Con 2 binary reports!)
let simRunning = false;
let simTimer = null;
let simTick = 0;
const simBtn = el("simulateBtn");

function packStick12Bit(buf, offset, x, y) {
  const cx = Math.max(0, Math.min(4095, Math.round(x)));
  const cy = Math.max(0, Math.min(4095, Math.round(y)));
  buf[offset] = cx & 0xff;
  buf[offset + 1] = ((cx >> 8) & 0x0f) | ((cy & 0x0f) << 4);
  buf[offset + 2] = (cy >> 4) & 0xff;
}

function clampI16(v) {
  return Math.max(-32768, Math.min(32767, Math.round(v)));
}

function startSimulation() {
  simRunning = true;
  simTick = 0;
  simBtn.textContent = "Stop Simulation";
  simBtn.classList.add("active-sim");
  appendLog("Started synthetic 63-byte Joy-Con 2 packet simulation (60 Hz).");

  for (const side of SIDES) {
    latestState[side] = createEmptyState(side, axisMaps[side]);
    latestState[side].connected = true;
    latestState[side].deviceName = `Simulated Joy-Con 2 (${side})`;
    latestState[side].hz = 60;
    mouseTrails[side] = [];
  }

  // Track simulated true quaternions so accel & gyro are physically consistent
  const simQuats = {
    L: { w: 1, x: 0, y: 0, z: 0 },
    R: { w: 1, x: 0, y: 0, z: 0 },
  };
  let lastSimMs = performance.now();

  simTimer = setInterval(() => {
    simTick++;
    const nowMs = performance.now();
    const dt = Math.min(0.05, Math.max(0.005, (nowMs - lastSimMs) / 1000));
    lastSimMs = nowMs;
    const t = simTick / 60;

    for (const side of SIDES) {
      const buf = new ArrayBuffer(63);
      const u8 = new Uint8Array(buf);
      const dv = new DataView(buf);
      u8[0] = simTick & 0xff;

      // Cycle buttons
      const phase = Math.floor(t * 2) % 8;
      if (side === "L") {
        u8[6] = 1 << phase;
        if (phase === 7) u8[5] = 0x20; // Capture
      } else {
        u8[4] = 1 << phase;
        if (phase === 6) u8[5] = 0x40; // C button
        if (phase === 7) u8[5] = 0x10; // Home
      }

      // Orbit sticks
      const ang = side === "L" ? t * 2.1 : -t * 1.7;
      const sx = 2048 + Math.cos(ang) * 1150;
      const sy = 2048 + Math.sin(ang) * 1150;
      packStick12Bit(u8, side === "L" ? 10 : 13, sx, sy);

      // Optical mouse Lissajous motion (with realistic squal + lod)
      const mx = Math.round(32768 + Math.sin(t * 1.3) * 1200) & 0xffff;
      const my = Math.round(32768 + Math.cos(t * 1.9) * 900) & 0xffff;
      dv.setUint16(0x10, mx, true);
      dv.setUint16(0x12, my, true);
      dv.setUint16(0x14, 0x0058, true); // surface quality
      dv.setUint16(0x16, 0x0080, true); // flat on surface (< 0x0C00 lift threshold)

      // Battery ~3.92V / 4.05V
      dv.setUint16(0x1c, side === "L" ? 3920 : 4050, true);

      // Smooth 3D angular velocity (exercises full pitch, yaw, roll past 90/180 deg)
      const wx = Math.sin(t * 0.9 + (side === "R" ? 1.2 : 0)) * 1.1;
      const wy = (side === "L" ? 0.7 : -0.85) + Math.cos(t * 0.6) * 0.4;
      const wz = Math.cos(t * 1.1) * 0.8;

      const q = simQuats[side];
      const halfDt = 0.5 * dt;
      const nw = q.w + (-q.x * wx - q.y * wy - q.z * wz) * halfDt;
      const nx = q.x + (q.w * wx + q.y * wz - q.z * wy) * halfDt;
      const ny = q.y + (q.w * wy - q.x * wz + q.z * wx) * halfDt;
      const nz = q.z + (q.w * wz + q.x * wy - q.y * wx) * halfDt;
      const n = Math.hypot(nw, nx, ny, nz) || 1;
      q.w = nw / n;
      q.x = nx / n;
      q.y = ny / n;
      q.z = nz / n;

      // Body-frame proper acceleration of gravity (world Up (0,1,0) rotated into body frame)
      const axG = 2 * (q.x * q.y + q.w * q.z);
      const ayG = 1 - 2 * (q.x * q.x + q.z * q.z);
      const azG = 2 * (q.y * q.z - q.w * q.x);

      u8[0x29] = 0x01;
      dv.setInt16(0x30, clampI16(axG / ACCEL_G_PER_LSB), true);
      dv.setInt16(0x32, clampI16(ayG / ACCEL_G_PER_LSB), true);
      dv.setInt16(0x34, clampI16(azG / ACCEL_G_PER_LSB), true);
      dv.setInt16(0x36, clampI16(wx / GYRO_RAD_PER_LSB), true);
      dv.setInt16(0x38, clampI16(wy / GYRO_RAD_PER_LSB), true);
      dv.setInt16(0x3a, clampI16(wz / GYRO_RAD_PER_LSB), true);

      parseInputReport(dv, latestState[side], nowMs);
      dirty[side] = true;
    }
  }, 16);
}

function stopSimulation() {
  simRunning = false;
  if (simTimer) {
    clearInterval(simTimer);
    simTimer = null;
  }
  simBtn.textContent = "Simulate Input";
  simBtn.classList.remove("active-sim");
  for (const side of SIDES) {
    latestState[side] = createEmptyState(side, axisMaps[side]);
    mouseTrails[side] = [];
    dirty[side] = true;
  }
  appendLog("Stopped simulation.");
}

simBtn.addEventListener("click", () => {
  if (simRunning) stopSimulation();
  else startSimulation();
});

appendLog("Ready. Put a Joy-Con 2 in sync mode and click Connect L or Connect R.");
