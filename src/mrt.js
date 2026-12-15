import { withFill } from './fill.js';
import * as THREE from 'three';
import { MRT } from './config/mrt.js';
import { TRAIN } from './config/train.js';
import { MrtNetwork } from './mrtline.js';
import { buildCar, buildLeaf, C as CARC, Y as CARY } from './train.js';
import { Passengers, carLayout } from './passengers.js';
import { layoutStation, accessLocal, bankY, doorUs, boardableLocal, exchangePlan, signagePlan } from './mrtAccess.js';
// The island MRT and light rail (data/mrt.json from tools/build-mrt.mjs,
// trains run by src/mrtline.js): drawing the cars with passengers, the
// stations (elevated, ground and underground), the viaducts the island tiles
// leave out (the city block), and riding.
//
// Cars reuse the car of the underground trains (src/train.js buildCar),
// stretched to each line's car length; instanced, so all trains are a few draw
// calls. Stations are built when the camera comes within MRT.stationWithin
// and dropped past 1.5 times that; their colliders stream in closer
// (MRT.access.colliderWithin, see addColliders/updateColliders).
//
// Every station can be walked into (layout in src/mrtAccess.js): street
// entrance pavilion -> escalators (two lanes and a stair, steps animated,
// riders carried) -> concourse -> escalators -> platform, where a stopped
// train with open doors can be boarded with E in front of a door
// (boardableAt/boardFromPlatform); alighting puts the walker back on the
// platform (alightToPlatform). Ground light-rail stops use ramps and an
// at-grade crossing instead of a concourse. The old street-door wait
// (stationNear/startWait) still works as an auxiliary way to ride.
// Passengers get on and off at stops: the load of each train changes by an
// exchange plan (src/mrtAccess.js exchangePlan), people walk through the
// doors, and a waiting crowd stands on each platform.

const LIFT = 1.25;                 // car floor above the line height (rail and deck)
const HW = TRAIN.width / 2, IN = HW - 0.08;
const STATION_WITHIN = 1700;
const _c = new THREE.Color();
const lin = h => { _c.setHex(h); return [_c.r, _c.g, _c.b]; };
const COL = {
  concrete: lin(0xb9b6ae), slab: lin(0xa4a29b), floor: lin(0x8d8f91), edge: lin(0xe3be2a), roof: lin(0xd7d9db), steel: lin(0x6b7178),
  dark: lin(0x24272b), wall: lin(0xe9e6df), tile: lin(0xc9cdd0), glass: lin(0x9db4c0), door: lin(0x30353b), black: lin(0x101214),
  tunnel: lin(0x4a4d50), tunnelFloor: lin(0x35373a), lamp: [2.2, 2.1, 1.9],
  escSide: lin(0xb9bec4), escStep: lin(0x3d4249), bench: lin(0x6b6f75), gate: lin(0x8c9298), gateTop: lin(0x2f9e4f),
};

// ---- a geometry builder: quads in world space with vertex colours ----------
// solid quads/boxes also go into a collider trimesh (cv/ci), as in metro.js
class Geo {
  constructor(){ this.p = new Map(); this.cv = []; this.ci = []; }
  part(k){ let p = this.p.get(k); if (!p) { p = { pos: [], col: [], uv: [], idx: [] }; this.p.set(k, p); } return p; }
  quad(k, a, b, c, d, col, uv, solid = false){
    const p = this.part(k), i = p.pos.length / 3;
    p.pos.push(...a, ...b, ...c, ...d);
    for (let j = 0; j < 4; j++) p.col.push(col[0], col[1], col[2]);
    if (uv) p.uv.push(...uv); else p.uv.push(0, 0, 0, 0, 0, 0, 0, 0);
    p.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
    if (solid) this.cquad(a, b, c, d);
  }
  // collider only (invisible wall / guard)
  cquad(a, b, c, d){
    const m = this.cv.length / 3;
    for (const q of [a, b, c, d]) this.cv.push(q[0], q[1], q[2]);
    this.ci.push(m, m + 1, m + 2, m, m + 2, m + 3);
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
// world -> station-local [u, v]
function localOf(p, x, z){
  const l = Math.hypot(p.dx, p.dz) || 1, dx = p.dx / l, dz = p.dz / l, ex = x - p.x, ez = z - p.z;
  return [ex * dx + ez * dz, -ex * dz + ez * dx];
}
// box in a local frame, faces outward (inward = true: inside faces, for halls)
function lbox(G, k, F, u0, u1, v0, v1, y0, y1, col, inward = false, skip = {}, solid = false){
  const P = (u, v, y) => F(u, v, y);
  const sh = (c, s) => [c[0] * s, c[1] * s, c[2] * s];
  const q = (a, b, c, d, s) => inward ? G.quad(k, d, c, b, a, sh(col, s), null, solid) : G.quad(k, a, b, c, d, sh(col, s), null, solid);
  if (!skip.top) q(P(u0, v0, y1), P(u0, v1, y1), P(u1, v1, y1), P(u1, v0, y1), 1);
  if (!skip.bottom) q(P(u0, v0, y0), P(u1, v0, y0), P(u1, v1, y0), P(u0, v1, y0), 0.6);
  if (!skip.v0) q(P(u0, v0, y0), P(u0, v0, y1), P(u1, v0, y1), P(u1, v0, y0), 0.85);
  if (!skip.v1) q(P(u1, v1, y0), P(u1, v1, y1), P(u0, v1, y1), P(u0, v1, y0), 0.85);
  if (!skip.u0) q(P(u0, v1, y0), P(u0, v1, y1), P(u0, v0, y1), P(u0, v0, y0), 0.75);
  if (!skip.u1) q(P(u1, v0, y0), P(u1, v0, y1), P(u1, v1, y1), P(u1, v1, y0), 0.75);
}
// vertical collider wall along u at fixed v, or along v at fixed u
function wallU(G, F, u0, u1, v, y0, y1){ G.cquad(F(u0, v, y0), F(u1, v, y0), F(u1, v, y1), F(u0, v, y1)); }
function wallV(G, F, u, v0, v1, y0, y1){ G.cquad(F(u, v0, y0), F(u, v1, y0), F(u, v1, y1), F(u, v0, y1)); }
// flat floor slab (top at y) over a rect, with rectangular holes cut out
function floorSlab(G, k, F, r, holes, y, thick, col, solid = true){
  const edges = [...new Set([r.u0, r.u1, ...holes.flatMap(h => [Math.max(r.u0, h.u0), Math.min(r.u1, h.u1)])])].sort((a, b) => a - b);
  for (let i = 0; i + 1 < edges.length; i++){
    const a = edges[i], b = edges[i + 1]; if (b - a < 0.02) continue;
    const cuts = holes.filter(h => h.u0 < b - 0.01 && h.u1 > a + 0.01)
      .map(h => [Math.max(r.v0, h.v0), Math.min(r.v1, h.v1)]).sort((x, y2) => x[0] - y2[0]);
    let v = r.v0;
    for (const [c0, c1] of [...cuts, [r.v1, r.v1]]){
      if (c0 - v > 0.02) lbox(G, k, F, a, b, v, c0, y - thick, y, col, false, {}, solid);
      v = Math.max(v, c1);
    }
  }
}

// ---- station name boards: one atlas for all stations -----------------------
// Each cell: the MRT roundel (line-colour ring, 捷運) at the left, the
// station name big, and the line name on the line-colour band along the
// bottom. Drawn unlit (MeshBasicMaterial), so the pillar boards read at
// night exactly as in the day.
const CELL_W = 256, CELL_H = 64, COLS = 8;
const FONT = '"Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif';
function makeAtlas(entries, cellW, cellH, cols, draw){
  if (typeof document === 'undefined') return null;
  const rows = Math.ceil(entries.length / cols), cv = document.createElement('canvas');
  cv.width = cellW * cols; cv.height = cellH * rows;
  const g = cv.getContext('2d');
  entries.forEach((e, i) => draw(g, e, (i % cols) * cellW, Math.floor(i / cols) * cellH, cellW, cellH));
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return { tex: t, uv: i => { const x = (i % cols) / cols, y = Math.floor(i / cols), r = cv.height / cellH; return [x, 1 - (y + 1) / r, x + 1 / cols, 1 - y / r]; } };
}
function nameAtlas(entries){
  return makeAtlas(entries, CELL_W, CELL_H, COLS, (g, e, x, y) => {
    const hex = '#' + e.color.toString(16).padStart(6, '0');
    g.fillStyle = '#141a20'; g.fillRect(x, y, CELL_W, CELL_H);
    g.fillStyle = hex; g.fillRect(x, y + CELL_H - 15, CELL_W, 15);
    // roundel
    g.beginPath(); g.arc(x + 25, y + 24, 19, 0, Math.PI * 2); g.fillStyle = hex; g.fill();
    g.beginPath(); g.arc(x + 25, y + 24, 14.5, 0, Math.PI * 2); g.fillStyle = '#ffffff'; g.fill();
    g.fillStyle = '#141a20'; g.font = `bold 11px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('捷運', x + 25, y + 25);
    // station name
    g.textAlign = 'left'; g.fillStyle = '#ffffff';
    let fs = 31; g.font = `bold ${fs}px ${FONT}`;
    while (g.measureText(e.name).width > CELL_W - 58 && fs > 15) { fs -= 2; g.font = `bold ${fs}px ${FONT}`; }
    g.fillText(e.name, x + 50, y + 24);
    // line name on the band
    g.font = `bold 12px ${FONT}`; g.fillStyle = '#ffffff';
    g.fillText(`${e.sys} ${e.line}`, x + 8, y + CELL_H - 7);
  });
}
// ---- wayfinding boards: one atlas of direction / terminus signs ------------
// entries: [{ key, main, sub, bg, fg }] -> { tex, uvOf(key) }
function guideAtlas(entries){
  const idx = new Map(entries.map((e, i) => [e.key, i]));
  const atlas = makeAtlas(entries, 512, 128, 4, (g, e, x, y, w, h) => {
    g.fillStyle = e.bg; g.fillRect(x, y, w, h);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = e.fg;
    let fs = 58; g.font = `bold ${fs}px ${FONT}`;
    while (g.measureText(e.main).width > w - 36 && fs > 24) { fs -= 3; g.font = `bold ${fs}px ${FONT}`; }
    g.fillText(e.main, x + w / 2, y + (e.sub ? 46 : h / 2));
    if (e.sub) { g.font = `bold 30px ${FONT}`; g.globalAlpha = 0.85; g.fillText(e.sub, x + w / 2, y + 96); g.globalAlpha = 1; }
  });
  return atlas && { tex: atlas.tex, uvOf: key => atlas.uv(idx.get(key) ?? 0) };
}
function guideEntries(lines){
  const out = [
    { key: 'toPlatform', main: '往月台', sub: 'To Platform', bg: '#0b5fa5', fg: '#ffffff' },
    { key: 'toExit', main: '往出口', sub: 'Exit', bg: '#15181c', fg: '#ffd21f' },
    { key: 'toConcourse', main: '往大廳', sub: 'Concourse', bg: '#1d2329', fg: '#ffffff' },
    { key: 'escUp', main: '電扶梯 ↑', sub: 'Up', bg: '#1d6e3c', fg: '#ffffff' },
    { key: 'escDown', main: '電扶梯 ↓', sub: 'Down', bg: '#1d6e3c', fg: '#ffffff' },
    { key: 'nextTrain', main: '下一班列車', sub: 'Next train', bg: '#141a20', fg: '#ffffff' },
  ];
  for (const L of lines) {
    const hex = '#' + L.color.toString(16).padStart(6, '0');
    const first = L.stations[0].name, last = L.stations[L.stations.length - 1].name;
    out.push({ key: `terminusPlus|${L.id}`, main: `${L.name} 往${last}`, sub: L.sys, bg: hex, fg: '#ffffff' });
    out.push({ key: `terminusMinus|${L.id}`, main: `${L.name} 往${first}`, sub: L.sys, bg: hex, fg: '#ffffff' });
  }
  return out;
}

const hash = str => { let h = 0; for (const ch of str) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };

// Place a line's trains time-shifted on one train's loop profile, instead
// of the equal-v spacing src/mrtline.js starts with. Equal-v trains at
// the dense spacing the wait target needs (MRT.spacing) platoon: a
// follower catches a dwelling leader, stops on the same point, and the
// pair runs together for ever, doubling the gap behind them. Time-shifted
// trains keep an even headway (loop time / count) at every station.
// Light rail gets a tighter spacing: its average speed is lower, so the
// same metres would mean a longer wait.
export function respawnTrains(line){
  const target = line.light ? 280 : MRT.spacing;
  const count = Math.max(1, Math.round(line.loop / target));
  const dt = 0.2, vs = [], ss = [], ws = [], ats = [];
  const tr = { id: line.id + ':probe', line, v: 0, speed: 0, wait: 0, doors: 0, next: line.stopAfter(0), at: null };
  let t = 0;
  while (t < 20000) {
    vs.push(tr.v); ss.push(tr.speed); ws.push(tr.wait);
    ats.push(tr.at ? line.stops.indexOf(tr.at) : -1);
    const prev = tr.v; line.step(tr, dt); t += dt;
    if (tr.v < prev - line.loop / 2) break;          // wrapped: one full loop
  }
  const T = t, n = vs.length;
  // cap the count so the headway stays over dwell + braking distance of
  // one train length: closer than that, a follower's nose is inside the
  // leader's tail while the leader is still leaving the platform
  const minHeadway = MRT.dwell + Math.sqrt(2 * line.cars * line.carLen / MRT.accel) + 0.5;
  const nTrains = Math.max(1, Math.min(count, Math.floor(T / minHeadway)));
  line.trains = [];
  for (let k = 0; k < nTrains; k++) {
    const at = (k / nTrains) * T, i = Math.min(n - 1, Math.floor(at / dt));
    const train = { id: line.id + ':' + k, line, v: vs[i], speed: ss[i], wait: 0, doors: 0, next: 0, at: null };
    // a sample inside a dwell: stand at that stop with exactly the dwell
    // the probe had left, so the phase (and headway) stays even
    if (ats[i] >= 0) {
      const stop = line.stops[ats[i]];
      train.at = stop; train.v = stop.v >= line.loop ? 0 : stop.v; train.wait = Math.max(0.05, ws[i]);
    }
    train.next = line.stopAfter(train.v);
    line.trains.push(train);
  }
  line.headway = T / nTrains;                          // s between trains, each way
  return line.trains;
}

export class Mrt {
  // groundAt(x,z): the game's ground; cityRect(x,z): where the island tiles
  // draw no viaducts; skipStation(line, st, x, z): stations another system covers
  constructor(data, { groundAt, cityRect = () => false, skipStation = () => false } = {}){
    this.net = new MrtNetwork(data, groundAt);
    for (const L of this.net.lines) {
      respawnTrains(L);
      // line bounding box, for stepping far-away lines at a lower rate
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
      for (let i = 0; i < L.n; i++) { x0 = Math.min(x0, L.x[i]); x1 = Math.max(x1, L.x[i]); z0 = Math.min(z0, L.z[i]); z1 = Math.max(z1, L.z[i]); }
      L._bbox = [x0, x1, z0, z1]; L._acc = 0;
    }
    this.groundAt = groundAt; this.cityRect = cityRect;
    this.group = new THREE.Group(); this.group.name = 'mrt';
    this.ride = null; this.wait = null; this.inTunnel = false;
    // stations, each with its street door
    this.stations = []; this.stationByKey = new Map();
    for (const L of this.net.lines) for (const st of L.stations) {
      const p = L.stationPose(st);
      if (skipStation(L, st, p.x, p.z)) continue;
      const S = { line: L, st, p, built: null, idx: this.stations.length, layout: null, door: null,
        colliderGeo: null, colBody: null, stepLanes: [], waiting: null, waitSince: -1e9 };
      this.stations.push(S); this.stationByKey.set(L.id + '|' + st.name + '|' + st.s, S);
    }
    this.pose = []; this._m = new THREE.Matrix4(); this._n = new THREE.Matrix4();
    this._X = new THREE.Vector3(); this._Y = new THREE.Vector3(); this._Z = new THREE.Vector3();
    this.exchanges = new Map();        // tr.id -> passenger exchange in progress
    this._phys = null;                 // { RAPIER, world } once addColliders is called
  }
  // access layout of a station (src/mrtAccess.js), computed once
  layoutOf(S){
    if (S.layout) return S.layout;
    const { line: L, p } = S;
    p.ground = this.groundAt(p.x, p.z);
    const vi = MRT.gauge / 2 + HW + 0.06, vo = vi + MRT.station.platform;
    S.layout = layoutStation({ kind: p.kind, len: L.cars * L.carLen + 8, vi, vo,
      platformTop: p.y + LIFT - 0.05, groundY: p.ground, light: L.light });
    S.frame = frame(p.x, p.z, p.dx, p.dz);
    return S.layout;
  }
  addTo(scene){
    const lam = () => withFill(new THREE.MeshLambertMaterial({ vertexColors: true }), MRT.fill);
    this.mats = {
      s: lam(), lit: new THREE.MeshBasicMaterial({ vertexColors: true }),
      glass: new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }),
    };
    const atlas = nameAtlas(this.stations.map(s => ({ name: s.st.name, color: s.line.color, line: s.line.name, sys: s.line.sys })));
    this.atlas = atlas;
    if (atlas) this.mats.sign = new THREE.MeshBasicMaterial({ map: atlas.tex, vertexColors: true });
    this.guide = guideAtlas(guideEntries(this.net.lines));
    if (this.guide) this.mats.guide = new THREE.MeshBasicMaterial({ map: this.guide.tex, vertexColors: true });
    this.buildCars(); this.buildTunnelShell(); this.buildCityViaducts();
    // animated escalator steps for every built station near the camera
    this.stepN = 9000;
    this.steps = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.09, 0.4),
      withFill(new THREE.MeshLambertMaterial({ color: 0x3d4249 }), MRT.fill), this.stepN);
    this.steps.count = 0; this.steps.frustumCulled = false;
    this.steps.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.steps.name = 'mrt-esc-steps';
    this.group.add(this.steps);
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
  // a train's passenger load; changed by the exchange plan at each stop
  trainLoad(tr){
    if (tr._occ === undefined) { tr._occ = 0.45 + (hash(tr.id) % 40) / 100; tr._paxSerial = 0; tr._atKey = null; }
    return tr._occ;
  }
  drawCars(cam){
    const counts = [0, 0, 0], col = new THREE.Color(), m = this._m, n = this._n;
    const lm = this._lm || (this._lm = new THREE.Matrix4()), lp = this._lp || (this._lp = new THREE.Vector3());
    let nl = 0; this.pax.begin();
    const R = this.ride;
    // underground (riding, or standing in a station hall): tunnel trains near
    // the camera are drawn, so a train can be seen arriving at the platform
    const underView = this.inTunnel || cam.y < this.groundAt(cam.x, cam.z) - 2;
    for (const L of this.net.lines) {
      col.setHex(L.color);
      const zs = (L.carLen - 0.4) / TRAIN.body, half = L.cars * L.carLen / 2 + 60;
      for (const tr of L.trains) {
        const ridden = R && R.tr === tr;
        // a train far outside draw range is only rechecked when it could
        // have closed the gap (capped, so a teleport still catches up)
        if (!ridden && tr._skipUntil && this.net.t < tr._skipUntil) continue;
        const [sc] = L.sDir(tr.v), mid = L.at(sc, 0, this._mid || (this._mid = {}));
        const dd = (mid.x - cam.x) ** 2 + (mid.z - cam.z) ** 2;
        if (!ridden && dd > (MRT.drawWithin + half) ** 2) {
          tr._skipUntil = this.net.t + Math.min(2, (Math.sqrt(dd) - MRT.drawWithin - half) / 80);
          continue;
        }
        tr._skipUntil = 0;
        // in a tunnel: only drawn while riding or watching from a platform
        if (!ridden && mid.tunnel && !(underView && dd < 520 * 520)) continue;
        const poses = L.carPoses(tr, tr._poses || (tr._poses = []));
        const close = dd < 330 * 330;   // passengers/door leaves only this close (dense headway: more trains in range)
        const occ = this.trainLoad(tr);
        for (let k = 0; k < poses.length; k++) {
          const c = poses[k], type = k === 0 ? 0 : k === poses.length - 1 ? 2 : 1, set = this.carSets[type];
          if (counts[type] >= set.n) continue;
          this.carMatrix(L, c, true, m);
          const idx = counts[type]++;
          for (const mesh of set.list) { mesh.setMatrixAt(idx, m); if (mesh.instanceColor) mesh.setColorAt(idx, col); }
          if (!close && !ridden) continue;
          this.carMatrix(L, c, false, n);
          // passengers: how many ride this car follows the train's load,
          // which the exchange at the last stop set (light rail: half)
          const key = tr.id + ':' + k + ':' + tr._paxSerial;
          let lay = this.paxLayouts.get(key);
          if (!lay) {
            const f = (L.light ? 0.5 : 1) * Math.min(1.35, occ / 0.62);
            lay = carLayout(hash(key), type === 0 ? 1 : type === 2 ? -1 : 0, zs,
              Math.round(MRT.passengers.seated * f), Math.round(MRT.passengers.standing * f));
            if (this.paxLayouts.size > 4000) this.paxLayouts.clear();
            this.paxLayouts.set(key, lay);
          }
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
    this.drawCrowd(cam);
    this.pax.end();
    this.carCount = counts[0] + counts[1] + counts[2];
  }
  // ---- passengers at stations --------------------------------------------------
  // watch every train arrive and leave: on arrival plan the exchange (and
  // start the walking figures if the station is near), on departure apply
  // the new load to the cars and let the platform crowd build up again
  pollPax(cam){
    for (const L of this.net.lines) for (const tr of L.trains) {
      this.trainLoad(tr);
      const key = tr.at ? tr.at.st.name + '|' + tr.at.v : null;
      if (key === tr._atKey) continue;
      const was = tr._atKey; tr._atKey = key;
      if (key) {
        const plan = exchangePlan(hash(tr.id) + tr._paxSerial * 977, tr._occ, !!tr.at.end, L.cars, L.light);
        tr._pending = plan;
        const S = this.stationByKey.get(L.id + '|' + tr.at.st.name + '|' + tr.at.st.s);
        if (S && Math.hypot(S.p.x - cam.x, S.p.z - cam.z) < 700) this.startExchange(S, tr, plan);
      } else if (was) {
        if (tr._pending) tr._occ = tr._pending.occupancyAfter;
        tr._pending = null; tr._paxSerial++;
        this.exchanges.delete(tr.id);
        const [name] = was.split('|');
        const S = this.stations.find(s => s.line === L && s.st.name === name);
        if (S) S.waitSince = this.net.t;
      }
    }
  }
  waitingSpots(S){
    if (S.waiting) return S.waiting;
    const L = this.layoutOf(S), out = [];
    let h = hash(S.line.id + S.st.name);
    const rnd = () => ((h = (h * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (const side of [1, -1]) for (let i = 0; i < 10; i++) {
      const u = L.u0 + 6 + rnd() * (L.len - 12);
      const bank = side > 0 ? L.bankPlus : L.bankMinus;
      // keep waiting spots off the escalator shaft: use the edge walkway there
      const v = bank && u > bank.u0 - 1 && u < bank.u1 + 1 ? side * (L.vi + 0.55) : side * (L.vi + 1.35 + rnd() * 0.9);
      out.push({ side, u, v, kind: Math.floor(rnd() * 4), top: Math.floor(rnd() * 10), yaw: rnd() * Math.PI * 2 });
    }
    S.waiting = out; return out;
  }
  startExchange(S, tr, plan){
    const L = this.layoutOf(S), line = S.line;
    const dir = tr.v < line.H ? 1 : -1, side = dir;
    const zs = (line.carLen - 0.4) / TRAIN.body;
    const doors = doorUs(line.cars, line.carLen, zs, dir, TRAIN.doors);
    const spots = this.waitingSpots(S).filter(w => w.side === side);
    const bank = side > 0 ? L.bankPlus : L.bankMinus;
    const exitPath = doorU => {
      if (L.kind === 'ground') {
        const ramp = side > 0 ? L.rampPlus : L.rampMinus;
        return [[doorU, side * (L.vi + 1.6), L.platformTop], [L.u1 - 1.5, side * (L.vi + 1.7), L.platformTop],
          [ramp.u1 - 0.5, side * (L.vi + 1.7), L.groundY], [L.door.u, L.door.v, L.groundY]];
      }
      const lane = bank.lanes.find(l => l.dir === -1) || bank.lanes[0], lv = (lane.v0 + lane.v1) / 2;
      return [[doorU, side * (L.vi + 0.8), L.platformTop], [bank.u1 + 1.8, side * (L.vi + 1.2), L.platformTop],
        [bank.u1 - 0.4, lv, bankY(bank, bank.u1 - 0.4)], [bank.u0 + 0.4, lv, bankY(bank, bank.u0 + 0.4)],
        [bank.u0 - 2.2, lv, L.concY]];
    };
    const agents = [];
    let h = hash(tr.id + ':' + tr._paxSerial);
    const rnd = () => ((h = (h * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < plan.alightAgents; i++) {
      const d = doors[Math.floor(rnd() * doors.length)];
      agents.push({ path: [[d.u, side * (L.vi - 1.0), L.platformTop], ...exitPath(d.u)],
        delay: rnd() * 2.2, kind: Math.floor(rnd() * 4), top: Math.floor(rnd() * 10), board: false });
    }
    for (let i = 0; i < plan.boardAgents; i++) {
      const spot = spots[i % spots.length];
      let d = doors[0], bd = 1e9;
      for (const q of doors) { const dd = Math.abs(q.u - spot.u); if (dd < bd) { bd = dd; d = q; } }
      agents.push({ path: [[spot.u, spot.v, L.platformTop], [d.u, side * (L.vi + 0.85), L.platformTop],
          [d.u, side * (L.vi - 1.0), L.platformTop]],
        delay: 1.2 + rnd() * 3.2, kind: spot.kind, top: spot.top, board: true, spotIdx: i % spots.length });
    }
    for (const a of agents) {
      a.segs = []; a.total = 0;
      for (let i = 0; i + 1 < a.path.length; i++) {
        const d = Math.hypot(a.path[i + 1][0] - a.path[i][0], a.path[i + 1][1] - a.path[i][1]);
        a.segs.push(d); a.total += d;
      }
    }
    this.exchanges.set(tr.id, { S, tr, side, agents, t0: this.net.t, boardCount: plan.boardAgents });
  }
  // waiting crowds on built platforms near the camera, plus the figures
  // walking through the doors of a dwelling train (inside pax begin/end)
  drawCrowd(cam){
    const m = this._cm || (this._cm = new THREE.Matrix4());
    const put = (S, u, v, y, yaw, kind, top) => {
      const p = S.p, l = Math.hypot(p.dx, p.dz) || 1, dx = p.dx / l, dz = p.dz / l;
      m.makeRotationY(yaw); m.setPosition(p.x + dx * u - dz * v, y, p.z + dz * u + dx * v);
      this.pax.addOne(m, kind, top);
    };
    const boarding = new Map();       // S -> Set of waiting-spot indices now boarding
    for (const ex of this.exchanges.values()) {
      const S = ex.S, L = this.layoutOf(S), p = S.p;
      const l = Math.hypot(p.dx, p.dz) || 1, dx = p.dx / l, dz = p.dz / l;
      const t = this.net.t - ex.t0;
      for (const a of ex.agents) {
        let dist = (t - a.delay) * 1.25;
        if (dist < 0) { if (!a.board) continue; dist = 0; }        // boarders wait at their spot
        if (dist >= a.total) continue;                              // arrived: gone (in the car / down the escalator)
        let i = 0;
        while (i < a.segs.length - 1 && dist > a.segs[i]) { dist -= a.segs[i]; i++; }
        const A = a.path[i], B = a.path[i + 1], f = a.segs[i] > 0 ? dist / a.segs[i] : 0;
        const u = A[0] + (B[0] - A[0]) * f, v = A[1] + (B[1] - A[1]) * f, y = A[2] + (B[2] - A[2]) * f;
        const du = B[0] - A[0], dv = B[1] - A[1];
        const yaw = (du || dv) ? Math.atan2(dx * du - dz * dv, dz * du + dx * dv) : 0;
        const bob = dist > 0 ? Math.abs(Math.sin((t - a.delay) * 7)) * 0.035 : 0;
        put(S, u, v, y + bob, yaw, a.kind, a.top);
        if (a.board) { if (!boarding.has(S)) boarding.set(S, new Set()); boarding.get(S).add(a.spotIdx + ':' + ex.side); }
      }
    }
    for (const S of this.stations) {
      if (!S.built || Math.hypot(S.p.x - cam.x, S.p.z - cam.z) > 430) continue;
      const L = this.layoutOf(S), spots = this.waitingSpots(S);
      // the crowd builds back up over about half a minute after a departure
      const grown = Math.min(10, 3 + Math.floor((this.net.t - S.waitSince) / 4));
      const gone = boarding.get(S);
      const perSide = { 1: 0, '-1': 0 };
      spots.forEach((w, i) => {
        const idx = perSide[w.side]++;
        if (idx >= grown) return;
        if (gone && gone.has(idx + ':' + w.side)) return;          // already walking to the train
        put(S, w.u, w.v, L.platformTop, w.yaw, w.kind, w.top);
      });
    }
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
  // one bank of escalators / stairs / a ramp: truss, lane surfaces (the
  // escalator lanes get an inclined collider under the animated steps),
  // balustrades with handrails, comb plates; esc lanes are registered for
  // the step animation
  buildBank(G, S, F, bank, k, { canopy = false } = {}){
    const L = S.layout;
    for (const seg of bank.segs) {
      // truss under the lanes and its side skirts
      G.quad(k, F(seg.u0, bank.v0, seg.y0 - 0.14), F(seg.u1, bank.v0, seg.y1 - 0.14),
        F(seg.u1, bank.v1, seg.y1 - 0.14), F(seg.u0, bank.v1, seg.y0 - 0.14), COL.dark, null, false);
      for (const v of [bank.v0, bank.v1])
        G.quad(k, F(seg.u0, v, seg.y0 - 1.0), F(seg.u1, v, seg.y1 - 1.0), F(seg.u1, v, seg.y1 - 0.1), F(seg.u0, v, seg.y0 - 0.1), COL.steel, null, false);
    }
    for (const lane of bank.lanes) {
      if (lane.type === 'stair') {
        for (const seg of bank.segs) {
          const n = Math.max(1, Math.round(Math.abs(seg.y1 - seg.y0) / 0.17)), run = (seg.u1 - seg.u0) / n;
          for (let i = 0; i < n; i++) {
            const y = seg.y0 + (seg.y1 - seg.y0) * (i + 0.5) / n;
            lbox(G, k, F, seg.u0 + i * run, seg.u0 + (i + 1) * run, lane.v0, lane.v1, y - 0.3, y + 0.02, COL.tile, false, { bottom: true });
          }
        }
        // inclined collider along the step middles
        for (const seg of bank.segs)
          G.quad(k, F(seg.u0, lane.v0, seg.y0 + 0.02), F(seg.u1, lane.v0, seg.y1 + 0.02),
            F(seg.u1, lane.v1, seg.y1 + 0.02), F(seg.u0, lane.v1, seg.y0 + 0.02), COL.tile, null, true);
      } else {
        // escalator / ramp lane surface: dark, solid, steps run on top of it
        for (const seg of bank.segs)
          G.quad(k, F(seg.u0, lane.v0, seg.y0 - 0.05), F(seg.u1, lane.v0, seg.y1 - 0.05),
            F(seg.u1, lane.v1, seg.y1 - 0.05), F(seg.u0, lane.v1, seg.y0 - 0.05), COL.escStep, null, true);
        if (lane.type === 'esc') S.stepLanes.push({ bank, lane });
        if (lane.type === 'ramp')      // yellow edge lines on a ramp
          for (const v of [lane.v0 + 0.12, lane.v1 - 0.12]) for (const seg of bank.segs)
            G.quad(k, F(seg.u0, v - 0.05, seg.y0 - 0.04), F(seg.u1, v - 0.05, seg.y1 - 0.04),
              F(seg.u1, v + 0.05, seg.y1 - 0.04), F(seg.u0, v + 0.05, seg.y0 - 0.04), COL.edge, null, false);
      }
      // comb plates where the lane meets the floors
      for (const [u, y] of [[bank.u0 - 0.25, bank.y0], [bank.u1 + 0.25, bank.y1]])
        lbox(G, k, F, u - 0.28, u + 0.28, lane.v0, lane.v1, y - 0.02, y + 0.015, COL.edge, false, { bottom: true });
    }
    // balustrades at the lane boundaries and outer edges: solid side panel,
    // glass above it on the outer edges, a dark handrail on top
    const bounds = [...new Set([bank.v0, ...bank.lanes.flatMap(l => [l.v0, l.v1]), bank.v1])].sort((a, b) => a - b);
    for (const v of bounds) {
      const outer = v === bank.v0 || v === bank.v1;
      for (const seg0 of bank.segs) {
        // inner balustrades stop short of the landings so walkers can turn
        // on and off the lanes without catching the panel ends
        const seg = outer ? seg0 : { u0: Math.max(seg0.u0, bank.u0 + 0.7), u1: Math.min(seg0.u1, bank.u1 - 0.7),
          y0: bankY(bank, Math.max(seg0.u0, bank.u0 + 0.7)), y1: bankY(bank, Math.min(seg0.u1, bank.u1 - 0.7)) };
        if (seg.u1 - seg.u0 < 0.05) continue;
        for (const flip of [0, 1]) {
          const a = F(seg.u0, v, seg.y0 - 0.05), b = F(seg.u1, v, seg.y1 - 0.05),
                c = F(seg.u1, v, seg.y1 + 0.92), d = F(seg.u0, v, seg.y0 + 0.92);
          if (flip) G.quad(k, b, a, d, c, COL.escSide, null, !flip);
          else G.quad(k, a, b, c, d, COL.escSide, null, true);
        }
        G.quad(k, F(seg.u0, v - 0.05, seg.y0 + 0.96), F(seg.u1, v - 0.05, seg.y1 + 0.96),
          F(seg.u1, v + 0.05, seg.y1 + 0.96), F(seg.u0, v + 0.05, seg.y0 + 0.96), COL.dark, null, false);
        if (outer) G.quad('glass', F(seg.u0, v, seg.y0 + 0.92), F(seg.u1, v, seg.y1 + 0.92),
          F(seg.u1, v, seg.y1 + 1.35), F(seg.u0, v, seg.y0 + 1.35), COL.glass, null, false);
      }
    }
    if (canopy) {
      const yTop = Math.max(bank.y0, bank.y1) + 3.3;
      lbox(G, 's', F, bank.u0 - 0.6, bank.u1 + 0.6, bank.v0 - 0.5, bank.v1 + 0.5, yTop, yTop + 0.25, COL.roof, false, {}, true);
      for (const u of [bank.u0, (bank.u0 + bank.u1) / 2, bank.u1]) for (const v of [bank.v0 - 0.3, bank.v1 + 0.3])
        lbox(G, 's', F, u - 0.12, u + 0.12, v - 0.12, v + 0.12, Math.min(bank.y0, bank.y1) - 0.5, yTop, COL.steel, false, { top: true, bottom: true });
    }
    // support posts under an outdoor bank whose underside is off the ground
    if (L.kind !== 'underground') {
      for (const u of [bank.u0 + 1, (bank.u0 + bank.u1) / 2, bank.u1 - 1]) {
        const y = bankY(bank, u);
        if (y - L.groundY > 2.2) for (const v of [bank.v0 + 0.4, bank.v1 - 0.4])
          lbox(G, 's', F, u - 0.35, u + 0.35, v - 0.35, v + 0.35, L.groundY - 0.5, y - 0.9, COL.concrete, false, { top: true, bottom: true });
      }
    }
  }
  buildStation(S){
    const { line, p } = S, L = this.layoutOf(S), G = new Geo(), F = S.frame;
    const top = L.platformTop, len = L.len, u0 = L.u0, u1 = L.u1, vi = L.vi, vo = L.vo, g0 = L.groundY;
    const k = p.kind === 'underground' ? 'lit' : 's';       // interior material
    const lineCol = (() => { _c.setHex(line.color); return [_c.r, _c.g, _c.b]; })();
    S.stepLanes = []; S.signCount = 0; S.etaBoards = [];
    if (S.etaTex) { S.etaTex.dispose(); S.etaTex = null; S.etaCanvas = null; S.etaMat = null; S.etaText = ''; }
    const uv = this.atlas ? this.atlas.uv(S.idx) : [0, 0, 1, 1];
    // a board of material part k with atlas uv, facing direction n
    // (+1: towards +v), centred at (u,v), bottom y. Geometry is emitted
    // even without a canvas (node tests count it via S.signCount); the
    // mesh is only made when the material exists.
    const boardK = (k, rect, u, v, y, n, w = 3.2, h = 0.8) => {
      const [a, b, c, d] = rect, q = [F(u - n * w / 2, v, y), F(u + n * w / 2, v, y), F(u + n * w / 2, v, y + h), F(u - n * w / 2, v, y + h)];
      G.quad(k, ...q, [1, 1, 1], [a, b, c, b, c, d, a, d]); S.signCount++;
    };
    const boardUK = (k, rect, u, v, y, n, w = 3.2, h = 0.8) => {     // facing along u
      const [a, b, c, d] = rect, q = [F(u, v + n * w / 2, y), F(u, v - n * w / 2, y), F(u, v - n * w / 2, y + h), F(u, v + n * w / 2, y + h)];
      G.quad(k, ...q, [1, 1, 1], [a, b, c, b, c, d, a, d]); S.signCount++;
    };
    const board = (u, v, y, n, w, h) => boardK('sign', uv, u, v, y, n, w, h);
    const boardU = (u, v, y, n, w, h) => boardUK('sign', uv, u, v, y, n, w, h);
    // one sign of the signage plan (src/mrtAccess.js signagePlan)
    const planSign = s => {
      if (s.kind === 'eta') { etaBoard(s); return; }
      const isName = s.kind === 'station';
      const k = isName ? 'sign' : 'guide';
      const rect = isName ? uv : (this.guide ? this.guide.uvOf(s.kind.startsWith('terminus') ? `${s.kind}|${line.id}` : s.kind) : [0, 0, 1, 1]);
      const off = isName ? 0.17 : 0;         // pillar boards sit on their backing boxes
      if (s.face === '+v') boardK(k, rect, s.u, s.v + off, s.y, 1, s.w, s.h);
      else if (s.face === '-v') boardK(k, rect, s.u, s.v - off, s.y, -1, s.w, s.h);
      else if (s.face === '+u') boardUK(k, rect, s.u + off, s.v, s.y, 1, s.w, s.h);
      else boardUK(k, rect, s.u - off, s.v, s.y, -1, s.w, s.h);
    };
    // a live next-train board: one shared canvas per station, redrawn in
    // update() while the camera is near (see drawEta). Without a canvas
    // (node) the position is only counted.
    const etaBoard = s => {
      S.signCount++;
      if (typeof document === 'undefined') return;
      if (!S.etaCanvas) {
        S.etaCanvas = document.createElement('canvas'); S.etaCanvas.width = 512; S.etaCanvas.height = 128;
        S.etaTex = new THREE.CanvasTexture(S.etaCanvas); S.etaTex.colorSpace = THREE.SRGBColorSpace;
        S.etaMat = new THREE.MeshBasicMaterial({ map: S.etaTex });
        S.etaText = '';
      }
      const { u, v, y, w, h } = s, n = s.face === '+u' ? 1 : -1;
      const q = [F(u, v + n * w / 2, y), F(u, v - n * w / 2, y), F(u, v - n * w / 2, y + h), F(u, v + n * w / 2, y + h)];
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(q.flat(), 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
      g.setIndex([0, 1, 2, 0, 2, 3]); g.computeVertexNormals();
      const m = new THREE.Mesh(g, S.etaMat); m.name = 'mrt-eta'; m.userData.etaTex = S.etaTex;
      S.etaBoards.push(m);
      // dark backing so the board reads from behind as a box, not a sheet;
      // street boards stand on a post, platform boards hang on rods
      lbox(G, 's', F, u - 0.07, u + 0.07, v - w / 2, v + w / 2, y - 0.05, y + h + 0.05, COL.dark, false, { bottom: true });
      if (y - g0 < 2.2) lbox(G, 's', F, u - 0.06, u + 0.06, v - 0.06, v + 0.06, g0, y, COL.steel, false, { top: true, bottom: true }, true);
      else for (const dv of [-w / 2 + 0.25, w / 2 - 0.25])
        lbox(G, 's', F, u - 0.03, u + 0.03, v + dv - 0.03, v + dv + 0.03, y + h, y + h + 1.7, COL.steel, false, { top: true, bottom: true });
    };
    // the street furniture of the entrance: sign pillar, ground guide,
    // lamp posts. Merged into the station geometry, so it streams with
    // the station and costs no extra draw calls.
    const entranceFurniture = () => {
      const P = L.pillar, by = g0 + MRT.sign.pillarBoardY, bh = MRT.sign.pillarBoardH, bw = MRT.sign.pillarBoardW;
      lbox(G, 's', F, P.u - 0.55, P.u + 0.55, P.v - 0.55, P.v + 0.55, g0 - 0.1, g0 + 0.35, COL.slab, false, {}, true);
      lbox(G, 's', F, P.u - 0.15, P.u + 0.15, P.v - 0.15, P.v + 0.15, g0, by + bh, COL.steel, false, { top: true, bottom: true }, true);
      // line-colour collar and lit strip under the boards (night marker)
      lbox(G, 's', F, P.u - 0.24, P.u + 0.24, P.v - 0.24, P.v + 0.24, g0 + 2.1, g0 + 2.75, lineCol, false, { bottom: true });
      const glow = lineCol.map(c => Math.min(2.4, c * 2.2 + 0.25));
      lbox(G, 'lit', F, P.u - bw / 2, P.u + bw / 2, P.v - 0.2, P.v + 0.2, by - 0.14, by - 0.02, glow, false, { top: true });
      lbox(G, 'lit', F, P.u - 0.2, P.u + 0.2, P.v - bw / 2, P.v + bw / 2, by - 0.14, by - 0.02, glow, false, { top: true });
      // board backings (the four name boards of the plan sit on these)
      lbox(G, 's', F, P.u - bw / 2, P.u + bw / 2, P.v - 0.16, P.v + 0.16, by, by + bh, COL.dark, false, { bottom: true });
      lbox(G, 's', F, P.u - 0.16, P.u + 0.16, P.v - bw / 2, P.v + bw / 2, by, by + bh, COL.dark, false, { bottom: true });
      // line-colour ground guide with white chevrons pointing in
      const gy = g0 + MRT.sign.guideY;
      for (const r of L.guide) {
        G.quad('lit', F(r.u0, r.v0, gy), F(r.u0, r.v1, gy), F(r.u1, r.v1, gy), F(r.u1, r.v0, gy),
          lineCol.map(c => Math.min(1.6, c * 1.35 + 0.12)), null, false);
        const alongU = (r.u1 - r.u0) >= (r.v1 - r.v0);
        const n = Math.max(1, Math.floor((alongU ? r.u1 - r.u0 : r.v1 - r.v0) / 3.2));
        for (let i = 0; i < n; i++) {
          const f = (i + 0.5) / n;
          // chevron: two bars meeting at a point towards the entrance
          // (+u on a u-strip, -v on the ground-station turn strip)
          const cu = alongU ? r.u0 + (r.u1 - r.u0) * f : (r.u0 + r.u1) / 2;
          const cv = alongU ? (r.v0 + r.v1) / 2 : r.v0 + (r.v1 - r.v0) * f;
          const tip = alongU ? [cu + 0.55, cv] : [cu, cv - 0.55];
          const back = alongU ? [[cu - 0.35, cv - 0.5], [cu - 0.35, cv + 0.5]] : [[cu - 0.5, cv + 0.35], [cu + 0.5, cv + 0.35]];
          for (const b of back) {
            const q = [F(b[0], b[1] - 0.13, gy + 0.012), F(tip[0], tip[1] - 0.13, gy + 0.012),
              F(tip[0], tip[1] + 0.13, gy + 0.012), F(b[0], b[1] + 0.13, gy + 0.012)];
            G.quad('lit', ...q, [1.5, 1.5, 1.45], null, false);
            G.quad('lit', q[3], q[2], q[1], q[0], [1.5, 1.5, 1.45], null, false);
          }
        }
      }
    };
    const lampPost = (u, v) => {
      lbox(G, 's', F, u - 0.07, u + 0.07, v - 0.07, v + 0.07, g0, g0 + 3.3, COL.steel, false, { top: true, bottom: true }, true);
      lbox(G, 'lit', F, u - 0.32, u + 0.32, v - 0.14, v + 0.14, g0 + 3.3, g0 + 3.48, COL.lamp, false, { bottom: true });
      lbox(G, 's', F, u - 0.38, u + 0.38, v - 0.2, v + 0.2, g0 + 3.48, g0 + 3.58, COL.dark, false, { bottom: true });
    };
    // platform screen doors / edge railing with gaps at the train doors, and
    // an invisible guard wall the whole length so nobody falls on the track
    // (boarding is E in front of an open door, see boardableAt)
    const zs = (line.carLen - 0.4) / TRAIN.body;
    const edgeGuard = side => {
      const v = side * (vi + 0.06), doors = doorUs(line.cars, line.carLen, zs, side, TRAIN.doors);
      wallU(G, F, u0, u1, v, top - 0.2, top + 2.3);
      const gaps = doors.map(d => [d.u - 0.85, d.u + 0.85]).sort((a, b) => a[0] - b[0]);
      const panels = []; let a = u0;
      for (const [g0d, g1d] of gaps) { if (g0d > a) panels.push([a, g0d]); a = Math.max(a, g1d); }
      if (a < u1) panels.push([a, u1]);
      if (p.kind === 'ground') {
        for (const [a2, b2] of panels) {
          lbox(G, k, F, a2, b2, v - 0.04, v + 0.04, top + 1.02, top + 1.12, COL.steel, false, { bottom: true });
          for (let u = a2; u <= b2; u += 2.4) lbox(G, k, F, u - 0.05, u + 0.05, v - 0.05, v + 0.05, top, top + 1.05, COL.steel, false, { bottom: true });
        }
      } else {
        for (const [a2, b2] of panels) {
          lbox(G, 'glass', F, a2, b2, v - 0.03, v + 0.03, top + 0.15, top + 1.55, COL.glass, false, { bottom: true, top: true });
          lbox(G, k, F, a2, b2, v - 0.06, v + 0.06, top, top + 0.15, COL.steel, false, { bottom: true });
          for (let u = a2; u <= b2 + 0.1; u += 2.2) lbox(G, k, F, u - 0.06, u + 0.06, v - 0.07, v + 0.07, top, top + 1.85, COL.steel, false, { bottom: true });
        }
        lbox(G, k, F, u0, u1, v - 0.08, v + 0.08, top + 1.85, top + 2.1, lineCol, false, { bottom: true });
      }
    };
    const platforms = () => {
      for (const side of [1, -1]) {
        const a = side > 0 ? vi : -vo, b = side > 0 ? vo : -vi;
        const bank = side > 0 ? L.bankPlus : L.bankMinus;
        if (bank) {
          // slab with the escalator shaft cut out of it (walkway strip stays)
          floorSlab(G, k, F, { u0, u1, v0: a, v1: b }, [{ u0: bank.u0, u1: bank.u1, v0: bank.v0, v1: bank.v1 }], top, 1.2, COL.floor);
          // railing along the shaft opening on the platform
          const rv = side > 0 ? bank.v0 : bank.v1;
          wallU(G, F, bank.u0, bank.u1 - 1.4, rv, top, top + 1.6);
          lbox(G, 'glass', F, bank.u0, bank.u1 - 1.4, rv - 0.03, rv + 0.03, top + 0.1, top + 1.05, COL.glass, false, { bottom: true, top: true });
          lbox(G, k, F, bank.u0, bank.u1 - 1.4, rv - 0.05, rv + 0.05, top + 1.05, top + 1.14, COL.steel, false, { bottom: true });
        } else lbox(G, k, F, u0, u1, a, b, top - 1.2, top, COL.floor, false, {}, true);
        const e0 = side > 0 ? vi : -vi - 0.45, e1 = side > 0 ? vi + 0.45 : -vi;
        lbox(G, k, F, u0, u1, e0, e1, top, top + 0.01, COL.edge, false, { bottom: true });
        for (let u = u0 + 12; u < u1 - 6; u += 30) board(u, side * (vi + 0.6), top + 2.4, -side);
        edgeGuard(side);
        // benches against the outer wall, clear of the escalator bank
        for (const u of [u0 + len * 0.22, 0, u1 - len * 0.22]) {
          if (bank && u > bank.u0 - 3 && u < bank.u1 + 3) continue;
          lbox(G, k, F, u - 1.1, u + 1.1, side > 0 ? vo - 0.75 : -vo + 0.25, side > 0 ? vo - 0.25 : -vo + 0.75, top, top + 0.45, COL.bench, false, { bottom: true }, true);
        }
        // outer wall / railing and the platform end fences
        const w0 = side > 0 ? vo - 0.15 : -vo, w1 = side > 0 ? vo : -vo + 0.15;
        if (p.kind === 'underground') {
          wallU(G, F, u0, u1, side * vo, top, top + 4.5);
        } else if (line.light && p.kind === 'ground') {
          lbox(G, k, F, u0, u1, w0, w1, top + 0.95, top + 1.05, COL.steel, false, { bottom: true });
          wallU(G, F, u0, u1, side * (vo - 0.07), top, top + 1.4);
          for (let u = u0; u <= u1; u += 3) lbox(G, k, F, u - 0.05, u + 0.05, w0, w1, top, top + 1.0, COL.steel, false, { bottom: true });
        } else {
          lbox(G, k, F, u0, u1, w0, w1, top, top + 1.0, COL.slab, false, { bottom: true }, true);
          lbox(G, 'glass', F, u0, u1, w0 + 0.05, w1 - 0.05, top + 1.0, top + MRT.station.roof - 0.2, COL.glass, false, { bottom: true, top: true });
          wallU(G, F, u0, u1, side * (vo - 0.07), top, top + MRT.station.roof);
          for (let u = u0; u <= u1 + 0.1; u += 10) lbox(G, k, F, u - 0.15, u + 0.15, w0, w1, top, top + MRT.station.roof, COL.steel, false, { bottom: true });
        }
        // end fence at -u always; at +u except where a ground ramp leaves
        wallV(G, F, u0 + 0.1, a, b, top, top + 2.2);
        lbox(G, 'glass', F, u0, u0 + 0.12, a, b, top + 0.1, top + 1.6, COL.glass, false, { bottom: true, top: true });
        if (p.kind !== 'ground') {
          wallV(G, F, u1 - 0.1, a, b, top, top + 2.2);
          lbox(G, 'glass', F, u1 - 0.12, u1, a, b, top + 0.1, top + 1.6, COL.glass, false, { bottom: true, top: true });
        }
      }
      if (p.kind !== 'underground')
        lbox(G, 's', F, u0 - 1, u1 + 1, -vo - 0.8, vo + 0.8, top + MRT.station.roof, top + MRT.station.roof + 0.35, COL.roof, false, {}, true);
    };
    // fare gates across the concourse landing, with a gap on the walking line
    const gates = () => {
      const e = L.entrance, gu = e.u1 + 1.1, evc = (e.v0 + e.v1) / 2;
      for (let v = vo + 0.7; v < e.v1 + 0.2; v += 1.15) {
        if (Math.abs(v - evc) < 0.85) continue;
        lbox(G, k, F, gu - 0.75, gu + 0.75, v - 0.14, v + 0.14, L.concY, L.concY + 1.0, COL.gate, false, { bottom: true }, true);
        lbox(G, k, F, gu - 0.6, gu - 0.42, v - 0.08, v + 0.08, L.concY + 1.0, L.concY + 1.03, COL.gateTop, false, { bottom: true });
      }
    };
    // concourse (elevated: open slab with railings; underground: a hall)
    const concourse = () => {
      const c = L.concourse, land = L.concLanding, cy = L.concY;
      const holes = p.kind === 'underground'
        ? [{ u0: L.bankPlus.u0, u1: L.bankPlus.u1, v0: L.bankPlus.v0, v1: L.bankPlus.v1 },
           { u0: L.bankMinus.u0, u1: L.bankMinus.u1, v0: L.bankMinus.v0, v1: L.bankMinus.v1 }] : [];
      floorSlab(G, k, F, c, holes, cy, 0.55, COL.floor);
      floorSlab(G, k, F, land, [], cy, 0.55, COL.floor);
      if (p.kind === 'underground') {
        const ceil = cy + 3.4;
        lbox(G, k, F, c.u0, c.u1, c.v0, c.v1, ceil, ceil + 0.3, COL.tile, false, {}, true);
        lbox(G, k, F, land.u0, land.u1, land.v0, land.v1, ceil, ceil + 0.3, COL.tile, false, {}, true);
        // walls: ends, the -v side, the +v side with the landing opening,
        // and round the landing strip (the entrance shaft side is walled
        // with the bank below)
        const wall = (u0w, u1w, v0w, v1w) => lbox(G, k, F, u0w, u1w, v0w, v1w, cy - 0.55, ceil, COL.wall, false, {}, true);
        wall(c.u0 - 0.3, c.u0, c.v0 - 0.3, c.v1 + 0.3); wall(c.u1, c.u1 + 0.3, c.v0 - 0.3, c.v1 + 0.3);
        wall(c.u0, c.u1, c.v0 - 0.3, c.v0);
        wall(c.u0, land.u0, c.v1, c.v1 + 0.3); wall(land.u1, c.u1, c.v1, c.v1 + 0.3);
        wall(land.u1, land.u1 + 0.3, land.v0, land.v1 + 0.3);
        wall(land.u0, land.u1, land.v1, land.v1 + 0.3);
        // railing round the platform-bank holes in the concourse floor
        for (const bank of [L.bankPlus, L.bankMinus]) {
          const rv = bank.v0 < 0 ? bank.v1 : bank.v0;      // the edge facing the hall centre
          wallU(G, F, bank.u0 + 1.4, bank.u1, rv, cy, cy + 1.6);
          wallV(G, F, bank.u1, bank.v0, bank.v1, cy, cy + 1.6);
          lbox(G, 'glass', F, bank.u0 + 1.4, bank.u1, rv - 0.03, rv + 0.03, cy + 0.1, cy + 1.05, COL.glass, false, { bottom: true, top: true });
          lbox(G, k, F, bank.u0 + 1.4, bank.u1, rv - 0.05, rv + 0.05, cy + 1.05, cy + 1.14, COL.steel, false, { bottom: true });
        }
        for (let u = c.u0 + 4; u < c.u1; u += 8)
          lbox(G, k, F, u, u + 3.2, -0.4, 0.4, ceil - 0.12, ceil - 0.02, COL.lamp, false, { top: true });
        board((c.u0 + c.u1) / 2, -vo + 0.35, cy + 1.7, 1, 3.6, 0.9);
        boardU(c.u0 + 0.35, 0, cy + 1.7, 1, 3.6, 0.9);
      } else {
        // railing round the slab, open where the entrance landing joins
        const rail = (u0r, u1r, v) => {
          if (u1r - u0r < 0.2) return;
          wallU(G, F, u0r, u1r, v, cy, cy + 1.5);
          lbox(G, 'glass', F, u0r, u1r, v - 0.03, v + 0.03, cy + 0.1, cy + 1.05, COL.glass, false, { bottom: true, top: true });
          lbox(G, k, F, u0r, u1r, v - 0.05, v + 0.05, cy + 1.05, cy + 1.14, COL.steel, false, { bottom: true });
        };
        rail(c.u0, c.u1, c.v0 + 0.07);
        rail(c.u0, land.u0, c.v1 - 0.07); rail(land.u1, c.u1, c.v1 - 0.07);
        rail(land.u0, land.u1, land.v1 - 0.07);
        for (const [uu, vv] of [[c.u0 + 0.07, c.v0], [c.u1 - 0.07, c.v0], [land.u1 - 0.07, land.v0]])
          wallV(G, F, uu, vv, vv === c.v0 ? c.v1 : land.v1, cy, cy + 1.5);
        // columns down to the street
        for (let u = c.u0 + 5; u < c.u1; u += 16) for (const v of [-vo + 1.0, vo - 1.0])
          lbox(G, k, F, u - 0.55, u + 0.55, v - 0.55, v + 0.55, g0 - 0.5, cy - 0.55, COL.concrete, false, { top: true, bottom: true });
        board((c.u0 + c.u1) / 2, -vo + 0.4, cy + 1.9, 1, 3.4, 0.85);
      }
      gates();
      // benches and a line-colour band on the concourse
      for (const u of [c.u0 + 8, c.u1 - 8])
        lbox(G, k, F, u - 1.1, u + 1.1, -0.8, -0.3, cy, cy + 0.45, COL.bench, false, { bottom: true }, true);
    };
    // street entrance: pavilion over the landing, sign over the opening
    const entrance = () => {
      const e = L.entrance, pav = L.pavilion;
      // landing floor from the street opening to the bank
      lbox(G, 's', F, pav.u0 - 0.4, e.u0 + 0.3, pav.v0, pav.v1, g0 - 0.25, g0 + 0.03, COL.tile, false, {}, true);
      for (const v of [pav.v0 + 0.1, pav.v1 - 0.1]) {
        lbox(G, 's', F, pav.u0, pav.u1, v - 0.1, v + 0.1, g0 - 0.1, g0 + 1.0, COL.slab, false, { bottom: true }, true);
        lbox(G, 'glass', F, pav.u0, pav.u1, v - 0.05, v + 0.05, g0 + 1.0, g0 + 2.9, COL.glass, false, { bottom: true, top: true });
        wallU(G, F, pav.u0, pav.u1, v, g0, g0 + 2.9);
      }
      // roof with a line-colour band, header and station sign over the opening
      lbox(G, 's', F, pav.u0 - 0.5, pav.u1 + 0.4, pav.v0 - 0.35, pav.v1 + 0.35, g0 + 3.05, g0 + 3.35, COL.roof, false, {}, true);
      lbox(G, 's', F, pav.u0 - 0.52, pav.u0 - 0.1, pav.v0 - 0.35, pav.v1 + 0.35, g0 + 2.62, g0 + 3.05, lineCol, false, { bottom: true }, true);
      boardU(pav.u0 - 0.55, (pav.v0 + pav.v1) / 2, g0 + 3.42, -1, 3.8, 0.95);
      // canopy light strip under the roof's street edge, lamp posts
      // flanking the opening, and the live next-train board beside it
      lbox(G, 'lit', F, pav.u0 - 0.48, pav.u0 - 0.3, pav.v0 - 0.2, pav.v1 + 0.2, g0 + 2.94, g0 + 3.04, COL.lamp, false, { top: true });
      lampPost(pav.u0 - 1.1, pav.v0 - 0.75); lampPost(pav.u0 - 1.1, pav.v1 + 0.75);
      etaBoard({ kind: 'eta', u: pav.u0 - 0.16, v: pav.v1 - 0.68, y: g0 + 1.58, face: '-u', w: 1.05, h: 0.74 });
      if (p.kind === 'underground') {
        // shaft walls either side of the bank and a sloped ceiling over it,
        // from the pavilion down to the concourse landing
        for (const v of [e.v0 - 0.15, e.v1 + 0.15]) {
          wallU(G, F, e.u0 - 0.5, e.u1 + 0.2, v, L.concY - 0.6, g0 + 0.4);
          G.quad(k, F(e.u0 - 0.5, v, L.concY - 0.6), F(e.u1 + 0.2, v, L.concY - 0.6),
            F(e.u1 + 0.2, v, g0 + 0.4), F(e.u0 - 0.5, v, g0 + 0.4), COL.wall, null, false);
          G.quad(k, F(e.u1 + 0.2, v, L.concY - 0.6), F(e.u0 - 0.5, v, L.concY - 0.6),
            F(e.u0 - 0.5, v, g0 + 0.4), F(e.u1 + 3.2, v, g0 + 0.4), COL.wall, null, false);
        }
        for (const seg of e.segs)
          G.quad(k, F(seg.u0, e.v0 - 0.15, seg.y0 + 3.1), F(seg.u1, e.v0 - 0.15, seg.y1 + 3.1),
            F(seg.u1, e.v1 + 0.15, seg.y1 + 3.1), F(seg.u0, e.v1 + 0.15, seg.y0 + 3.1), COL.tile, null, true);
        boardU(e.u1 + 3.1, (e.v0 + e.v1) / 2, L.concY + 1.9, -1, 3.2, 0.8);
      }
      this.buildBank(G, S, F, e, k, { canopy: p.kind === 'elevated' });
    };
    if (p.kind === 'elevated') {
      platforms();
      // track deck between the platforms (the island deck may be narrower)
      lbox(G, 's', F, u0, u1, -vi, vi, p.y - 1.4, p.y + 0.12, COL.concrete);
      for (let u = u0 + 6; u < u1; u += 18) for (const v of [-vo + 1.2, vo - 1.2])
        lbox(G, 's', F, u - 0.6, u + 0.6, v - 0.6, v + 0.6, g0 - 0.5, top - 1.2, COL.concrete, false, { top: true, bottom: true });
      concourse();
      this.buildBank(G, S, F, L.bankPlus, 's'); this.buildBank(G, S, F, L.bankMinus, 's');
      entrance();
    } else if (p.kind === 'underground') {
      // platform hall round the tracks (seen from the platform and the train)
      const hy0 = p.y - 0.5, hy1 = L.concY - 0.55;
      lbox(G, 'lit', F, u0 - 4, u1 + 4, -vo - 0.3, vo + 0.3, hy0, hy1, COL.wall, true, { u0: true, u1: true, top: true, bottom: true });
      lbox(G, 'lit', F, u0 - 4, u1 + 4, -vi + 0.02, vi - 0.02, hy0, hy0 + 0.02, COL.tunnelFloor, false, { bottom: true });
      platforms();
      for (let u = u0; u < u1; u += 6) for (const v of [-vo - 0.25, vo + 0.25])
        lbox(G, 'lit', F, u, u + 2.4, v - 0.02, v + 0.02, hy1 - 0.6, hy1 - 0.5, COL.lamp);
      for (let u = u0 + 8; u < u1 - 4; u += 24) for (const side of [-1, 1])
        board(u, side * (vo + 0.26), top + 1.6, -side, 3.6, 0.9);
      concourse();
      this.buildBank(G, S, F, L.bankPlus, 'lit'); this.buildBank(G, S, F, L.bankMinus, 'lit');
      entrance();
    } else {
      platforms();
      // track bed between the platforms
      for (const [ba, bb] of [[u0 - 6, L.crossing.u0 - 0.3], [L.crossing.u1 + 0.3, L.crossing.u1 + 6]]) {
        lbox(G, 's', F, ba, bb, -vi, vi, g0 - 0.25, top - 1.05, COL.tunnelFloor, false, {}, true);
        for (const v of [-MRT.gauge / 2, MRT.gauge / 2]) for (const r of [-0.72, 0.72])
          lbox(G, 's', F, ba, bb, v + r - 0.05, v + r + 0.05, top - 1.05, top - 0.88, COL.steel, false, { bottom: true });
      }
      this.buildBank(G, S, F, L.rampPlus, 's'); this.buildBank(G, S, F, L.rampMinus, 's');
      // at-grade crossing past the ramps: slab, stripes, signals, sign post
      const cr = L.crossing;
      lbox(G, 's', F, cr.u0 - 0.3, cr.u1 + 0.3, cr.v0, cr.v1, g0 - 0.2, g0 + 0.03, COL.tile, false, {}, true);
      for (let v = cr.v0 + 0.8; v < cr.v1 - 0.5; v += 1.6)
        lbox(G, 's', F, (cr.u0 + cr.u1) / 2 - 0.9, (cr.u0 + cr.u1) / 2 + 0.9, v, v + 0.7, g0 + 0.03, g0 + 0.045, COL.wall, false, { bottom: true });
      for (const v of [-vo - 1.2, vo + 1.2]) {
        lbox(G, 's', F, cr.u0 + 0.4, cr.u0 + 0.6, v - 0.1, v + 0.1, g0, g0 + 2.6, COL.steel, false, { bottom: true });
        lbox(G, 's', F, cr.u0 + 0.32, cr.u0 + 0.68, v - 0.32, v + 0.32, g0 + 2.25, g0 + 2.75, COL.dark, false, { bottom: true });
        lbox(G, 'lit', F, cr.u0 + 0.3, cr.u0 + 0.34, v - 0.2, v - 0.02, g0 + 2.42, g0 + 2.6, [2.4, 0.3, 0.25]);
        lbox(G, 'lit', F, cr.u0 + 0.3, cr.u0 + 0.34, v + 0.02, v + 0.2, g0 + 2.42, g0 + 2.6, [2.4, 0.3, 0.25]);
      }
      // lamp posts by the street door and the crossing, live next-train
      // board facing the street beside the door
      lampPost(L.door.u - 1.2, L.door.v - 1.6); lampPost(cr.u0 - 0.8, vo + 2.2);
      etaBoard({ kind: 'eta', u: L.door.u - 0.9, v: L.door.v - 1.55, y: g0 + 1.58, face: '-u', w: 1.05, h: 0.74 });
      board(u0 + 6, vo + 0.9, top + 2.2, 1, 3.2, 0.8);
    }
    // wayfinding signs and the entrance pillar / ground guide, all from
    // the pure layout plan so every station gets the full set
    for (const s of signagePlan(L)) planSign(s);
    entranceFurniture();
    const group = new THREE.Group(); group.name = 'mrt-station-' + S.st.name;
    for (const m of G.meshes(this.mats)) group.add(m);
    for (const m of S.etaBoards) group.add(m);
    S.colliderGeo = { cv: G.cv, ci: G.ci };
    return group;
  }
  // street door of a station (computed without building it): in front of
  // the entrance pavilion opening / beside the ground-station crossing
  doorOf(S){
    if (S.door) return S.door;
    const L = this.layoutOf(S), d = S.frame(L.door.u, L.door.v, 0), o = S.frame(0, L.vo, 0);
    S.door = { x: d[0], y: this.groundAt(d[0], d[2]), z: d[2], yaw: Math.atan2(d[0] - o[0], d[2] - o[2]) };
    return S.door;
  }
  updateStations(cam){
    for (const S of this.stations) {
      const d = Math.hypot(S.p.x - cam.x, S.p.z - cam.z);
      if (!S.built && d < STATION_WITHIN) { S.built = this.buildStation(S); this.group.add(S.built); }
      else if (S.built && d > STATION_WITHIN * 1.5) {
        this.removeCollider(S);
        this.group.remove(S.built); S.built.traverse(o => { if (o.geometry) o.geometry.dispose(); });
        if (S.etaTex) { S.etaTex.dispose(); S.etaTex = null; S.etaCanvas = null; S.etaMat = null; S.etaText = ''; }
        S.built = null; S.colliderGeo = null; S.stepLanes = []; S.etaBoards = [];
      }
    }
  }
  // ---- station colliders (streamed) --------------------------------------------
  // Call once with the physics world; update() then keeps colliders for
  // stations within MRT.access.colliderWithin of the camera and drops the
  // rest. The walker needs the street-ground colliders excluded while
  // accessAt() reports walkerExcludeGround (see accessAt).
  addColliders(RAPIER, world){ this._phys = { RAPIER, world }; }
  removeCollider(S){
    if (!S.colBody || !this._phys) { S.colBody = null; return; }
    const { world } = this._phys;
    world.removeCollider(S.colBody.collider, false); world.removeRigidBody(S.colBody.body);
    S.colBody = null;
  }
  updateColliders(cam){
    if (!this._phys) return;
    const { RAPIER, world } = this._phys;
    for (const S of this.stations) {
      const d = Math.hypot(S.p.x - cam.x, S.p.z - cam.z);
      if (!S.colBody && d < MRT.access.colliderWithin) {
        if (!S.built) { S.built = this.buildStation(S); this.group.add(S.built); }
        const { cv, ci } = S.colliderGeo;
        if (!ci.length) continue;
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
        const collider = world.createCollider(
          RAPIER.ColliderDesc.trimesh(new Float32Array(cv), new Uint32Array(ci)).setFriction(0.9), body);
        S.colBody = { body, collider };
      } else if (S.colBody && d > MRT.access.colliderDrop) this.removeCollider(S);
    }
  }
  // animated escalator steps of built stations near the camera
  drawSteps(cam){
    if (!this.steps) return;
    const m = this._sm || (this._sm = new THREE.Matrix4());
    const X = this._sx || (this._sx = new THREE.Vector3()), Y = new THREE.Vector3(0, 1, 0), Z = this._sz || (this._sz = new THREE.Vector3());
    let n = 0;
    for (const S of this.stations) {
      if (!S.built || !S.stepLanes.length) continue;
      if (Math.hypot(S.p.x - cam.x, S.p.z - cam.z) > 560) continue;
      const p = S.p, l = Math.hypot(p.dx, p.dz) || 1, dx = p.dx / l, dz = p.dz / l;
      for (const { bank, lane } of S.stepLanes) {
        const vc = (lane.v0 + lane.v1) / 2, w = (lane.v1 - lane.v0) - 0.14;
        X.set(-dz * w, 0, dx * w); Z.set(dx * 0.4, 0, dz * 0.4);
        // arc length along the bank profile; steps travel with the lane
        let total = 0; const arcs = bank.segs.map(g => { const d = Math.hypot(g.u1 - g.u0, g.y1 - g.y0); const a = { g, a0: total, d }; total += d; return a; });
        const sp = MRT.access.stepSpacing;
        const off = ((this.net.t * MRT.access.escalatorSpeed * lane.dir) % sp + sp) % sp;
        for (let a = off; a < total && n < this.stepN; a += sp) {
          const seg = arcs.find(q => a <= q.a0 + q.d) || arcs[arcs.length - 1];
          const f = seg.d ? (a - seg.a0) / seg.d : 0;
          const u = seg.g.u0 + (seg.g.u1 - seg.g.u0) * f, y = seg.g.y0 + (seg.g.y1 - seg.g.y0) * f;
          m.makeBasis(X, Y, Z);
          m.setPosition(p.x + dx * u - dz * vc, y + 0.015, p.z + dz * u + dx * vc);
          this.steps.setMatrixAt(n++, m);
        }
      }
    }
    this.steps.count = n; this.steps.instanceMatrix.needsUpdate = true;
  }
  // ---- street-surface holes over underground entrance shafts -------------------
  // [{ S, x, z, dx, dz, halfLen, halfWid, yTop }]: centre, unit direction
  // along the shaft, half sizes, and the y below which street surfaces must
  // be discarded (the same shape metro.js punchHoles uniforms take:
  // a = (x, z, dx, dz), b = (halfLen, halfWid, yTop)). holesNear() gives the
  // closest few, which is all a shader uniform array can hold.
  holes(){
    const out = [];
    for (const S of this.stations) {
      const L = this.layoutOf(S); if (!L.hole) continue;
      const c = S.frame(L.hole.u, L.hole.v, 0), l = Math.hypot(S.p.dx, S.p.dz) || 1;
      out.push({ S, x: c[0], z: c[2], dx: S.p.dx / l, dz: S.p.dz / l,
        halfLen: L.hole.halfLen, halfWid: L.hole.halfWid, yTop: L.hole.yTop });
    }
    return out;
  }
  holesNear(x, z, n = 20, within = 1200){
    return this.holes().map(h => ({ ...h, d: Math.hypot(h.x - x, h.z - z) }))
      .filter(h => h.d < within).sort((a, b) => a.d - b.d).slice(0, n);
  }
  // Footprint test for the island tiles' OSM buildings: a building is left out
  // when its centre or any corner lies on a station's footprint (the whole
  // station and its entrance above ground; only the entrance shaft and
  // pavilion of an underground station), or when its outline covers the
  // middle of that footprint.
  // poly: the building outline in tile coordinates, ox/oz: the tile origin.
  inStation(x, z, poly, ox = 0, oz = 0){
    if (!this._grid) {
      this._grid = new Map();
      for (const S of this.stations) {
        const f = this.layoutOf(S).foot, l = Math.hypot(S.p.dx, S.p.dz) || 1;
        S.foot = { dx: S.p.dx / l, dz: S.p.dz / l, ...f };
        const k = Math.floor(S.p.x / 400) + ',' + Math.floor(S.p.z / 400);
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
  // ---- where the walker is in a station -----------------------------------------
  // accessAt(x, y, z) with y = the walker's feet, or null outside stations:
  // { S, zone: 'entrance'|'escalator'|'concourse'|'platform'|'crossing',
  //   side, floorY, groundY, underground, walkerExcludeGround,
  //   escalatorVel: {x,y,z}|null, label }
  // walkerExcludeGround: main must leave the street-ground colliders (and
  // its ground-height clamp) out of the walker's move, as with
  // metro.walkerMode; the station's own floors carry the walker. The
  // escalator velocity is added to the walker's desired move.
  accessAt(x, y, z){
    let best = null;
    for (const S of this.stations) {
      if (Math.abs(S.p.x - x) > 190 || Math.abs(S.p.z - z) > 190) continue;
      const L = this.layoutOf(S), [u, v] = localOf(S.p, x, z);
      const a = accessLocal(L, u, v, y);
      if (!a) continue;
      const l = Math.hypot(S.p.dx, S.p.dz) || 1, dx = S.p.dx / l, dz = S.p.dz / l;
      const underground = S.p.kind === 'underground' && a.zone !== 'entrance';
      const zoneName = { entrance: '入口', escalator: a.vel ? '電扶梯' : '樓梯', concourse: '大廳', platform: '月台', crossing: '平交道' }[a.zone];
      best = { S, zone: a.zone, side: a.side, floorY: a.floorY, groundY: L.groundY, underground,
        walkerExcludeGround: underground || a.zone === 'platform' || a.zone === 'concourse' || a.zone === 'escalator',
        escalatorVel: a.vel ? { x: dx * a.vel.u, y: a.vel.y, z: dz * a.vel.u } : null,
        label: `${S.line.sys}${S.line.name}　${S.st.name}站 ${zoneName}` };
      break;
    }
    return best;
  }
  // main-friendly shorthand for the ground-collider exclusion above
  walkerMode(x, y, z){ const a = this.accessAt(x, y, z); return !!(a && a.walkerExcludeGround); }
  // camera height cap inside an underground station (ceilings), or null
  camCapAt(x, y, z){
    const a = this.accessAt(x, y, z);
    if (!a || !a.underground) return null;
    const L = this.layoutOf(a.S);
    if (a.zone === 'concourse') return L.concY + 3.1;
    if (a.zone === 'platform') return L.platformTop + 4.0;
    return a.floorY + 2.9;
  }
  // seconds until the next train stops at S (either direction); 0 = dwelling
  etaAt(S){
    const L = S.line; let best = Infinity;
    for (const tr of L.trains) {
      if (tr.at && tr.at.st === S.st && tr.doors > 0.5) return 0;
      for (let i = 0; i < L.stops.length; i++) {
        const sp = L.stops[i]; if (sp.st !== S.st) continue;
        let d = sp.v - tr.v; if (d < 0) d += L.loop;
        best = Math.min(best, d / (L.vmax * 0.68) + (tr.wait || 0) + MRT.dwell * Math.floor(d / 1100));
      }
    }
    return best;
  }
  // entrance information for the HUD near a station's street door
  stationInfoNear(x, z){
    const S = this.stationNear(x, z);
    if (!S) return null;
    const eta = this.etaAt(S);
    const label = `${S.line.name} ${S.st.name}站　` +
      (eta === 0 ? '列車停靠中，走進站搭車' : eta < 8 ? '列車即將進站' : `下一班約 ${Math.round(eta)} 秒`);
    return { S, etaSec: eta, label, door: this.doorOf(S) };
  }
  // platform information for the HUD: which platform, the next train, and
  // whether one is dwelling with its doors open
  platformInfoAt(x, y, z){
    const a = this.accessAt(x, y, z);
    if (!a || a.zone !== 'platform') return null;
    const S = a.S, eta = this.etaAt(S);
    const dwelling = S.line.trains.find(tr => tr.at && tr.at.st === S.st && tr.doors > 0.5);
    const dest = (a.side > 0 ? S.line.stations[S.line.stations.length - 1] : S.line.stations[0]).name;
    const label = `${S.line.name} ${S.st.name}站月台　往${dest}　` +
      (dwelling ? '列車停靠中，走到開著的車門前按 E 上車' : eta < 8 ? '列車即將進站' : `下一班約 ${Math.round(eta)} 秒`);
    return { S, side: a.side, etaSec: eta, dwelling: dwelling || null, label };
  }
  // a stopped train whose open door the walker stands in front of, or null:
  // { S, tr, side, door, label } for the E prompt
  boardableAt(x, y, z){
    const a = this.accessAt(x, y, z);
    if (!a || a.zone !== 'platform') return null;
    const S = a.S, L = this.layoutOf(S), [u, v] = localOf(S.p, x, z);
    const zs = (S.line.carLen - 0.4) / TRAIN.body;
    for (const tr of S.line.trains) {
      if (!tr.at || tr.at.st !== S.st) continue;
      const dir = tr.v < S.line.H ? 1 : -1;
      const b = boardableLocal(L, u, v, y, { doors: tr.doors, dir, doorsAt: doorUs(S.line.cars, S.line.carLen, zs, dir, TRAIN.doors) });
      if (b) return { S, tr, side: b.side, door: b.door,
        label: `按 E 上車：${S.line.name} 往${(dir > 0 ? S.line.stations[S.line.stations.length - 1] : S.line.stations[0]).name}` };
    }
    return null;
  }
  // ---- riding ------------------------------------------------------------------
  // the station whose street door is within reach of (x,z), or null
  stationNear(x, z){
    let best = null, bd = MRT.boardRadius;
    for (const S of this.stations) {
      if (Math.abs(S.p.x - x) > 190 || Math.abs(S.p.z - z) > 190) continue;
      const D = this.doorOf(S), d = Math.hypot(D.x - x, D.z - z);
      if (d < bd) { bd = d; best = S; }
    }
    return best;
  }
  startWait(S){ this.wait = { S, t: 0 }; }
  cancelWait(){ this.wait = null; }
  // seconds until the next train stops at the waited station (either way)
  waitEta(){ return this.wait ? this.etaAt(this.wait.S) : null; }
  board(tr, S){
    const k = Math.floor(tr.line.cars / 2);
    this.ride = { line: tr.line, tr, k, x: -0.6, z: 2.7 * ((tr.line.carLen - 0.4) / TRAIN.body), yawRel: Math.PI / 2, S, camZ: null };
    this.wait = null;
  }
  // board from the platform: boardFromPlatform(x, y, z) (the walker's feet)
  // or boardFromPlatform(boardableAt(...)). Returns { name, label } or null.
  boardFromPlatform(x, y, z){
    const b = (x && typeof x === 'object') ? x : this.boardableAt(x, y, z);
    if (!b) return null;
    const { S, tr } = b, zs = (S.line.carLen - 0.4) / TRAIN.body;
    this.ride = { line: S.line, tr, k: b.door.car, x: -0.6, z: b.door.dz * zs, yawRel: Math.PI / 2, S, camZ: null };
    this.wait = null;
    return { name: S.st.name, label: b.label };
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
  // get off onto the platform beside the door the rider stands at (the
  // walker then leaves by the escalators); { x, y, z, yaw, name } or null
  alightToPlatform(){
    if (!this.canAlight()) return null;
    const R = this.ride, line = R.line;
    const S = this.stationByKey.get(line.id + '|' + R.tr.at.st.name + '|' + R.tr.at.st.s);
    this.ride = null;
    if (!S) return null;
    const L = this.layoutOf(S), dir = R.tr.v < line.H ? 1 : -1, side = dir;
    const zs = (line.carLen - 0.4) / TRAIN.body;
    const doors = doorUs(line.cars, line.carLen, zs, dir, TRAIN.doors).filter(d => d.car === R.k);
    let door = doors[0], bd = 1e9;
    for (const d of doors) { const dd = Math.abs(d.dz * zs - R.z); if (dd < bd) { bd = dd; door = d; } }
    const u = door ? door.u : 0, v = side * (L.vi + 0.85);   // edge walkway, clear of the escalator shaft
    const w = S.frame(u, v, L.platformTop), l = Math.hypot(S.p.dx, S.p.dz) || 1;
    const vx = -S.p.dz / l * side, vz = S.p.dx / l * side;   // away from the train
    return { x: w[0], y: w[1], z: w[2], yaw: Math.atan2(vx, vz), name: S.st.name };
  }
  // kept for the old call site: alighting now lands on the platform
  alight(){ return this.alightToPlatform(); }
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
  // redraw the live next-train boards of built stations near the camera
  // (one shared canvas per station; only when the text changes)
  drawEta(cam){
    if (typeof document === 'undefined') return;
    this._etaT = (this._etaT || 0) + 1;
    if (this._etaT % 20) return;                       // ~3x a second
    for (const S of this.stations) {
      if (!S.built || !S.etaCanvas) continue;
      if (Math.hypot(S.p.x - cam.x, S.p.z - cam.z) > 340) continue;
      const eta = this.etaAt(S);
      const text = eta === 0 ? '列車進站中' : eta < 8 ? '列車即將進站' : `下一班 約 ${Math.round(eta)} 秒`;
      if (text === S.etaText) continue;
      S.etaText = text;
      const g = S.etaCanvas.getContext('2d'), hex = '#' + S.line.color.toString(16).padStart(6, '0');
      g.fillStyle = '#0d1116'; g.fillRect(0, 0, 512, 128);
      g.fillStyle = hex; g.fillRect(0, 104, 512, 24);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#ffd83d'; g.font = `bold 52px ${FONT}`;
      g.fillText(text, 256, 52);
      g.fillStyle = '#ffffff'; g.font = `bold 19px ${FONT}`;
      g.fillText(`${S.line.name} ${S.st.name}站`, 256, 116);
      S.etaTex.needsUpdate = true;
    }
  }
  // ---- per frame -----------------------------------------------------------------
  update(dt, cam){
    // step the trains: lines near the camera (or ridden/waited on) every
    // frame, far lines in 0.25 s chunks — at the dense headway there are
    // ~1700 trains island-wide and most are nowhere near the player
    this.net.t += dt;
    for (const L of this.net.lines) {
      const [x0, x1, z0, z1] = L._bbox;
      const near = cam.x > x0 - 3500 && cam.x < x1 + 3500 && cam.z > z0 - 3500 && cam.z < z1 + 3500;
      if (near || (this.ride && this.ride.line === L) || (this.wait && this.wait.S.line === L)) {
        if (L._acc) { L.update(L._acc); L._acc = 0; }
        L.update(dt);
      } else {
        L._acc += dt;
        while (L._acc >= 0.25) { L.update(0.25); L._acc -= 0.25; }
      }
    }
    this._pollN = (this._pollN || 0) + 1;
    if (this._pollN % 12 === 0) this.pollPax(cam);   // ~5x a second is plenty for exchanges
    // the waited train arrives: get on
    if (this.wait) for (const tr of this.wait.S.line.trains) if (tr.at && tr.at.st === this.wait.S.st && tr.doors > 0.5 && tr.wait > 3) { this.board(tr, this.wait.S); break; }
    this.updateStations(cam);
    this.updateColliders(cam);
    this.drawCars(cam);
    this.drawSteps(cam);
    this.drawEta(cam);
    if (this.ride) { const q = this.ride.line.at(this.ride.line.sDir(this.ride.tr.v)[0], 0, {}); this.inTunnel = !!q.tunnel; } else this.inTunnel = false;
    this.drawTunnelShell();
  }
  // stations and lines for the maps
  get lines(){ return this.net.lines; }
}
