import { withFill } from './fill.js';
import * as THREE from 'three';
import { MRT } from './config/mrt.js';
import { TRAIN } from './config/train.js';
import { MrtNetwork } from './mrtline.js';
import { buildCar, buildLeaf, C as CARC, Y as CARY } from './train.js';
import { Passengers, carLayout } from './passengers.js';
// The island MRT and light rail (data/mrt.json from tools/build-mrt.mjs,
// trains run by src/mrtline.js): drawing the cars with passengers, the
// stations (elevated, ground and underground), the viaducts the island tiles
// leave out (the city block), and riding.
//
// Cars reuse the car of the underground trains (src/train.js buildCar),
// stretched to each line's car length; instanced, so all trains are a few draw
// calls. Stations are built when the camera comes within MRT.stationWithin
// and dropped past 1.5 times that.
//
// Riding: E within MRT.boardRadius of a station's street door (the stair tower
// of an elevated station, the entrance of an underground one, the platform of
// a ground one) waits on the platform for the next train either way and gets
// on it; W/A/S/D walk in the car; E while the doors are open gets off at that
// station's street door. In a tunnel a tunnel shell is drawn round the train
// and the outside goes dark.

const LIFT = 1.25;                 // car floor above the line height (rail and deck)
const HW = TRAIN.width / 2, IN = HW - 0.08;
const STATION_WITHIN = 1700;
const _c = new THREE.Color();
const lin = h => { _c.setHex(h); return [_c.r, _c.g, _c.b]; };
const COL = {
  concrete: lin(0xb9b6ae), slab: lin(0xa4a29b), floor: lin(0x8d8f91), edge: lin(0xe3be2a), roof: lin(0xd7d9db), steel: lin(0x6b7178),
  dark: lin(0x24272b), wall: lin(0xe9e6df), tile: lin(0xc9cdd0), glass: lin(0x9db4c0), door: lin(0x30353b), black: lin(0x101214),
  tunnel: lin(0x4a4d50), tunnelFloor: lin(0x35373a), lamp: [2.2, 2.1, 1.9],
};

// ---- a geometry builder: quads in world space with vertex colours ----------
class Geo {
  constructor(){ this.p = new Map(); }
  part(k){ let p = this.p.get(k); if (!p) { p = { pos: [], col: [], uv: [], idx: [] }; this.p.set(k, p); } return p; }
  quad(k, a, b, c, d, col, uv){
    const p = this.part(k), i = p.pos.length / 3;
    p.pos.push(...a, ...b, ...c, ...d);
    for (let j = 0; j < 4; j++) p.col.push(col[0], col[1], col[2]);
    if (uv) p.uv.push(...uv); else p.uv.push(0, 0, 0, 0, 0, 0, 0, 0);
    p.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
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
function frame(px, pz, dx, dz){
  const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  return (u, v, y) => [px + dx * u - dz * v, y, pz + dz * u + dx * v];
}
// box in a local frame, faces outward (inward = true: inside faces, for halls)
function lbox(G, k, F, u0, u1, v0, v1, y0, y1, col, inward = false, skip = {}){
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

// ---- station name boards: one atlas for all stations -----------------------
const CELL_W = 256, CELL_H = 64, COLS = 8;
function nameAtlas(entries){
  if (typeof document === 'undefined') return null;
  const rows = Math.ceil(entries.length / COLS), cv = document.createElement('canvas');
  cv.width = CELL_W * COLS; cv.height = CELL_H * rows;
  const g = cv.getContext('2d');
  entries.forEach((e, i) => {
    const x = (i % COLS) * CELL_W, y = Math.floor(i / COLS) * CELL_H;
    g.fillStyle = '#1d2329'; g.fillRect(x, y, CELL_W, CELL_H);
    g.fillStyle = '#' + e.color.toString(16).padStart(6, '0'); g.fillRect(x, y, 22, CELL_H); g.fillRect(x, y + CELL_H - 6, CELL_W, 6);
    g.fillStyle = '#ffffff'; g.font = 'bold 30px "Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif'; g.textBaseline = 'middle';
    let fs = 30; while (g.measureText(e.name).width > CELL_W - 40 && fs > 14) { fs -= 2; g.font = `bold ${fs}px "Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif`; }
    g.fillText(e.name, x + 32, y + CELL_H / 2 - 4);
  });
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return { tex: t, uv: i => { const x = (i % COLS) / COLS, y = Math.floor(i / COLS), r = cv.height / CELL_H; return [x, 1 - (y + 1) / r, x + 1 / COLS, 1 - y / r]; } };
}

export class Mrt {
  // groundAt(x,z): the game's ground; cityRect(x,z): where the island tiles
  // draw no viaducts; skipStation(line, st, x, z): stations another system covers
  constructor(data, { groundAt, cityRect = () => false, skipStation = () => false } = {}){
    this.net = new MrtNetwork(data, groundAt);
    this.groundAt = groundAt; this.cityRect = cityRect;
    this.group = new THREE.Group(); this.group.name = 'mrt';
    this.ride = null; this.wait = null; this.inTunnel = false;
    // stations, each with its street door
    this.stations = [];
    for (const L of this.net.lines) for (const st of L.stations) {
      const p = L.stationPose(st);
      if (skipStation(L, st, p.x, p.z)) continue;
      this.stations.push({ line: L, st, p, built: null, idx: this.stations.length });
    }
    this.pose = []; this._m = new THREE.Matrix4(); this._n = new THREE.Matrix4();
    this._X = new THREE.Vector3(); this._Y = new THREE.Vector3(); this._Z = new THREE.Vector3();
  }
  addTo(scene){
    const lam = () => withFill(new THREE.MeshLambertMaterial({ vertexColors: true }), MRT.fill);
    this.mats = {
      s: lam(), lit: new THREE.MeshBasicMaterial({ vertexColors: true }),
      glass: new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }),
    };
    const atlas = nameAtlas(this.stations.map(s => ({ name: s.st.name, color: s.line.color })));
    this.atlas = atlas;
    if (atlas) this.mats.sign = new THREE.MeshBasicMaterial({ map: atlas.tex, vertexColors: true });
    this.buildCars(); this.buildTunnelShell(); this.buildCityViaducts();
    scene.add(this.group);
  }
  // ---- cars ------------------------------------------------------------------
  buildCars(){
    const opaque = withFill(new THREE.MeshLambertMaterial({ vertexColors: true }), MRT.fill);
    const stripe = withFill(new THREE.MeshLambertMaterial({ vertexColors: true }), MRT.fill);
    const glass = new THREE.MeshLambertMaterial({ vertexColors: true, color: 0x6f8794, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide });
    this.carSets = [];
    for (const cab of [1, 0, -1]) {
      const B = buildCar(cab), n = cab === 0 ? 900 : 260, set = { cab, list: [], n };
      for (const [k, mat] of [['o', opaque], ['stripe', stripe], ['glass', glass]]) {
        const g = B.geometry(k); if (!g) continue; g.computeVertexNormals();
        const m = new THREE.InstancedMesh(g, mat, n); m.count = 0; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.name = 'mrt-car-' + cab + '-' + k;
        if (k === 'stripe') m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
        set.list.push(m); this.group.add(m);
      }
      this.carSets.push(set);
    }
    const dw = TRAIN.doorWidth / 2, L = buildLeaf(dw, TRAIN.doorHeight, 0.03, CARC.body, CARC.wall, [CARY.win0, CARY.win1, dw / 2 - 0.08]);
    this.leafN = 5000; this.leaves = [];
    for (const [k, mat] of [['o', opaque], ['glass', glass]]) {
      const g = L.geometry(k); g.computeVertexNormals();
      const m = new THREE.InstancedMesh(g, mat, this.leafN); m.count = 0; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.name = 'mrt-door-' + k;
      this.leaves.push(m); this.group.add(m);
    }
    this.pax = new Passengers(6000); this.group.add(this.pax.group); this.paxLayouts = new Map();
  }
  // car frame matrix (floor centre, +z forward); scaled = stretched to the line's car
  carMatrix(L, c, scaled, out){
    const cp = Math.cos(c.pitch), Z = this._Z.set(Math.sin(c.yaw) * cp, Math.sin(c.pitch), Math.cos(c.yaw) * cp);
    const X = this._X.set(Math.cos(c.yaw), 0, -Math.sin(c.yaw)), Y = this._Y.crossVectors(Z, X);
    if (scaled) { const zs = (L.carLen - 0.4) / TRAIN.body, xs = MRT.width / TRAIN.width, ys = L.light ? MRT.lightHeight / MRT.height : 1;
      out.makeBasis(X.multiplyScalar(xs), Y.multiplyScalar(ys), Z.multiplyScalar(zs)); X.divideScalar(xs); Y.divideScalar(ys); Z.divideScalar(zs); }
    else out.makeBasis(X, Y, Z);
    out.setPosition(c.x, c.y + LIFT, c.z);
    return out;
  }
  drawCars(cam){
    const counts = [0, 0, 0], col = new THREE.Color(), m = this._m, n = this._n;
    const lm = this._lm || (this._lm = new THREE.Matrix4()), lp = this._lp || (this._lp = new THREE.Vector3());
    let nl = 0; this.pax.begin();
    const R = this.ride, near2 = MRT.drawWithin * MRT.drawWithin;
    for (const L of this.net.lines) {
      col.setHex(L.color);
      const zs = (L.carLen - 0.4) / TRAIN.body, half = L.cars * L.carLen / 2 + 60;
      for (const tr of L.trains) {
        const [sc] = L.sDir(tr.v), mid = L.at(sc, 0, this._mid || (this._mid = {}));
        const dd = (mid.x - cam.x) ** 2 + (mid.z - cam.z) ** 2, ridden = R && R.tr === tr;
        if (!ridden && dd > (MRT.drawWithin + half) ** 2) continue;
        // in a tunnel: only drawn while riding (the tunnel shell is round the ridden train)
        if (!ridden && mid.tunnel && !(this.inTunnel && dd < 400 * 400)) continue;
        const poses = L.carPoses(tr, tr._poses || (tr._poses = []));
        const close = dd < 420 * 420;
        for (let k = 0; k < poses.length; k++) {
          const c = poses[k], type = k === 0 ? 0 : k === poses.length - 1 ? 2 : 1, set = this.carSets[type];
          if (counts[type] >= set.n) continue;
          this.carMatrix(L, c, true, m);
          const idx = counts[type]++;
          for (const mesh of set.list) { mesh.setMatrixAt(idx, m); if (mesh.instanceColor) mesh.setColorAt(idx, col); }
          if (!close && !ridden) continue;
          this.carMatrix(L, c, false, n);
          // passengers (light rail cars: half as many)
          const key = tr.id + ':' + k; let lay = this.paxLayouts.get(key);
          if (!lay) { let h = 0; for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
            const f = L.light ? 0.5 : 1; lay = carLayout(h, type === 0 ? 1 : type === 2 ? -1 : 0, zs, Math.round(MRT.passengers.seated * f), Math.round(MRT.passengers.standing * f));
            this.paxLayouts.set(key, lay); }
          this.pax.add(n, lay);
          // door leaves: the platform side (left of the car frame, -x) opens at a station
          if (nl + TRAIN.doors.length * 4 > this.leafN) continue;
          const lw = TRAIN.doorWidth / 2;
          for (const s of [-1, 1]) {
            const f = s < 0 ? tr.doors : 0, x = s * (HW - 0.04);
            for (const dz of TRAIN.doors) for (const e of [-1, 1]) {
              const z = dz * zs + e * (lw / 2 + f * lw * 0.97);
              lp.set(x, 0, z); lm.makeRotationY(s > 0 ? 0 : Math.PI).setPosition(lp); lm.premultiply(n);
              for (const mesh of this.leaves) mesh.setMatrixAt(nl, lm);
              nl++;
            }
          }
        }
      }
    }
    for (let i = 0; i < 3; i++) for (const mesh of this.carSets[i].list) { mesh.count = counts[i]; mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true; }
    for (const mesh of this.leaves) { mesh.count = nl; mesh.instanceMatrix.needsUpdate = true; }
    this.pax.end();
    this.carCount = counts[0] + counts[1] + counts[2];
  }
  _rot(m){ const r = this._r || (this._r = new THREE.Matrix4()); r.extractRotation(m); return r; }
  // ---- viaducts in the city block (the island tiles leave it out) -----------
  buildCityViaducts(){
    const G = new Geo();
    for (const L of this.net.lines) {
      let run = [];
      const flush = () => {
        if (run.length > 1) for (let i = 0; i + 1 < run.length; i++) {
          const a = run[i], b = run[i + 1], F = frame(a[0], a[1], b[0] - a[0], b[1] - a[1]), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          lbox(G, 's', F, -0.05, len + 0.05, -3.9, 3.9, a[2] - 1.5, a[2] + 0.15, COL.concrete);
          for (const v of [-3.9, 3.9]) lbox(G, 's', F, 0, len, v - 0.25, v + 0.25, a[2] + 0.15, a[2] + 1.1, COL.slab, false, { bottom: true });
          for (const v of [-1.95, 1.95]) for (const r of [-0.72, 0.72]) lbox(G, 's', F, 0, len, v + r - 0.05, v + r + 0.05, a[2] + 0.15, a[2] + 0.34, COL.steel, false, { bottom: true });
          if (i % 4 === 0) { const g = this.groundAt(a[0], a[1]); lbox(G, 's', F, -0.8, 0.8, -1.2, 1.2, g - 0.5, a[2] - 1.5, COL.concrete, false, { top: true }); }
        }
        run = [];
      };
      for (let i = 0; i < L.n; i++) {
        const y = L.yb[i], el = !Number.isNaN(y) && y > -900 && y - this.groundAt(L.x[i], L.z[i]) > 2.5;
        if (el && this.cityRect(L.x[i], L.z[i])) run.push([L.x[i], L.z[i], y]); else flush();
      }
      flush();
    }
    for (const m of G.meshes({ s: this.mats.s })) this.group.add(m);
  }
  // ---- stations ----------------------------------------------------------------
  buildStation(S){
    const { line: L, p } = S, G = new Geo(), F = frame(p.x, p.z, p.dx, p.dz);
    const top = p.y + LIFT - 0.05, len = L.cars * L.carLen + 8, u0 = -len / 2, u1 = len / 2;
    const vi = MRT.gauge / 2 + HW + 0.06, P = MRT.station.platform, vo = vi + P, g0 = p.ground;
    const uv = this.atlas ? this.atlas.uv(S.idx) : null;
    // a name board facing direction n (+1: towards +v), centred at (u,v), bottom y
    const board = (u, v, y, n, w = 3.2, h = 0.8) => {
      if (!uv) return; const [a, b, c, d] = uv, q = [F(u - n * w / 2, v, y), F(u + n * w / 2, v, y), F(u + n * w / 2, v, y + h), F(u - n * w / 2, v, y + h)];
      G.quad('sign', ...q, [1, 1, 1], [a, b, c, b, c, d, a, d]);
    };
    const boardU = (u, v, y, n, w = 3.2, h = 0.8) => {     // facing along u
      if (!uv) return; const [a, b, c, d] = uv, q = [F(u, v + n * w / 2, y), F(u, v - n * w / 2, y), F(u, v - n * w / 2, y + h), F(u, v + n * w / 2, y + h)];
      G.quad('sign', ...q, [1, 1, 1], [a, b, c, b, c, d, a, d]);
    };
    const platforms = (k, roof) => {
      for (const s of [-1, 1]) {
        const a = s > 0 ? vi : -vo, b = s > 0 ? vo : -vi;
        lbox(G, k, F, u0, u1, a, b, top - 1.2, top, COL.floor);
        const e0 = s > 0 ? vi : -vi - 0.45, e1 = s > 0 ? vi + 0.45 : -vi;
        lbox(G, k, F, u0, u1, e0, e1, top, top + 0.01, COL.edge, false, { bottom: true });
        for (let u = u0 + 12; u < u1 - 6; u += 30) board(u, s * (vi + 0.6), top + 2.4, -s);
        if (roof) {
          // outer wall (glass above a low wall), posts and a roof
          const w0 = s > 0 ? vo - 0.15 : -vo, w1 = s > 0 ? vo : -vo + 0.15;
          // light rail stops at street level are open at the back: a rail, no wall
          if (L.light && p.kind === 'ground') lbox(G, k, F, u0, u1, w0, w1, top + 0.95, top + 1.05, COL.steel, false, { bottom: true });
          else {
            lbox(G, k, F, u0, u1, w0, w1, top, top + 1.0, COL.slab, false, { bottom: true });
            lbox(G, 'glass', F, u0, u1, w0 + 0.05, w1 - 0.05, top + 1.0, top + MRT.station.roof - 0.2, COL.glass, false, { bottom: true, top: true });
          }
          for (let u = u0; u <= u1 + 0.1; u += 10) lbox(G, k, F, u - 0.15, u + 0.15, w0, w1, top, top + MRT.station.roof, COL.steel, false, { bottom: true });
        }
      }
      if (roof) lbox(G, k, F, u0 - 1, u1 + 1, -vo - 0.8, vo + 0.8, top + MRT.station.roof, top + MRT.station.roof + 0.35, COL.roof);
    };
    let door;
    if (p.kind === 'elevated') {
      platforms('s', true);
      // track deck between the platforms (the island deck may be narrower)
      lbox(G, 's', F, u0, u1, -vi, vi, p.y - 1.4, p.y + 0.12, COL.concrete);
      // concourse slab under the platforms and columns to the ground
      lbox(G, 's', F, u0 + 10, u1 - 10, -vo, vo, top - 6.2, top - 5.6, COL.slab);
      for (let u = u0 + 6; u < u1; u += 18) for (const v of [-vo + 1.2, vo - 1.2]) lbox(G, 's', F, u - 0.6, u + 0.6, v - 0.6, v + 0.6, g0 - 0.5, top - 1.2, COL.concrete, false, { top: true });
      // stair tower on the right side, door at the street
      const tv0 = vo + 0.2, tv1 = vo + 5.2;
      lbox(G, 's', F, -4, 4, tv0, tv1, g0 - 0.5, top + 3, COL.wall, false, { bottom: true });
      lbox(G, 's', F, -4.6, 4.6, tv0 - 0.4, tv1 + 0.6, top + 3, top + 3.4, COL.roof);
      lbox(G, 's', F, -1.6, 1.6, tv1, tv1 + 0.02, g0, g0 + 2.6, COL.door, false, { bottom: true });
      for (let y = g0 + 4; y < top; y += 3.2) lbox(G, 'glass', F, -3.2, 3.2, tv1, tv1 + 0.03, y, y + 1.6, COL.glass);
      board(0, tv1 + 0.05, g0 + 2.8, 1, 3.4, 0.85);
      door = F(0, tv1 + 3, g0);
    } else if (p.kind === 'underground') {
      // platform hall round the tracks (seen from the train), lit
      const hy0 = p.y - 0.5, hy1 = top + 4.2;
      lbox(G, 'lit', F, u0 - 4, u1 + 4, -vo - 0.3, vo + 0.3, hy0, hy1, COL.wall, true, { u0: true, u1: true });
      lbox(G, 'lit', F, u0 - 4, u1 + 4, -vi + 0.02, vi - 0.02, hy0, hy0 + 0.02, COL.tunnelFloor, false, { bottom: true });
      platforms('lit', false);
      for (let u = u0; u < u1; u += 6) for (const v of [-vo - 0.25, vo + 0.25]) lbox(G, 'lit', F, u, u + 2.4, v - 0.02, v + 0.02, hy1 - 0.6, hy1 - 0.5, COL.lamp);
      for (let u = u0 + 8; u < u1 - 4; u += 24) for (const s of [-1, 1]) board(u, s * (vo + 0.26), top + 1.6, -s, 3.6, 0.9);
      // street entrance on the right side
      const kv0 = vo + 6, kv1 = kv0 + 3.2;
      lbox(G, 's', F, -3.5, 3.5, kv0, kv1, g0 - 0.3, g0 + 2.9, COL.wall, false, { bottom: true });
      lbox(G, 's', F, -3.9, 3.9, kv0 - 0.4, kv1 + 0.4, g0 + 2.9, g0 + 3.2, (() => { _c.setHex(L.color); return [_c.r, _c.g, _c.b]; })());
      lbox(G, 's', F, -1.4, 1.4, kv1, kv1 + 0.02, g0, g0 + 2.4, COL.black, false, { bottom: true });
      boardU(-3.52, (kv0 + kv1) / 2, g0 + 2.0, -1, 3.0, 0.75); boardU(3.52, (kv0 + kv1) / 2, g0 + 2.0, 1, 3.0, 0.75);
      board(0, kv1 + 0.42, g0 + 3.25, 1, 3.6, 0.9);
      door = F(0, kv1 + 3, g0);
    } else {
      platforms('s', true);
      lbox(G, 's', F, u0 - 3, u0, vo - 3, vo, g0 - 0.3, top, COL.slab);   // ramp block at the start of the right platform
      board(u0 + 6, vo + 0.9, top + 2.2, 1, 3.2, 0.8);
      door = F(u0 - 4, vo + 2, g0);
    }
    const group = new THREE.Group(); group.name = 'mrt-station-' + S.st.name;
    for (const m of G.meshes(this.mats)) group.add(m);
    return group;
  }
  // street door of a station (computed without building it)
  doorOf(S){
    if (S.door) return S.door;
    const { line: L, p } = S, F = frame(p.x, p.z, p.dx, p.dz), vo = MRT.gauge / 2 + HW + 0.06 + MRT.station.platform, len = L.cars * L.carLen + 8;
    const d = p.kind === 'elevated' ? F(0, vo + 8.2, 0) : p.kind === 'underground' ? F(0, vo + 12.2, 0) : F(-len / 2 - 4, vo + 2, 0);
    const o = F(0, vo, 0);
    S.door = { x: d[0], y: this.groundAt(d[0], d[2]), z: d[2], yaw: Math.atan2(d[0] - o[0], d[2] - o[2]) };
    return S.door;
  }
  updateStations(cam){
    for (const S of this.stations) {
      const d = Math.hypot(S.p.x - cam.x, S.p.z - cam.z);
      if (!S.built && d < STATION_WITHIN) { S.p.ground = this.groundAt(S.p.x, S.p.z); S.built = this.buildStation(S); this.group.add(S.built); }
      else if (S.built && d > STATION_WITHIN * 1.5) {
        this.group.remove(S.built); S.built.traverse(o => { if (o.geometry) o.geometry.dispose(); }); S.built = null; S.door = null;
      }
    }
  }
  // ---- tunnel shell round the ridden train -----------------------------------
  buildTunnelShell(){
    const G = new Geo(), F = (u, v, y) => [v, y, u];
    lbox(G, 'lit', F, -4.2, 4.2, -4.6, 4.6, -1.6, 4.8, COL.tunnel, true, { u0: true, u1: true });
    lbox(G, 'lit', F, -4.2, 4.2, -4.6, 4.6, -1.59, -1.58, COL.tunnelFloor, false, { bottom: true });
    for (const v of [-4.5, 4.5]) lbox(G, 'lit', F, -0.5, 0.5, v - 0.06, v + 0.06, 2.6, 2.75, COL.lamp);
    for (const v of [-1.95, 1.95]) for (const r of [-0.72, 0.72]) lbox(G, 'lit', F, -4.2, 4.2, v + r - 0.05, v + r + 0.05, -1.58, -1.4, COL.steel, false, { bottom: true });
    const [m] = G.meshes({ lit: new THREE.MeshBasicMaterial({ vertexColors: true }) });
    this.shell = new THREE.InstancedMesh(m.geometry, m.material, 120); this.shell.count = 0; this.shell.frustumCulled = false; this.shell.name = 'mrt-tunnel';
    this.group.add(this.shell);
  }
  drawTunnelShell(){
    const R = this.ride; let n = 0;
    if (R) {
      const L = R.line, [sc] = L.sDir(R.tr.v), m = this._m, q = {}, halls = L.stations.map(st => st.s);
      const hl = (L.cars * L.carLen + 16) / 2;
      for (let s = Math.floor((sc - 360) / 8.4) * 8.4; s < sc + 360 && n < 120; s += 8.4) {
        if (s < -50 || s > L.length + 50 || halls.some(h => Math.abs(h - s) < hl)) continue;
        L.at(s, 0, q); if (!q.tunnel) continue;
        const yaw = Math.atan2(q.dx, q.dz);
        m.makeRotationY(yaw); m.setPosition(q.x, q.y, q.z); this.shell.setMatrixAt(n++, m);
      }
    }
    this.shell.count = n; this.shell.instanceMatrix.needsUpdate = true;
  }
  // Footprint test for the island tiles' OSM buildings: a building is left out
  // when its centre or any corner lies on a station's footprint (the station
  // with its stair tower, or the street entrance of an underground station),
  // or when its outline covers the middle of that footprint.
  // poly: the building outline in tile coordinates, ox/oz: the tile origin.
  inStation(x, z, poly, ox = 0, oz = 0){
    if (!this._grid) {
      this._grid = new Map();
      const vo = MRT.gauge / 2 + HW + 0.06 + MRT.station.platform;
      for (const S of this.stations) {
        const p = S.p, l = Math.hypot(p.dx, p.dz) || 1, half = (S.line.cars * S.line.carLen + 8) / 2;
        S.foot = p.kind === 'underground'
          ? { dx: p.dx / l, dz: p.dz / l, u0: -6, u1: 6, v0: vo + 4, v1: vo + 16 }
          : { dx: p.dx / l, dz: p.dz / l, u0: -half - 4, u1: half + 4, v0: -vo - 4, v1: vo + 9 };
        const k = Math.floor(p.x / 400) + ',' + Math.floor(p.z / 400);
        if (!this._grid.has(k)) this._grid.set(k, []); this._grid.get(k).push(S);
      }
    }
    const inF = (S, X, Z) => { const f = S.foot, ex = X - S.p.x, ez = Z - S.p.z, u = ex * f.dx + ez * f.dz, v = -ex * f.dz + ez * f.dx;
      return u > f.u0 && u < f.u1 && v > f.v0 && v < f.v1; };
    const gx = Math.floor(x / 400), gz = Math.floor(z / 400);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const S of this._grid.get((gx + i) + ',' + (gz + j)) || []) {
      if (inF(S, x, z)) return true;
      if (!poly) continue;
      for (const q of poly) if (inF(S, ox + q[0], oz + q[1])) return true;
      // footprint middle inside the outline (a large building over a small entrance)
      const f = S.foot, um = (f.u0 + f.u1) / 2, vm = (f.v0 + f.v1) / 2;
      const px = S.p.x + um * f.dx - vm * f.dz - ox, pz = S.p.z + um * f.dz + vm * f.dx - oz;
      let inside = false;
      for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
        const [xa, za] = poly[a], [xb, zb] = poly[b];
        if ((za > pz) !== (zb > pz) && px < (xb - xa) * (pz - za) / (zb - za) + xa) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  }
  // ---- riding ------------------------------------------------------------------
  // the station whose street door is within reach of (x,z), or null
  stationNear(x, z){
    let best = null, bd = MRT.boardRadius;
    for (const S of this.stations) {
      if (Math.abs(S.p.x - x) > 120 || Math.abs(S.p.z - z) > 120) continue;
      const D = this.doorOf(S), d = Math.hypot(D.x - x, D.z - z);
      if (d < bd) { bd = d; best = S; }
    }
    return best;
  }
  startWait(S){ this.wait = { S, t: 0 }; }
  cancelWait(){ this.wait = null; }
  // seconds until the next train stops at the waited station (either way)
  waitEta(){
    const W = this.wait; if (!W) return null;
    const L = W.S.line; let best = Infinity;
    for (const tr of L.trains) {
      if (tr.at && tr.at.st === W.S.st && tr.doors > 0.5) return 0;
      for (let i = 0; i < L.stops.length; i++) {
        const sp = L.stops[i]; if (sp.st !== W.S.st) continue;
        let d = sp.v - tr.v; if (d < 0) d += L.loop;
        best = Math.min(best, d / (L.vmax * 0.75) + (tr.wait || 0) + MRT.dwell * Math.floor(d / 1100));
      }
    }
    return best;
  }
  board(tr, S){
    const k = Math.floor(tr.line.cars / 2);
    this.ride = { line: tr.line, tr, k, x: -0.6, z: 2.7 * ((tr.line.carLen - 0.4) / TRAIN.body), yawRel: Math.PI / 2, S, camZ: null };
    this.wait = null;
  }
  // rider's feet (world) and the car's yaw
  riderPose(){
    const R = this.ride, L = R.line, poses = L.carPoses(R.tr, R.tr._poses || (R.tr._poses = []));
    R.k = Math.min(R.k, poses.length - 1);
    const c = poses[R.k], m = this.carMatrix(L, c, false, this._m), p = new THREE.Vector3(R.x, 0, R.z).applyMatrix4(m);
    return { x: p.x, y: p.y, z: p.z, carYaw: c.yaw, m };
  }
  walk(dt, mx, mz){
    const R = this.ride, rp = this.riderPose(), cy = Math.cos(rp.carYaw), sy = Math.sin(rp.carYaw);
    // world move -> car frame (x = (cos, -sin), z = (sin, cos))
    const lx = mx * cy - mz * sy, lz = mx * sy + mz * cy;
    const L = R.line, half = (L.carLen - 0.4) / 2 - (R.k === 0 || R.k === L.cars - 1 ? 3.2 : 0.6);
    R.x = Math.max(-IN + 0.5, Math.min(IN - 0.5, R.x + lx * dt));
    R.z = Math.max(-half, Math.min(half, R.z + lz * dt));
    return this.riderPose();
  }
  canAlight(){ const t = this.ride && this.ride.tr; return !!t && !!t.at && t.doors > 0.9; }
  alight(){
    if (!this.canAlight()) return null;
    const R = this.ride, S = this.stations.find(s => s.line === R.line && s.st === R.tr.at.st);
    this.ride = null;
    if (!S) return null;
    const D = this.doorOf(S); return { x: D.x, y: D.y, z: D.z, yaw: D.yaw, name: S.st.name };
  }
  label(){
    const R = this.ride;
    if (R) {
      const L = R.line, tr = R.tr, destName = (tr.v < L.H ? L.stations[L.stations.length - 1] : L.stations[0]).name;
      if (tr.at && tr.doors > 0.3) return `${L.sys}${L.name}　${tr.at.st.name} 站　按 E 下車` + (tr.at.end ? '（終點站）' : '');
      const nx = L.stops[tr.next]; return `${L.sys}${L.name} 往 ${destName}　下一站 ${nx ? nx.st.name : ''}`;
    }
    if (this.wait) { const e = this.waitEta(), L = this.wait.S.line;
      return `${L.name} ${this.wait.S.st.name} 站候車　` + (e === 0 ? '列車進站' : e === Infinity ? '' : `約 ${Math.max(1, Math.round(e))} 秒`) + '　按 E 離開'; }
    return '';
  }
  // camera in the car: orbit the rider's head, kept inside the car
  camera(cam, dt, yaw, pitch, dist){
    const R = this.ride, rp = this.riderPose(), L = R.line;
    const d = Math.min(dist, 3.0), head = new THREE.Vector3(R.x, 1.55, R.z).applyMatrix4(rp.m);
    // world offset -> car frame
    const wx = Math.sin(yaw) * Math.cos(pitch) * d, wz = Math.cos(yaw) * Math.cos(pitch) * d, wy = Math.sin(pitch) * d;
    const cy = Math.cos(rp.carYaw), sy = Math.sin(rp.carYaw);
    let cx = R.x + wx * cy - wz * sy, cz = R.z + wx * sy + wz * cy, ch = 1.55 + wy;
    const half = (L.carLen - 0.4) / 2 - 0.4;
    cx = Math.max(-IN + 0.25, Math.min(IN - 0.25, cx)); cz = Math.max(-half, Math.min(half, cz)); ch = Math.max(0.6, Math.min(TRAIN.ceiling - 0.2, ch));
    const p = new THREE.Vector3(cx, ch, cz).applyMatrix4(rp.m);
    cam.position.copy(p); cam.lookAt(head);
    return [head.x, head.y, head.z];
  }
  // ---- per frame -----------------------------------------------------------------
  update(dt, cam){
    this.net.update(dt);
    // the waited train arrives: get on
    if (this.wait) for (const tr of this.wait.S.line.trains) if (tr.at && tr.at.st === this.wait.S.st && tr.doors > 0.5 && tr.wait > 3) { this.board(tr, this.wait.S); break; }
    this.updateStations(cam);
    this.drawCars(cam);
    if (this.ride) { const q = this.ride.line.at(this.ride.line.sDir(this.ride.tr.v)[0], 0, {}); this.inTunnel = !!q.tunnel; } else this.inTunnel = false;
    this.drawTunnelShell();
  }
  // stations and lines for the maps
  get lines(){ return this.net.lines; }
}
