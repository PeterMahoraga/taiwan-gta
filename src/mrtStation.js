import * as THREE from 'three';
import { MRT } from './config/mrt.js';
import { TRAIN } from './config/train.js';
// Walkable island MRT stations (src/mrt.js builds one when the camera comes
// near): platforms with platform screen doors, and on each side a way in from
// the street.
//
//   elevated     a stair hall beside the platform: escalator up, stairs,
//                escalator down, from a covered entrance on the street to a
//                landing that opens onto the platform
//   underground  a kiosk on the street over an inclined shaft (escalator,
//                stairs, escalator) that goes down beside the platform hall
//                to a short passage through the hall wall
//   ground       ramps at the platform ends
//
// Everything here is in a station frame: u along the line (+s), v across
// (right of +u), y up. stationLayout() gives the numbers (the exits, their
// ramps and doors, walking paths) without building anything, so footprints
// and street doors are known before the station is drawn. buildStation()
// gives the meshes, the collider boxes and the street holes.

export const LIFT = 1.25;                 // car floor above the line height (rail and deck)
export const HW = TRAIN.width / 2, IN = HW - 0.08;
const ST = MRT.station;
const _c = new THREE.Color();
export const lin = h => { _c.setHex(h); return [_c.r, _c.g, _c.b]; };
export const COL = {
  concrete: lin(0xb9b6ae), slab: lin(0xa4a29b), floor: lin(0x8d8f91), edge: lin(0xe3be2a), roof: lin(0xd7d9db), steel: lin(0x6b7178),
  dark: lin(0x24272b), wall: lin(0xbdb6a8), tile: lin(0x9fa8ae), glass: lin(0x9db4c0), door: lin(0x30353b), black: lin(0x101214),
  tunnel: lin(0x4a4d50), tunnelFloor: lin(0x35373a), lamp: [2.2, 2.1, 1.9], rail: lin(0x15171a), comb: lin(0xa9adb2),
  stair: lin(0x7d8083), nose: lin(0xd8b52c), shaft: lin(0xb8b1a4), ceil: lin(0x9a9c9e),
};

// ---- a geometry builder: quads in world space with vertex colours ----------
export class Geo {
  constructor(){ this.p = new Map(); }
  part(k){ let p = this.p.get(k); if (!p) { p = { pos: [], col: [], uv: [], idx: [] }; this.p.set(k, p); } return p; }
  quad(k, a, b, c, d, col, uv){
    const p = this.part(k), i = p.pos.length / 3;
    p.pos.push(...a, ...b, ...c, ...d);
    for (let j = 0; j < 4; j++) p.col.push(col[0], col[1], col[2]);
    if (uv) p.uv.push(...uv); else p.uv.push(0, 0, 0, 0, 0, 0, 0, 0);
    p.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  // quad turned so its front faces `want` (world vector)
  quadW(k, a, b, c, d, col, want, uv){
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * want[0] + ny * want[1] + nz * want[2] >= 0) this.quad(k, a, b, c, d, col, uv);
    else this.quad(k, d, c, b, a, col, uv && [uv[6], uv[7], uv[4], uv[5], uv[2], uv[3], uv[0], uv[1]]);
  }
  meshes(mats){
    const out = [];
    for (const [k, p] of this.p) {
      if (!p.idx.length || !mats[k]) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p.pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(p.col, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(p.uv, 2));
      g.setIndex(p.idx); g.computeVertexNormals(); g.computeBoundingSphere();
      const m = new THREE.Mesh(g, mats[k]); m.name = 'mrt-' + k; out.push(m);
    }
    return out;
  }
}
// a local frame at a station: u along the line, v across (right of +u), y up
export function frame(px, pz, dx, dz){
  const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  return (u, v, y) => [px + dx * u - dz * v, y, pz + dz * u + dx * v];
}
// box in a local frame, faces outward (inward = true: inside faces, for halls)
export function lbox(G, k, F, u0, u1, v0, v1, y0, y1, col, inward = false, skip = {}){
  if (u0 > u1) [u0, u1] = [u1, u0];
  if (v0 > v1) [v0, v1] = [v1, v0];
  const P = (u, v, y) => F(u, v, y);
  const sh = (c, s) => [c[0] * s, c[1] * s, c[2] * s];
  const q = (a, b, c, d, s) => inward ? G.quad(k, d, c, b, a, sh(col, s)) : G.quad(k, a, b, c, d, sh(col, s));
  if (!skip.top) q(P(u0, v0, y1), P(u0, v1, y1), P(u1, v1, y1), P(u1, v0, y1), 1);
  if (!skip.bottom) q(P(u0, v0, y0), P(u1, v0, y0), P(u1, v1, y0), P(u0, v1, y0), 0.6);
  if (!skip.v0) q(P(u0, v0, y0), P(u0, v0, y1), P(u1, v0, y1), P(u1, v0, y0), 0.85);
  if (!skip.v1) q(P(u1, v1, y0), P(u1, v1, y1), P(u0, v1, y1), P(u0, v1, y0), 0.85);
  if (!skip.u0) q(P(u0, v1, y0), P(u0, v1, y1), P(u0, v0, y1), P(u0, v0, y0), 0.75);
  if (!skip.u1) q(P(u1, v0, y0), P(u1, v0, y1), P(u1, v1, y1), P(u1, v1, y0), 0.75);
}

// door centres along a stopped train (u from the station centre); the same
// for both directions
export function doorUs(L){
  const zs = (L.carLen - 0.4) / TRAIN.body, half = L.cars * L.carLen / 2, out = [];
  for (let k = 0; k < L.cars; k++) { const uc = half - (k + 0.5) * L.carLen; for (const d of TRAIN.doors) out.push(uc + d * zs); }
  return out.sort((a, b) => a - b);
}

// ---- layout ------------------------------------------------------------------
// lanes of a stair hall, measured outward from its inner edge vs
const LANES = { up: [0.15, 1.35], stairs: [1.5, 3.1], down: [3.25, 4.45], walk: 2.3 };
export function stationLayout(S, groundAt){
  if (S.lay) return S.lay;
  const { line: L, p } = S;
  const l = Math.hypot(p.dx, p.dz) || 1, dx = p.dx / l, dz = p.dz / l;
  const F = (u, v, y) => [p.x + dx * u - dz * v, y, p.z + dz * u + dx * v];
  const gAt = (u, v) => { const q = F(u, v, 0); return groundAt(q[0], q[2]); };
  const top = p.y + LIFT - 0.05, len = L.cars * L.carLen + 8, half = len / 2;
  const vi = MRT.gauge / 2 + HW + 0.06, vo = vi + ST.platform, W = ST.stairW;
  const g0 = gAt(0, 0);
  const lay = { kind: p.kind, F, dx, dz, px: p.x, pz: p.z, top, len, half, vi, vo, W, g0, exits: [],
    psd: p.kind === 'underground' ? ST.psd.under : p.kind === 'elevated' ? ST.psd.elev : 0,
    hall: p.kind === 'underground' ? { y0: p.y - 0.5, y1: top + 4.2, u0: -half - 4, u1: half + 4, w: vo + 0.3 } : null };
  for (const s of [-1, 1]) {
    const e = { s };
    if (p.kind === 'elevated') {
      const vs = vo + 0.3, vm = s * (vs + LANES.walk);
      let gS = g0, R = 14, ua = 0, ub = 0;
      for (let it = 0; it < 3; it++) {
        R = Math.max(14, (top - gS) * ST.slope);
        ua = -s * (R / 2 + 1.5); ub = ua + s * R;
        const over = R / 2 + 1.5 - (half - 1); if (over > 0) { ua -= s * over; ub -= s * over; }
        gS = gAt(ua - s * 1.5, s * (vs + W / 2));
      }
      Object.assign(e, { vs, vm, R, ramp: { ua, ya: gS, ub, yb: top }, g: gS,
        land: [ub, ub + 3 * s], pad: [ua - 3 * s, ua], door: [ua - 5 * s, s * (vs + W / 2), gS],
        path: [[ub + 1.5 * s, s * (vo - 0.7), top], [ub + 1.5 * s, vm, top], [ub, vm, top], [ua, vm, gS], [ua - 4 * s, vm, gS]] });
    } else if (p.kind === 'underground') {
      const vs = vo + 4.3, vm = s * (vs + LANES.walk), uL = 2 * s;
      let gK = g0, R = 18, uH = 0;
      for (let it = 0; it < 3; it++) { R = Math.max(18, (gK - top) * ST.slope); uH = uL - s * R; gK = gAt(uH - s * 1.5, s * (vs + W / 2)); }
      const d0 = Math.min(R - 2, 3.6 * R / Math.max(1, gK - top)), uO = uH + s * d0;
      Object.assign(e, { vs, vm, R, ramp: { ua: uL, ya: top, ub: uH, yb: gK }, g: gK, uL, uH, uO,
        land: [uL, uL + 4 * s], pad: [uH - 3 * s, uH], kiosk: [uH - 3 * s, uO + 0.3 * s], door: [uH - 5 * s, s * (vs + W / 2), gK],
        path: [[uL + 2 * s, s * (vo - 0.7), top], [uL + 2 * s, vm, top], [uL, vm, top], [uH, vm, gK], [uH - 4 * s, vm, gK]] });
    } else {
      // the ramp runs from the platform end down (or up) to the street at its foot
      const vm = s * (vi + ST.platform / 2), u1 = s * half;
      let gR = gAt(s * (half + 4), vm), R = 3;
      for (let it = 0; it < 4; it++) { R = Math.max(3, Math.abs(top - gR) * 4); gR = gAt(s * (half + R + 2), vm); }
      R = Math.max(3, Math.abs(top - gR) * 4);
      Object.assign(e, { vs: vi, vm, R, ramp: { ua: s * (half + R), ya: gR, ub: u1, yb: top }, g: gR, end: true,
        door: [s * (half + R + 4), vm, gR],
        path: [[s * (half - 3), vm, top], [u1, vm, top], [s * (half + R), vm, gR], [s * (half + R + 3), vm, gR]] });
    }
    lay.exits.push(e);
  }
  // footprints where the island's buildings and props stay out (rectangles in the frame)
  if (p.kind === 'underground') {
    lay.foot = lay.exits.map(e => ({ u0: Math.min(...e.kiosk, e.door[0]) - 3, u1: Math.max(...e.kiosk, e.door[0]) + 3,
      v0: Math.min(e.s * (e.vs - 3), e.s * (e.vs + W + 3)), v1: Math.max(e.s * (e.vs - 3), e.s * (e.vs + W + 3)) }));
  } else {
    let a = -half - 4, b = half + 4;
    for (const e of lay.exits) { a = Math.min(a, e.door[0] - 2, e.ramp.ua - 4); b = Math.max(b, e.door[0] + 2, e.ramp.ua + 4); }
    const vw = p.kind === 'elevated' ? vo + 0.3 + W + 4 : vo + 4;
    lay.foot = [{ u0: a, u1: b, v0: -vw, v1: vw }];
  }
  // the underground volume (walker mode below the street)
  if (p.kind === 'underground') {
    let a = -half - 4, b = half + 4;
    for (const e of lay.exits) { a = Math.min(a, ...e.kiosk); b = Math.max(b, ...e.kiosk); }
    lay.under = { u0: a - 1, u1: b + 1, w: vo + 4.3 + W + 0.8 };
  }
  S.lay = lay;
  return lay;
}
// station frame <-> world
export function toLocal(lay, x, z){ const ex = x - lay.px, ez = z - lay.pz; return [ex * lay.dx + ez * lay.dz, -ex * lay.dz + ez * lay.dx]; }

// ---- escalator band texture (scrolls) ----------------------------------------
let _escTex = null;
export function escalatorTexture(){
  if (_escTex || typeof document === 'undefined') return _escTex;
  const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = '#4a4d51'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#2a2c2f'; for (let x = 2; x < 64; x += 5) g.fillRect(x, 0, 2, 64);   // grooves along the run
  g.fillStyle = '#d3b02a'; g.fillRect(0, 0, 64, 5);                                   // step edge
  g.fillStyle = '#1d1f22'; g.fillRect(0, 5, 64, 3);
  _escTex = new THREE.CanvasTexture(cv); _escTex.wrapS = _escTex.wrapT = THREE.RepeatWrapping; _escTex.colorSpace = THREE.SRGBColorSpace; _escTex.anisotropy = 4;
  return _escTex;
}

// ---- building ------------------------------------------------------------------
// S.lay must exist. ctx: { uv: name board atlas uv or null, color: line colour }
// Returns { meshes, psd: [{ s, meshes }], boxes, slabs, holes, lanes }
//   boxes: [u0,u1,v0,v1,y0,y1] colliders, slabs: [ua,ya,ub,yb,v0,v1,t0,t1] sloped colliders
//   lanes: escalators [{ s, ua, ub, ya, yb, v0, v1, dir }] (dir: +1 moves from a to b)
export function buildStation(S, ctx){
  const { line: L, p } = S, lay = S.lay, F = lay.F, G = new Geo();
  const { top, half, vi, vo, W } = lay, u0 = -half, u1 = half;
  const under = p.kind === 'underground', elev = p.kind === 'elevated';
  const base = under ? 'lit' : 's', glass = 'glass', esc = under ? 'escLit' : 'esc';
  const boxes = [], slabs = [], holes = [], lanes = [];
  const U = [lay.dx, 0, lay.dz], V = [-lay.dz, 0, lay.dx], UP = [0, 1, 0], DN = [0, -1, 0];
  const neg = a => [-a[0], -a[1], -a[2]];
  const solid = (a, b, c, d, y0, y1) => boxes.push([Math.min(a, b), Math.max(a, b), Math.min(c, d), Math.max(c, d), Math.min(y0, y1), Math.max(y0, y1)]);
  const blk = (k, a, b, c, d, y0, y1, col, sol = true, inward = false, skip) => { lbox(G, k, F, a, b, c, d, y0, y1, col, inward, skip); if (sol) solid(a, b, c, d, y0, y1); };
  // a sloped threshold from the street onto an entrance floor at y (edge at u,
  // outward d): the street beside it may lie a little higher or lower
  const sill = (u, d, y, V0, V1) => slabs.push([u + d * 1.6, y - 0.45, u, y + 0.03, V0, V1, -0.3, 0]);
  const uv = ctx.uv, lineCol = lin(ctx.color);
  const board = (u, v, y, n, w = 3.2, h = 0.8) => {
    if (!uv) return; const [a, b, c, d] = uv, q = [F(u - n * w / 2, v, y), F(u + n * w / 2, v, y), F(u + n * w / 2, v, y + h), F(u - n * w / 2, v, y + h)];
    G.quad('sign', ...q, [1, 1, 1], [a, b, c, b, c, d, a, d]);
  };
  const boardU = (u, v, y, n, w = 3.2, h = 0.8) => {
    if (!uv) return; const [a, b, c, d] = uv, q = [F(u, v + n * w / 2, y), F(u, v - n * w / 2, y), F(u, v - n * w / 2, y + h), F(u, v + n * w / 2, y + h)];
    G.quad('sign', ...q, [1, 1, 1], [a, b, c, b, c, d, a, d]);
  };
  // a sloped prism: from (ua,ya) to (ub,yb) along u, v0..v1 across, t0..t1 above the line
  const slope = (k, ua, ya, ub, yb, v0, v1, t0, t1, col, sol = false, faces = 'all') => {
    if (v0 > v1) [v0, v1] = [v1, v0];
    const P = (u, v, y) => F(u, v, y), A0 = ya + t0, A1 = ya + t1, B0 = yb + t0, B1 = yb + t1;
    const tu = ub > ua ? U : neg(U);
    if (faces === 'all' || faces.includes('t')) G.quadW(k, P(ua, v0, A1), P(ub, v0, B1), P(ub, v1, B1), P(ua, v1, A1), col, UP);
    if (faces === 'all' || faces.includes('b')) G.quadW(k, P(ua, v0, A0), P(ub, v0, B0), P(ub, v1, B0), P(ua, v1, A0), col.map(x => x * 0.6), DN);
    if (faces === 'all' || faces.includes('s')) {
      G.quadW(k, P(ua, v0, A0), P(ub, v0, B0), P(ub, v0, B1), P(ua, v0, A1), col.map(x => x * 0.85), neg(V));
      G.quadW(k, P(ua, v1, A0), P(ub, v1, B0), P(ub, v1, B1), P(ua, v1, A1), col.map(x => x * 0.85), V);
    }
    if (faces === 'all' || faces.includes('e')) {
      G.quadW(k, P(ua, v0, A0), P(ua, v1, A0), P(ua, v1, A1), P(ua, v0, A1), col.map(x => x * 0.75), neg(tu));
      G.quadW(k, P(ub, v0, B0), P(ub, v1, B0), P(ub, v1, B1), P(ub, v0, B1), col.map(x => x * 0.75), tu);
    }
    if (sol) slabs.push([ua, ya, ub, yb, v0, v1, t0, t1]);
  };

  // ---- platforms, screen doors -----------------------------------------------
  const doors = doorUs(L), dwH = TRAIN.psdDoorWidth / 2;
  const psd = [];
  for (const s of [-1, 1]) {
    const e = lay.exits.find(x => x.s === s), ext = under ? 0.3 : 0;
    blk(base, u0, u1, s * vi, s * (vo + ext), top - 1.2, top, COL.floor);
    blk(base, u0, u1, s * vi, s * (vi + 0.45), top, top + 0.01, COL.edge, false, false, { bottom: true });
    if (lay.psd) {
      // screen doors on the platform edge: glass panels, frames, header; the
      // closed leaves are their own mesh (hidden while a train's doors are open)
      const h = lay.psd, a = s * (vi + 0.04), b = s * (vi + 0.16), LG = new Geo();
      let at = u0 + 0.4;
      for (const du of doors) {
        const o0 = du - dwH, o1 = du + dwH;
        if (o0 > at) lbox(G, glass, F, at, o0, a, b, top, top + h, COL.glass, false, { bottom: true });
        lbox(G, base, F, o0 - 0.12, o0, a - s * 0.03, b + s * 0.03, top, top + h + 0.25, COL.steel, false, { bottom: true });
        lbox(G, base, F, o1, o1 + 0.12, a - s * 0.03, b + s * 0.03, top, top + h + 0.25, COL.steel, false, { bottom: true });
        for (const [x0, x1] of [[o0, du], [du, o1]]) lbox(LG, glass, F, x0 + 0.02, x1 - 0.02, a + s * 0.02, b - s * 0.02, top + 0.02, top + h - 0.02, COL.glass, false, { bottom: true, top: true });
        at = o1;
      }
      if (u1 - 0.4 > at) lbox(G, glass, F, at, u1 - 0.4, a, b, top, top + h, COL.glass, false, { bottom: true });
      lbox(G, base, F, u0 + 0.4, u1 - 0.4, a - s * 0.03, b + s * 0.03, top + h, top + h + 0.3, COL.dark);
      solid(u0, u1, s * vi, s * (vi + 0.2), top, top + Math.max(2.4, h + 0.3));
      psd.push({ s, geo: LG });
    }
    // name boards
    if (under) for (let u = u0 + 8; u < u1 - 4; u += 24) board(u, s * (vo + 0.29), top + 1.6, -s, 3.6, 0.9);
    else for (let u = u0 + 12; u < u1 - 6; u += 30) board(u, s * (vi + 0.6), top + 2.4, -s);
    // end railings (the far end of a ground platform has its ramp)
    for (const ue of [u0, u1]) {
      if (e.end && Math.sign(ue) === s) continue;
      const w0 = ue === u0 ? u0 - 0.12 : u1, w1 = w0 + 0.12;
      blk(base, w0, w1, s * vi, s * vo, top, top + 1.1, COL.steel);
    }
    // outer wall (elevated and ground stations), with the landing gap
    if (!under) {
      const w0 = s * (vo - 0.15), w1 = s * vo, gap = e.land ? [Math.min(...e.land), Math.max(...e.land)] : null;
      const runs = gap ? [[u0, gap[0]], [gap[1], u1]] : [[u0, u1]];
      for (const [a, b] of runs) {
        if (b - a < 0.2) continue;
        if (L.light && p.kind === 'ground') { blk(base, a, b, w0, w1, top + 0.95, top + 1.05, COL.steel, false); solid(a, b, w0, w1, top, top + 1.1); }
        else {
          blk(base, a, b, w0, w1, top, top + 1.0, COL.slab, false, false, { bottom: true });
          lbox(G, glass, F, a, b, w0 + s * 0.05, w1 - s * 0.05, top + 1.0, top + ST.roof - 0.2, COL.glass, false, { bottom: true, top: true });
          solid(a, b, w0, w1, top, top + ST.roof - 0.2);
        }
      }
      for (let u = u0; u <= u1 + 0.1; u += 10) if (!gap || u < gap[0] - 0.2 || u > gap[1] + 0.2) lbox(G, base, F, u - 0.15, u + 0.15, w0, w1, top, top + ST.roof, COL.steel, false, { bottom: true });
    }
  }
  if (!under) lbox(G, base, F, u0 - 1, u1 + 1, -vo - 0.8, vo + 0.8, top + ST.roof, top + ST.roof + 0.35, COL.roof);

  // ---- escalators and stairs (elevated, underground) ---------------------------
  const stairHall = e => {
    const s = e.s, { ua, ya, ub, yb } = e.ramp, vs = e.vs, V0 = s * vs, V1 = s * (vs + W);
    const vv = w => s * (vs + w);
    // structure under the lanes and the walkable ramp
    slope(base, ua, ya, ub, yb, V0, V1, -0.6, -0.05, COL.slab, false);
    slabs.push([ua, ya, ub, yb, V0, V1, -0.6, 0]);
    // escalators: a moving band in each outer lane
    const run = Math.hypot(ub - ua, yb - ya);
    for (const [k, w, dir] of [['up', LANES.up, 1], ['down', LANES.down, -1]]) {
      const a = vv(w[0]), b = vv(w[1]), rep = run / 0.4;
      const tv = dir > 0 ? [0, 0, 1, 0, 1, rep, 0, rep] : [0, rep, 1, rep, 1, 0, 0, 0];
      G.quadW(esc, F(ua, a, ya), F(ua, b, ya), F(ub, b, yb), F(ub, a, yb), [1, 1, 1], UP, tv);
      // comb plates at both ends
      for (const [u, y, d] of [[ua, ya, ub > ua ? -1 : 1], [ub, yb, ub > ua ? 1 : -1]]) lbox(G, base, F, u, u + d * 1.2, a, b, y - 0.05, y + 0.01, COL.comb, false, { bottom: true });
      lanes.push({ s, ua, ub, ya, yb, v0: Math.min(a, b), v1: Math.max(a, b), dir, k });
    }
    // stairs in the middle lane
    const sa = vv(LANES.stairs[0]), sb = vv(LANES.stairs[1]), n = Math.max(4, Math.round((yb - ya) / 0.165)), du = (ub - ua) / n, dh = (yb - ya) / n;
    const tow = ub > ua ? neg(U) : U;
    for (let i = 0; i < n; i++) {
      const uA = ua + du * i, uB = uA + du, y0 = ya + dh * i, y1 = y0 + dh;
      G.quadW(base, F(uA, sa, y1), F(uA, sb, y1), F(uB, sb, y1), F(uB, sa, y1), i % 2 ? COL.stair : COL.stair.map(x => x * 0.94), UP);
      G.quadW(base, F(uA, sa, y0), F(uA, sb, y0), F(uA, sb, y1), F(uA, sa, y1), COL.nose, tow);
    }
    // balustrades: glass between the lanes, black handrails on top
    for (const w of [0.075, 1.425, 3.175, 4.525]) {
      const v = vv(w);
      slope(glass, ua, ya, ub, yb, v - 0.02, v + 0.02, 0.05, 0.95, COL.glass, false, 's');
      slope(base, ua, ya, ub, yb, v - 0.06, v + 0.06, 0.95, 1.05, COL.rail, false);
      slope(base, ua, ya, ub, yb, v - 0.075, v + 0.075, -0.05, 0.1, COL.steel, false, 'ts');
    }
    // sides keep the walker on the ramp
    slabs.push([ua, ya, ub, yb, V0 - s * 0.2, V0, 0, 1.2]);
    slabs.push([ua, ya, ub, yb, V1, V1 + s * 0.2, 0, 1.2]);
  };

  if (elev) {
    // track deck between the platforms, concourse slab and columns
    blk('s', u0, u1, -vi, vi, p.y - 1.4, p.y + 0.12, COL.concrete);
    lbox(G, 's', F, u0 + 10, u1 - 10, -vo, vo, top - 6.2, top - 5.6, COL.slab);
    for (let u = u0 + 6; u < u1; u += 18) for (const v of [-vo + 1.2, vo - 1.2]) lbox(G, 's', F, u - 0.6, u + 0.6, v - 0.6, v + 0.6, lay.g0 - 0.5, top - 1.2, COL.concrete, false, { top: true });
    for (const e of lay.exits) {
      const s = e.s, { ua, ya, ub } = e.ramp, vs = e.vs, V0 = s * vs, V1 = s * (vs + W), [l0, l1] = e.land;
      stairHall(e);
      // landing at the platform and its walls
      blk('s', l0, l1, s * (vo - 0.2), V1, top - 0.6, top, COL.floor);
      blk('s', l1, l1 + 0.15 * s, s * (vo - 0.2), V1, top, top + 1.1, COL.steel);
      blk('s', l0, l1, V1 - s * 0.15, V1, top, top + 1.0, COL.slab, true, false, { bottom: true });
      lbox(G, glass, F, l0, l1, V1 - s * 0.12, V1 - s * 0.03, top + 1.0, top + 3.2, COL.glass, false, { bottom: true, top: true });
      // street pad and entrance
      const [p0, p1] = e.pad;
      blk('s', p0, p1, V0, V1, ya - 0.5, ya + 0.03, COL.floor);
      sill(p0, -s, ya, V0, V1);
      // outer glass wall along the ramp, roof over ramp and landing
      for (let k = 0; k < 1; k++) slope(glass, ua, ya, ub, top, V1 - s * 0.1, V1 - s * 0.04, 1.05, 3.0, COL.glass, false, 's');
      slope('s', ua - 3 * s, ya + 3.2, ub, top + 3.3, V0 - s * 0.3, V1 + s * 0.4, 0, 0.3, COL.roof, true);
      blk('s', ub, l1 + 0.3 * s, V0 - s * 0.3, V1 + s * 0.4, top + 3.3, top + 3.6, COL.roof, true);
      slope('s', ua - 3 * s, ya + 3.2, ub, top + 3.3, V0 - s * 0.3, V1 + s * 0.4, -0.25, 0, lineCol, false, 's');
      // columns under the ramp
      const rl = Math.abs(ub - ua);
      for (let d = 4; d < rl - 2; d += 7) {
        const u = ua + Math.sign(ub - ua) * d, y = ya + (top - ya) * d / rl;
        for (const v of [V0 + s * 0.5, V1 - s * 0.5]) lbox(G, 's', F, u - 0.3, u + 0.3, v - 0.3, v + 0.3, ya - 0.3, y - 0.6, COL.concrete, false, { top: true });
      }
      boardU(p0 - s * 0.02, s * (vs + W / 2), ya + 2.5, -s, 3.4, 0.8);
    }
  } else if (under) {
    const H = lay.hall, hy0 = H.y0, hy1 = H.y1;
    // hall: floor, ceiling, track bed; the side walls are boxes with the passage gaps
    lbox(G, 'lit', F, H.u0, H.u1, -H.w, H.w, hy0, hy1, COL.wall, true, { u0: true, u1: true, v0: true, v1: true });
    lbox(G, 'lit', F, H.u0, H.u1, -vi + 0.02, vi - 0.02, hy0, hy0 + 0.02, COL.tunnelFloor, false, { bottom: true });
    solid(H.u0, H.u1, -H.w, H.w, hy0 - 0.5, hy0);
    solid(H.u0, H.u1, -H.w - 0.3, H.w + 0.3, hy1, hy1 + 0.5);
    for (let u = u0; u < u1; u += 6) for (const v of [-vi - 1.6, vi + 1.6]) lbox(G, 'lit', F, u, u + 2.4, v - 0.08, v + 0.08, hy1 - 0.06, hy1 - 0.02, COL.lamp);
    for (const s of [-1, 1]) for (const v of [-1.95, 1.95]) for (const r of [-0.72, 0.72]) lbox(G, 'lit', F, H.u0, H.u1, v + r - 0.05, v + r + 0.05, hy0, hy0 + 0.18, COL.steel, false, { bottom: true });
    for (const e of lay.exits) {
      const s = e.s, [g0, g1] = [Math.min(...e.land), Math.max(...e.land)], wa = s * H.w, wb = s * (H.w + 0.3);
      for (const [a, b] of [[H.u0, g0], [g1, H.u1]]) blk('lit', a, b, wa, wb, hy0, hy1, COL.tile);
      blk('lit', g0, g1, wa, wb, top + 3.0, hy1, COL.tile);
    }
    // tunnel mouths: the hall ends in walls round a dark tunnel that runs on a little
    for (const [ue, d] of [[H.u0, -1], [H.u1, 1]]) {
      const t1 = p.y + 4.8, a = ue, b = ue + d * 40;
      for (const s of [-1, 1]) blk('lit', a, a + d * 0.3, s * 4.6, s * (H.w + 0.3), hy0, hy1, COL.tile);
      blk('lit', a, a + d * 0.3, -4.6, 4.6, t1, hy1, COL.tile);
      lbox(G, 'lit', F, a, b, -4.6, 4.6, hy0, t1, COL.tunnel, true, { u0: true, u1: true });
      lbox(G, 'lit', F, b, b + d * 0.1, -4.6, 4.6, hy0, t1, COL.black);
      for (let u = a + d * 4; Math.abs(u - a) < 38; u += d * 8) for (const v of [-4.5, 4.5]) lbox(G, 'lit', F, u - 0.5, u + 0.5, v - 0.06, v + 0.06, p.y + 2.6, p.y + 2.75, COL.lamp);
      for (const v of [-1.95, 1.95]) for (const r of [-0.72, 0.72]) lbox(G, 'lit', F, a, b, v + r - 0.05, v + r + 0.05, hy0, hy0 + 0.18, COL.steel, false, { bottom: true });
    }
    for (const e of lay.exits) {
      const s = e.s, vs = e.vs, V0 = s * vs, V1 = s * (vs + W), { uL, uH, uO, g: gK } = e, [l0, l1] = e.land, ch = 3.0;
      // passage through the hall wall and the landing at the foot of the shaft
      blk('lit', l0, l1, s * H.w, V1, top - 0.5, top, COL.floor);
      blk('lit', l0, l1, s * H.w, V1 + s * 0.3, top + ch, top + ch + 0.4, COL.ceil);
      blk('lit', uL - 0.3 * s, uL, s * (H.w + 0.3), V0, top, top + ch, COL.shaft);
      blk('lit', l1, l1 + 0.3 * s, s * (H.w + 0.3), V1 + s * 0.3, top, top + ch, COL.shaft);
      blk('lit', l0, l1, V1, V1 + s * 0.3, top - 0.5, top + ch, COL.shaft);
      for (let u = Math.min(l0, l1) + 0.6; u < Math.max(l0, l1) - 0.6; u += 1.6) lbox(G, 'lit', F, u, u + 0.9, s * (H.w + 1), s * (vs + W - 0.5), top + ch - 0.04, top + ch, COL.lamp);
      board((l0 + l1) / 2, V1 + s * -0.02, top + 1.9, -s, 3.4, 0.8);
      stairHall(e);
      // shaft walls (vertical boxes in steps along the slope)
      const rl = Math.abs(uH - uL), dir = Math.sign(uH - uL), fy = d => top + (gK - top) * d / rl;
      for (let d = 0; d < rl; d += 3) {
        const d1 = Math.min(rl, d + 3), ua = uL + dir * d, ub = uL + dir * d1;
        const yl = fy(d) - 0.7, yh = Math.min(gK + 0.02, fy(d1) + ch + 0.6);
        lbox(G, 'lit', F, ua, ub, V0 - s * 0.3, V0, yl, yh, COL.shaft);
        lbox(G, 'lit', F, ua, ub, V1, V1 + s * 0.3, yl, yh, COL.shaft);
      }
      solid(uL, uH, V0 - s * 0.3, V0, top - 1, gK - 0.2);
      solid(l1, uH, V1, V1 + s * 0.3, top - 1, gK - 0.2);
      // sloped ceiling over the closed part (to the kiosk) and its lights
      const dO = Math.abs(uO - uL);
      const yO = fy(rl - Math.abs(uO - uH));
      slope('lit', uO, yO, uL, top, V0, V1, ch, ch + 0.4, COL.ceil, true, 'tbe');
      for (let d = 2; d < dO - 1; d += 2.5) { const u = uL + dir * d, y = fy(d) + ch - 0.05; lbox(G, 'lit', F, u, u + dir * 1.2, s * (vs + 1.9), s * (vs + 2.7), y - 0.03, y, COL.lamp); }
      // kiosk on the street over the open part
      const [k0, k1] = e.kiosk, kh = 3.0;
      blk('s', e.pad[0], e.pad[1], V0, V1, gK - 0.5, gK + 0.03, COL.floor);
      sill(e.pad[0], -s, gK, V0, V1);
      for (const [a, b] of [[V0 - s * 0.3, V0], [V1, V1 + s * 0.3]]) {
        blk('s', k0, k1, a, b, gK - 0.6, gK + 1.0, COL.wall);
        lbox(G, glass, F, k0, k1, a, b, gK + 1.0, gK + kh, COL.glass, false, { bottom: true, top: true });
        solid(k0, k1, a, b, gK + 1.0, gK + kh);
        for (let u = Math.min(k0, k1); u <= Math.max(k0, k1) + 0.01; u += 3) lbox(G, 's', F, u - 0.08, u + 0.08, a, b, gK + 1.0, gK + kh, COL.steel, false, { bottom: true });
      }
      blk('s', k1, k1 + 0.3 * s, V0 - s * 0.3, V1 + s * 0.3, gK - 0.6, gK + kh, COL.wall);
      blk('s', k0 - 0.4 * s, k1 + 0.6 * s, V0 - s * 0.7, V1 + s * 0.7, gK + kh, gK + kh + 0.35, lineCol);
      lbox(G, 's', F, k0 - 0.4 * s, k1 + 0.6 * s, V0 - s * 0.65, V1 + s * 0.65, gK + kh + 0.35, gK + kh + 0.4, COL.roof, false, { bottom: true });
      boardU(k0 - 0.42 * s, s * (vs + W / 2), gK + kh - 0.6, -s, 3.4, 0.85);
      // the street skips its pixels over the kiosk (src/metro.js punchHoles)
      const ca = (k0 + k1) / 2, cv = s * (vs + W / 2), c = F(ca, cv, 0);
      holes.push({ x: c[0], z: c[2], dx: lay.dx, dz: lay.dz, hl: Math.abs(k1 - k0) / 2, hw: W / 2 + 0.3, y: gK + 1.5 });
    }
  } else {
    // ground: ramps at the platform ends
    for (const e of lay.exits) {
      const s = e.s, { ua, ya, ub, yb } = e.ramp, a = s * vi, b = s * vo;
      slope('s', ua, ya, ub, yb, a + s * 0.1, b, -0.5, 0, COL.floor, true);
      slope('s', ua, ya, ub, yb, b - s * 0.08, b, 0.95, 1.05, COL.steel, false);
      slabs.push([ua, ya, ub, yb, b - s * 0.15, b, 0, 1.1]);
      sill(ua, s, ya, a + s * 0.1, b);
    }
  }
  const out = { boxes, slabs, holes, lanes, psd };
  out.meshes = G.meshes(ctx.mats);
  for (const q of psd) q.meshes = q.geo.meshes(ctx.mats), delete q.geo;
  return out;
}

// colliders for a built station: one fixed body at the station, boxes and
// sloped boxes relative to it (small offsets keep float32 physics precise)
export function stationColliders(RAPIER, world, lay, built){
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(lay.px, 0, lay.pz));
  const th = Math.atan2(-lay.dz, lay.dx), qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), th);
  const qz = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1), q = new THREE.Quaternion(), list = [];
  const add = (hu, hy, hv, u, y, v, rot) => {
    const c = lay.F(u, v, y);
    const d = RAPIER.ColliderDesc.cuboid(Math.max(0.02, hu), Math.max(0.02, hy), Math.max(0.02, hv)).setTranslation(c[0] - lay.px, c[1], c[2] - lay.pz)
      .setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w }).setFriction(0.9);
    list.push(world.createCollider(d, body));
  };
  const tags = [];
  for (const [u0, u1, v0, v1, y0, y1] of built.boxes) tags.push('box ' + [u0, u1, v0, v1, y0, y1].map(x => x.toFixed(1)).join(',')), add((u1 - u0) / 2, (y1 - y0) / 2, (v1 - v0) / 2, (u0 + u1) / 2, (y0 + y1) / 2, (v0 + v1) / 2, qy);
  for (let [ua, ya, ub, yb, v0, v1, t0, t1] of built.slabs) {
    if (ub < ua) [ua, ya, ub, yb] = [ub, yb, ua, ya];
    if (v0 > v1) [v0, v1] = [v1, v0];
    const du = ub - ua, dy = yb - ya, L = Math.hypot(du, dy), ph = Math.atan2(dy, du), cp = Math.cos(ph), sp = Math.sin(ph);
    const h = (t1 - t0) * cp / 2;
    q.copy(qy).multiply(qz.setFromAxisAngle(Z, ph)); tags.push('slab ' + [ua, ya, ub, yb, v0, v1, t0, t1].map(x => x.toFixed(1)).join(','));
    add(L / 2 + 0.15, h, (v1 - v0) / 2, (ua + ub) / 2 + sp * h, (ya + yb) / 2 + t1 - cp * h, (v0 + v1) / 2, q);
  }
  return { body, list, tags };
}
