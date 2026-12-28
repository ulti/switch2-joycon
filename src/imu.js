/**
 * Gimbal-lock-free 6-axis IMU orientation tracking (Mahony quaternion AHRS)
 * and right-handed quaternion -> CSS matrix3d conversion.
 *
 * Coordinate frame (Right-Handed):
 *   World: +X Right, +Y Up (opposite gravity), +Z Out of screen toward viewer
 *   Body (Upright Joy-Con 2 facing viewer):
 *     +X Right across face
 *     +Y Up toward triggers (L/ZL or R/ZR)
 *     +Z Out of face buttons toward viewer
 *
 * Switch 2 raw IMU axes verified against SDL3 (SDL_hidapi_switch2.c):
 *   Accel full-scale: +/-8g (8 / 32767 g per LSB)
 *   Gyro  full-scale: ~34.8 rad/s (34.8 / 32767 rad/s per LSB, ~1994 deg/s)
 *   Raw +X = Right, Raw +Y = Up toward triggers, Raw +Z = Out of face buttons
 */

export const ACCEL_G_PER_LSB = 8.0 / 32767;
export const GYRO_RAD_PER_LSB = 34.8 / 32767;
export const RAD_TO_DEG = 180 / Math.PI;

export const DEFAULT_AXIS_MAP = {
  src: [0, 1, 2], // [X, Y, Z] from raw [0=X, 1=Y, 2=Z]
  invert: [false, false, false],
};

export const AXIS_PRESETS = {
  upright: {
    label: "Upright (Face → You)",
    src: [0, 1, 2],
    invert: [false, false, false],
  },
  flat: {
    label: "Flat (Buttons → Up)",
    src: [0, 2, 1],
    invert: [false, false, true],
  },
  sidewaysL: {
    label: "Sideways (L horizontal)",
    src: [1, 0, 2],
    invert: [true, false, false],
  },
  sidewaysR: {
    label: "Sideways (R horizontal)",
    src: [1, 0, 2],
    invert: [false, true, false],
  },
};

export function applyAxisMap(vec3, map = DEFAULT_AXIS_MAP) {
  const arr = [vec3.x, vec3.y, vec3.z];
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const s = map.src[i] ?? i;
    const v = arr[s] ?? 0;
    out[i] = map.invert[i] ? -v : v;
  }
  return { x: out[0], y: out[1], z: out[2] };
}

export function quatNormalize(q) {
  const n = Math.hypot(q.w, q.x, q.y, q.z);
  if (n < 1e-12) return { w: 1, x: 0, y: 0, z: 0 };
  return { w: q.w / n, x: q.x / n, y: q.y / n, z: q.z / n };
}

export function quatMultiply(a, b) {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

/**
 * Shortest-arc unit quaternion rotating body vector `from` to world vector `to`.
 * Both inputs should be unit-length. Handles the 180-deg antiparallel case cleanly.
 */
export function quatFromTo(from, to) {
  const dot = from.x * to.x + from.y * to.y + from.z * to.z;
  if (dot > 0.999999) {
    return { w: 1, x: 0, y: 0, z: 0 };
  }
  if (dot < -0.999999) {
    // 180 deg rotation around an axis orthogonal to `from`
    let ax = Math.abs(from.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
    // cross(from, ax)
    const cx = from.y * ax.z - from.z * ax.y;
    const cy = from.z * ax.x - from.x * ax.z;
    const cz = from.x * ax.y - from.y * ax.x;
    return quatNormalize({ w: 0, x: cx, y: cy, z: cz });
  }
  // cross(from, to)
  const cx = from.y * to.z - from.z * to.y;
  const cy = from.z * to.x - from.x * to.z;
  const cz = from.x * to.y - from.y * to.x;
  return quatNormalize({ w: 1 + dot, x: cx, y: cy, z: cz });
}

/**
 * Convert a right-handed unit quaternion (World: +X Right, +Y Up, +Z Out)
 * into a column-major CSS `matrix3d(...)` string (CSS: +X Right, +Y Down, +Z Out).
 *
 * Uses exact similarity transform R_css = S * R(q) * S where S = diag(1, -1, 1).
 * Never passes through Euler angles, so it is completely free of gimbal lock
 * and +/-180 deg wrap discontinuities.
 */
export function quatToCssMatrix3d(q) {
  const { w, x, y, z } = quatNormalize(q);
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;

  // Right-handed 3x3 rotation matrix R
  const r00 = 1 - 2 * (yy + zz);
  const r01 = 2 * (xy - wz);
  const r02 = 2 * (xz + wy);

  const r10 = 2 * (xy + wz);
  const r11 = 1 - 2 * (xx + zz);
  const r12 = 2 * (yz - wx);

  const r20 = 2 * (xz - wy);
  const r21 = 2 * (yz + wx);
  const r22 = 1 - 2 * (xx + yy);

  // R_css = S * R * S (flips signs of row 1 and col 1, leaving r11 unchanged)
  const c00 = r00;
  const c01 = -r01;
  const c02 = r02;

  const c10 = -r10;
  const c11 = r11;
  const c12 = -r12;

  const c20 = r20;
  const c21 = -r21;
  const c22 = r22;

  // CSS matrix3d takes column-major order
  const m = [
    c00, c10, c20, 0,
    c01, c11, c21, 0,
    c02, c12, c22, 0,
    0,   0,   0,   1,
  ];
  return `matrix3d(${m.map((v) => v.toFixed(6)).join(",")})`;
}

/**
 * Extract display-only intrinsic YXZ Euler angles (Yaw, Pitch, Roll) in degrees.
 * Used purely for numeric UI readouts — never for 3D transforms.
 */
export function quatToEulerDeg(q) {
  const { w, x, y, z } = quatNormalize(q);
  const sinPitch = Math.max(-1, Math.min(1, 2 * (w * x - y * z)));
  const pitch = Math.asin(sinPitch) * RAD_TO_DEG;
  const yaw = Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y)) * RAD_TO_DEG;
  const roll = Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z)) * RAD_TO_DEG;
  return { pitch, yaw, roll };
}

/**
 * 6-axis Mahony AHRS complementary filter.
 * Tracks body-to-world unit quaternion with world Up = (0, +1, 0).
 */
export class MahonyFilter {
  constructor({ kp = 2.4, ki = 0.06 } = {}) {
    this.kp = kp;
    this.ki = ki;
    this.reset();
  }

  reset() {
    this.q = { w: 1, x: 0, y: 0, z: 0 };
    this.yawOffsetQ = { w: 1, x: 0, y: 0, z: 0 };
    this.intErr = { x: 0, y: 0, z: 0 };
    this.gyroBias = { x: 0, y: 0, z: 0 };
    this.initialized = false;
    this._biasSamples = 0;
    this._biasAccum = { x: 0, y: 0, z: 0 };
  }

  /**
   * Align current heading so the controller's front faces straight out (+Z)
   * while keeping real-world gravity (+Y) untouched.
   * Uses a singularity-free world-Y projection (falls back to top/side if vertical).
   */
  resetYaw() {
    const q = this.q;
    // Rotate body front (0, 0, 1) into world frame: column 2 of R(q)
    let fx = 2 * (q.x * q.z + q.w * q.y);
    let fz = 1 - 2 * (q.x * q.x + q.y * q.y);

    // If front is nearly vertical (looking straight up/down), use body bottom (-Y) instead
    if (Math.hypot(fx, fz) < 0.25) {
      fx = -2 * (q.x * q.y - q.w * q.z);
      fz = -2 * (q.y * q.z + q.w * q.x);
    }

    const heading = Math.atan2(fx, fz); // angle around +Y from +Z toward +X
    const half = -heading / 2;
    this.yawOffsetQ = { w: Math.cos(half), x: 0, y: Math.sin(half), z: 0 };
  }

  /**
   * Update orientation from body-frame accel (in g) and gyro (in rad/s).
   * Returns the display quaternion (with yaw offset applied).
   */
  update(accelG, gyroRad, dt) {
    const safeDt = Math.max(0.001, Math.min(0.1, dt));
    const ax = accelG.x;
    const ay = accelG.y;
    const az = accelG.z;
    const aNorm = Math.hypot(ax, ay, az);

    // Initialize orientation immediately from gravity on the first valid sample
    if (!this.initialized && aNorm > 0.25) {
      const aUnit = { x: ax / aNorm, y: ay / aNorm, z: az / aNorm };
      this.q = quatFromTo(aUnit, { x: 0, y: 1, z: 0 });
      this.initialized = true;
      this.resetYaw();
      return this.getDisplayQuat();
    }

    // Opportunistic stationary gyro zero-rate bias estimation (first ~40 still packets)
    const gMag = Math.hypot(gyroRad.x, gyroRad.y, gyroRad.z);
    if (this._biasSamples < 40 && gMag < 0.12 && Math.abs(aNorm - 1.0) < 0.15) {
      this._biasAccum.x += gyroRad.x;
      this._biasAccum.y += gyroRad.y;
      this._biasAccum.z += gyroRad.z;
      this._biasSamples++;
      this.gyroBias.x = this._biasAccum.x / this._biasSamples;
      this.gyroBias.y = this._biasAccum.y / this._biasSamples;
      this.gyroBias.z = this._biasAccum.z / this._biasSamples;
    }

    let gx = gyroRad.x - this.gyroBias.x;
    let gy = gyroRad.y - this.gyroBias.y;
    let gz = gyroRad.z - this.gyroBias.z;

    // Tiny deadband to eliminate residual micro-drift on yaw when completely still
    if (Math.abs(gx) < 0.004) gx = 0;
    if (Math.abs(gy) < 0.004) gy = 0;
    if (Math.abs(gz) < 0.004) gz = 0;

    // Gravity feedback correction (gated when linear accel is high)
    if (aNorm > 0.55 && aNorm < 1.55) {
      const invNorm = 1 / aNorm;
      const ux = ax * invNorm;
      const uy = ay * invNorm;
      const uz = az * invNorm;

      // Estimated world Up (0, 1, 0) in body frame = row 1 of R(q)
      const { w, x, y, z } = this.q;
      const vx = 2 * (x * y + w * z);
      const vy = 1 - 2 * (x * x + z * z);
      const vz = 2 * (y * z - w * x);

      // Error = cross(measured_up_body, estimated_up_body)
      const ex = uy * vz - uz * vy;
      const ey = uz * vx - ux * vz;
      const ez = ux * vy - uy * vx;

      // Smoothly attenuate accel weight during moderate shakes
      const accelConfidence = Math.max(0, 1 - Math.abs(aNorm - 1.0) / 0.55);
      const kpEff = this.kp * accelConfidence;
      const kiEff = this.ki * accelConfidence;

      if (kiEff > 0) {
        this.intErr.x += kiEff * ex * safeDt;
        this.intErr.y += kiEff * ey * safeDt;
        this.intErr.z += kiEff * ez * safeDt;
      }

      gx += kpEff * ex + this.intErr.x;
      gy += kpEff * ey + this.intErr.y;
      gz += kpEff * ez + this.intErr.z;
    }

    // Exact exponential map quaternion step (keeps unit norm & handles fast spins cleanly)
    const omegaMag = Math.hypot(gx, gy, gz);
    if (omegaMag > 1e-9) {
      const halfAngle = 0.5 * omegaMag * safeDt;
      const s = Math.sin(halfAngle) / omegaMag;
      const dq = {
        w: Math.cos(halfAngle),
        x: gx * s,
        y: gy * s,
        z: gz * s,
      };
      this.q = quatNormalize(quatMultiply(this.q, dq));
    }

    return this.getDisplayQuat();
  }

  getDisplayQuat() {
    return quatNormalize(quatMultiply(this.yawOffsetQ, this.q));
  }
}
