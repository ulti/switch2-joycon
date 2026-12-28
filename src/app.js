import {
  JoyCon2Connection,
  createEmptyState,
  parseInputReport,
} from "./joycon2.js";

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

const el = (id) => document.getElementById(id);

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
  if (i >= 16 && i <= 20) return "reg-mse";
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
  L: createEmptyState("L"),
  R: createEmptyState("R"),
};
const dirty = { L: true, R: true };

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
  if (state.mouse.dx !== 0 || state.mouse.dy !== 0) {
    trail.push({ x: px, y: py });
    if (trail.length > 28) trail.shift();
  }

  for (let i = 0; i < trail.length; i++) {
    const pt = trail[i];
    const alpha = ((i + 1) / trail.length) * 0.55;
    ctx.fillStyle = side === "L" ? `rgba(10,185,230,${alpha})` : `rgba(255,68,51,${alpha})`;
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
  cap.setAttribute("transform", `translate(${(base.x + capDx).toFixed(1)}, ${(base.y + capDy).toFixed(1)})`);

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
  el(`mouse-cov-${side}`).textContent = `0x${state.mouse.coveredness.toString(16).padStart(2, "0")}`;
  drawMouseCanvas(side, state);

  // IMU
  el(`imu-status-${side}`).textContent = state.imu.available
    ? `Pitch ${state.imu.pitch.toFixed(0)}° · Roll ${state.imu.roll.toFixed(0)}°`
    : "Waiting...";
  el(`tilt-${side}`).style.transform = `rotateX(${state.imu.pitch.toFixed(1)}deg) rotateY(${state.imu.roll.toFixed(1)}deg)`;

  setSignedBar(el(`ax-bar-${side}`), state.imu.accelG.x / 2);
  setSignedBar(el(`ay-bar-${side}`), state.imu.accelG.y / 2);
  setSignedBar(el(`az-bar-${side}`), state.imu.accelG.z / 2);
  el(`ax-val-${side}`).textContent = `${state.imu.accelG.x.toFixed(2)}g`;
  el(`ay-val-${side}`).textContent = `${state.imu.accelG.y.toFixed(2)}g`;
  el(`az-val-${side}`).textContent = `${state.imu.accelG.z.toFixed(2)}g`;

  setSignedBar(el(`gx-bar-${side}`), state.imu.gyroDps.x / 250);
  setSignedBar(el(`gy-bar-${side}`), state.imu.gyroDps.y / 250);
  setSignedBar(el(`gz-bar-${side}`), state.imu.gyroDps.z / 250);
  el(`gx-val-${side}`).textContent = `${Math.round(state.imu.gyroDps.x)}°/s`;
  el(`gy-val-${side}`).textContent = `${Math.round(state.imu.gyroDps.y)}°/s`;
  el(`gz-val-${side}`).textContent = `${Math.round(state.imu.gyroDps.z)}°/s`;

  // Raw hex grid (only update cells when open or length changed to keep CPU tiny)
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

function startSimulation() {
  simRunning = true;
  simTick = 0;
  simBtn.textContent = "Stop Simulation";
  simBtn.classList.add("active-sim");
  appendLog("Started synthetic 63-byte Joy-Con 2 packet simulation (60 Hz).");

  for (const side of SIDES) {
    latestState[side] = createEmptyState(side);
    latestState[side].connected = true;
    latestState[side].deviceName = `Simulated Joy-Con 2 (${side})`;
    latestState[side].hz = 60;
    mouseTrails[side] = [];
  }

  simTimer = setInterval(() => {
    simTick++;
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

      // Optical mouse Lissajous motion
      const mx = Math.round(32768 + Math.sin(t * 1.3) * 1200) & 0xffff;
      const my = Math.round(32768 + Math.cos(t * 1.9) * 900) & 0xffff;
      dv.setUint16(0x10, mx, true);
      dv.setUint16(0x12, my, true);
      u8[0x14] = 0x42; // On surface

      // Battery ~3.92V / 4.05V
      dv.setUint16(0x1c, side === "L" ? 3920 : 4050, true);

      // IMU common report marker + smooth tilt
      u8[0x29] = 0x01;
      const pitchRad = Math.sin(t * 1.4 + (side === "R" ? 1 : 0)) * 0.55;
      const rollRad = Math.cos(t * 1.1) * 0.65;
      dv.setInt16(0x30, Math.round(Math.sin(pitchRad) * 4096), true);
      dv.setInt16(0x32, Math.round(Math.sin(rollRad) * 4096), true);
      dv.setInt16(0x34, Math.round(Math.cos(pitchRad) * Math.cos(rollRad) * 4096), true);
      dv.setInt16(0x36, Math.round(Math.cos(t * 1.4) * 14000), true);
      dv.setInt16(0x38, Math.round(-Math.sin(t * 1.1) * 12000), true);
      dv.setInt16(0x3a, Math.round(Math.sin(t * 0.8) * 8000), true);

      parseInputReport(dv, latestState[side]);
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
    latestState[side] = createEmptyState(side);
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
