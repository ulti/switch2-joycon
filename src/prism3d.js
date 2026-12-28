/**
 * Lightweight, gimbal-lock-free 3D Joy-Con 2 canvas renderer.
 *
 * Replaces CSS `preserve-3d` to avoid Chromium's edge-on quad / `border-radius` /
 * `overflow: hidden` escape glitches when pointing the controller directly at the camera.
 *
 * Right-handed world & body coordinates:
 *   +X = Right, +Y = Up (toward triggers), +Z = Front (out of face buttons toward viewer)
 */

import { quatNormalize } from "./imu.js";

const HX = 0.44; // half-width
const HY = 1.06; // half-height
const HZ = 0.21; // half-depth

const CAM_Z = 4.6; // > bounding radius (~1.17), so perspective z is always safely positive

const LIGHT = (() => {
  const x = 0.35;
  const y = 0.55;
  const z = 0.76;
  const n = Math.hypot(x, y, z);
  return [x / n, y / n, z / n];
})();

// 8 corners of the Joy-Con prism in body space
const VERTS = [
  [-HX, -HY,  HZ], // 0: front-bottom-left
  [ HX, -HY,  HZ], // 1: front-bottom-right
  [ HX,  HY,  HZ], // 2: front-top-right
  [-HX,  HY,  HZ], // 3: front-top-left
  [-HX, -HY, -HZ], // 4: back-bottom-left
  [ HX, -HY, -HZ], // 5: back-bottom-right
  [ HX,  HY, -HZ], // 6: back-top-right
  [-HX,  HY, -HZ], // 7: back-top-left
];

// Faces with vertices in CCW order when viewed from outside
const FACES = [
  { id: "front",  idx: [0, 1, 2, 3], normal: [ 0,  0,  1] },
  { id: "back",   idx: [5, 4, 7, 6], normal: [ 0,  0, -1] },
  { id: "right",  idx: [1, 5, 6, 2], normal: [ 1,  0,  0] },
  { id: "left",   idx: [4, 0, 3, 7], normal: [-1,  0,  0] },
  { id: "top",    idx: [3, 2, 6, 7], normal: [ 0,  1,  0] },
  { id: "bottom", idx: [4, 5, 1, 0], normal: [ 0, -1,  0] },
];

export function quatToRotMatrix(q) {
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

  return [
    1 - 2 * (yy + zz), 2 * (xy - wz),     2 * (xz + wy),
    2 * (xy + wz),     1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy),     2 * (yz + wx),     1 - 2 * (xx + yy),
  ];
}

function mulMat3Vec(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function projectPoint(p, cx, cy, focal) {
  const dz = CAM_Z - p[2];
  const s = focal / Math.max(0.5, dz);
  return [cx + p[0] * s, cy - p[1] * s, s];
}

function shadeHex(rgb, factor) {
  const r = Math.min(255, Math.max(0, Math.round(rgb[0] * factor)));
  const g = Math.min(255, Math.max(0, Math.round(rgb[1] * factor)));
  const b = Math.min(255, Math.max(0, Math.round(rgb[2] * factor)));
  return `rgb(${r},${g},${b})`;
}

function faceBaseRgb(faceId, side) {
  const accent = side === "L" ? [10, 185, 230] : [255, 68, 51];
  const isRail =
    (side === "L" && faceId === "right") ||
    (side === "R" && faceId === "left");

  if (isRail) return accent;
  if (faceId === "top") return [226, 232, 240];
  if (faceId === "front") return side === "L" ? [40, 88, 118] : [118, 46, 46];
  if (faceId === "back") return [34, 42, 58];
  if (faceId === "bottom") return [28, 36, 52];
  return [48, 58, 78];
}

function drawPolygon(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  ctx.closePath();
}

function drawCircleOnFront(ctx, m, bx, by, r, cx, cy, focal, fill, stroke) {
  const segs = 14;
  ctx.beginPath();
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const p = mulMat3Vec(m, [bx + Math.cos(a) * r, by + Math.sin(a) * r, HZ + 0.006]);
    const [sx, sy] = projectPoint(p, cx, cy, focal);
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  }
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
}

export function drawJoyCon3D(canvas, q, side) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const focal = Math.min(w, h) * 1.48;

  ctx.clearRect(0, 0, w, h);

  const m = quatToRotMatrix(q);
  const worldVerts = VERTS.map((v) => mulMat3Vec(m, v));
  const projVerts = worldVerts.map((v) => projectPoint(v, cx, cy, focal));

  // Cull backfaces using exact perspective view vector (from face center to camera at (0,0,CAM_Z))
  const visible = [];
  for (const face of FACES) {
    const n = mulMat3Vec(m, face.normal);
    const v0 = worldVerts[face.idx[0]];
    const v1 = worldVerts[face.idx[1]];
    const v2 = worldVerts[face.idx[2]];
    const v3 = worldVerts[face.idx[3]];
    const fcx = (v0[0] + v1[0] + v2[0] + v3[0]) * 0.25;
    const fcy = (v0[1] + v1[1] + v2[1] + v3[1]) * 0.25;
    const fcz = (v0[2] + v1[2] + v2[2] + v3[2]) * 0.25;

    // View vector from face center to camera
    const vx = -fcx;
    const vy = -fcy;
    const vz = CAM_Z - fcz;
    const facing = n[0] * vx + n[1] * vy + n[2] * vz;

    if (facing <= 0) continue;

    const diffuse = Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
    const shade = 0.42 + 0.68 * diffuse;
    visible.push({ face, depth: fcz, shade, pts: face.idx.map((i) => projVerts[i]) });
  }

  // Painter's sort back-to-front
  visible.sort((a, b) => a.depth - b.depth);

  const accentHex = side === "L" ? "#0ab9e6" : "#ff4433";

  for (const item of visible) {
    drawPolygon(ctx, item.pts);
    ctx.fillStyle = shadeHex(faceBaseRgb(item.face.id, side), item.shade);
    ctx.fill();
    ctx.strokeStyle =
      item.face.id === "top"
        ? "rgba(255,255,255,0.85)"
        : "rgba(226,232,240,0.32)";
    ctx.lineWidth = 1.2;
    ctx.lineJoin = "round";
    ctx.stroke();

    // Draw front-face stick & button cluster so upright/upside-down & front/back are unmistakable
    if (item.face.id === "front") {
      const stickY = side === "L" ? 0.36 : -0.22;
      const padY = side === "L" ? -0.30 : 0.40;

      // Analog stick ring
      drawCircleOnFront(
        ctx,
        m,
        0,
        stickY,
        0.22,
        cx,
        cy,
        focal,
        "rgba(12, 16, 26, 0.72)",
        accentHex,
      );

      // 4-button diamond (D-pad on L, ABXY on R)
      const d = 0.17;
      for (const [ox, oy] of [[0, d], [0, -d], [-d, 0], [d, 0]]) {
        drawCircleOnFront(
          ctx,
          m,
          ox,
          padY + oy,
          0.068,
          cx,
          cy,
          focal,
          "rgba(226, 232, 240, 0.85)",
          null,
        );
      }
    } else if (item.face.id === "back") {
      // Subtle matte back ridge stripe
      const pA = projectPoint(mulMat3Vec(m, [-0.18, 0.45, -HZ - 0.005]), cx, cy, focal);
      const pB = projectPoint(mulMat3Vec(m, [ 0.18, 0.45, -HZ - 0.005]), cx, cy, focal);
      const pC = projectPoint(mulMat3Vec(m, [ 0.18, -0.45, -HZ - 0.005]), cx, cy, focal);
      const pD = projectPoint(mulMat3Vec(m, [-0.18, -0.45, -HZ - 0.005]), cx, cy, focal);
      drawPolygon(ctx, [pA, pB, pC, pD]);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  // Mini body-axis orientation triad in bottom-left corner (R=X, G=Y, B=Z)
  const gx = 20;
  const gy = h - 20;
  const glen = 13;
  const axes = [
    { v: [1, 0, 0], color: "#f87171" }, // X
    { v: [0, 1, 0], color: "#4ade80" }, // Y
    { v: [0, 0, 1], color: "#60a5fa" }, // Z
  ].map((a) => {
    const r = mulMat3Vec(m, a.v);
    return { ...a, rx: r[0], ry: r[1], rz: r[2] };
  });
  axes.sort((a, b) => a.rz - b.rz);

  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  for (const a of axes) {
    ctx.strokeStyle = a.color;
    ctx.beginPath();
    ctx.moveTo(gx, gy);
    ctx.lineTo(gx + a.rx * glen, gy - a.ry * glen);
    ctx.stroke();
  }
}
