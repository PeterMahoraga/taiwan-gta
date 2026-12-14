import * as THREE from 'three';
import { METRO } from './config/metro.js';
import { TRAIN } from './config/train.js';
import { Geo } from './metro.js';
import { TrainLines } from './trainline.js';
import { Passengers, carLayout } from './passengers.js';
// Drawing the MRT trains and tunnels, the platform screen door leaves, the
// next-train boards, and riding (src/trainline.js runs the trains).
//
// Everything is self-made: box and quad geometry with vertex colours, unlit
// like the stations (no sun underground). Cars are instanced (three car
// types: front cab, middle, rear cab), so all trains together are a few draw
// calls. Tunnels: one mesh per material for all tracks.
//
// Riding: E at an open door puts the walker in the train (no physics there,
// the walker's capsule is switched off); W/A/S/D walk along the aisle, the
// camera stays inside the car; E while the doors are open gets off onto the
// platform in front of the nearest door.

const UNDER_ORDER = 11, N = TRAIN.cars, HW = TRAIN.width / 2, IN = HW - 0.08;
const DARK_TUNNEL_Y = -9;          // camera below this: tunnel fog (dark)

// hex colours are sRGB; vertex colours are read as linear, so convert
const _c = new THREE.Color();
const lin = (h) => { _c.setHex(h); return [_c.r, _c.g, _c.b]; };

// ---- a small geometry builder with vertex colours --------------------------
export class Mesh3 {
  constructor(){ this.parts = new Map(); }
  part(k){ let p = this.parts.get(k); if(!p){ p = { pos: [], col: [], idx: [] }; this.parts.set(k, p); } return p; }
  // quad p0..p3 (in order round the edge), turned to face n; colour c (hex or [r,g,b]) times shade
  face(k, P, n, c, shade = 1){
    const p = this.part(k), b = p.pos.length / 3;
    const u = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]], v = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
    const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const flip = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0;
    const col = typeof c === 'number' ? lin(c) : c;
    for(const q of P){ p.pos.push(q[0], q[1], q[2]); p.col.push(col[0] * shade, col[1] * shade, col[2] * shade); }
    if(flip) p.idx.push(b, b + 2, b + 1, b, b + 3, b + 2); else p.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  // axis-aligned box (all 6 faces outward)
  box(k, x0, x1, y0, y1, z0, z1, c, sh = [1, 0.8, 0.9, 0.7]){
    this.face(k, [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [0, 1, 0], c, sh[0]);
    this.face(k, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], c, sh[3]);
    this.face(k, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], c, sh[1]);
    this.face(k, [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], [1, 0, 0], c, sh[1]);
    this.face(k, [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], [0, 0, -1], c, sh[2]);
    this.face(k, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], c, sh[2]);
  }
  // rectangle in the plane x = const, facing nx (+1/-1), z0..z1, y0..y1
  sx(k, x, nx, z0, z1, y0, y1, c, s = 1){ this.face(k, [[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]], [nx, 0, 0], c, s); }
  sz(k, z, nz, x0, x1, y0, y1, c, s = 1){ this.face(k, [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], [0, 0, nz], c, s); }
  sy(k, y, ny, x0, x1, z0, z1, c, s = 1){ this.face(k, [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], [0, ny, 0], c, s); }
  geometry(k){
    const p = this.parts.get(k); if(!p || !p.idx.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(p.col, 3));
    g.setIndex(p.idx); g.computeBoundingSphere(); return g;
  }
}

// colours (self-chosen)
export const C = {
  body: 0xc9cdd2, bodyLo: 0xa9aeb4, band: 0x23272c, dark: 0x16181b, skirt: 0x3a3e44,
  wall: 0xd6d8d5, wallLo: 0xb4b8b9, floor: 0x585b60, floorMid: 0x676a6f, ceil: 0xc4c8cb,
  seat: 0x2a5f9f, seatBack: 0x356cae, steel: 0xc6cacf, cab: 0x2a2e33, light: [1.7, 1.7, 1.65], lamp: [2.4, 2.3, 2.0], tail: [1.6, 0.12, 0.1],
  gangway: 0x202326, roof: 0xb8bcc1, ac: 0x9fa4aa,
};

// the z ranges of a car side: door openings, and window openings between them
function sideLayout(z0, z1){
  const dw = TRAIN.doorWidth / 2, doors = TRAIN.doors.map(d => [d - dw, d + dw]);
  const wins = [], edges = [z0, ...doors.flat(), z1];
  for(let i = 0; i + 1 < edges.length; i += 2){ const a = edges[i] + (i === 0 ? 0.5 : 0.75), b = edges[i + 1] - (i + 2 === edges.length ? 0.5 : 0.75); if(b - a > 0.6) wins.push([a, b]); }
  return { doors, wins };
}
export const Y = { skirt: -0.75, stripe0: 0.5, stripe1: 0.75, band0: 0.82, win0: 0.9, win1: 1.85, door: TRAIN.doorHeight, band1: 2.0, eave: 2.25 };

// one car; cab = 1 (cab at the front, +z), -1 (cab at the back), 0 (none)
export function buildCar(cab){
  const M = new Mesh3(), half = TRAIN.body / 2;
  const zf = cab === 1 ? half + 0.3 : half, zb = cab === -1 ? -half - 0.3 : -half;       // body ends (cab noses stick out 0.3)
  const pz = 9.4;                                                                         // cab partition
  const inZ0 = cab === -1 ? -pz : -half + 0.05, inZ1 = cab === 1 ? pz : half - 0.05;         // passenger room
  const { doors, wins } = sideLayout(-half, half);
  const inDoor = z => doors.some(([a, b]) => z > a - 1e-6 && z < b + 1e-6);
  // ---- sides: outer skin and inner skin, cut by doors and windows
  const zs = [...new Set([-half, half, ...doors.flat(), ...wins.flat(), ...(cab ? [cab * pz] : [])])].sort((a, b) => a - b);
  const ys = [Y.skirt, 0, Y.stripe0, Y.stripe1, Y.band0, Y.win0, Y.win1, Y.door, Y.band1, Y.eave].sort((a, b) => a - b);
  for(const s of [-1, 1]){
    for(let i = 0; i + 1 < zs.length; i++){
      const za = zs[i], zb2 = zs[i + 1], zm = (za + zb2) / 2;
      const isDoor = inDoor(zm), win = wins.some(([a, b]) => zm > a && zm < b);
      for(let j = 0; j + 1 < ys.length; j++){
        const ya = ys[j], yb = ys[j + 1], ym = (ya + yb) / 2;
        if(isDoor && ym > 0 && ym < Y.door) continue;
        if(win && ym > Y.win0 && ym < Y.win1) continue;
        // outside colour
        let c = ym < 0 ? C.skirt : ym < Y.stripe0 ? C.bodyLo : ym < Y.stripe1 ? 'stripe' : (ym > Y.band0 && ym < Y.band1 && !isDoor) ? C.band : C.body;
        if(c === 'stripe') M.sx('stripe', s * HW, s, za, zb2, ya, yb, [1, 1, 1]); else M.sx('o', s * HW, s, za, zb2, ya, yb, c, ym < 0.5 ? 0.85 : 1);
        if(ya >= 0 && ya < TRAIN.ceiling && zm > inZ0 && zm < inZ1) M.sx('o', s * IN, -s, za, zb2, ya, Math.min(yb, TRAIN.ceiling), ym < 0.9 ? C.wallLo : C.wall);
      }
      if(win){ // window: glass between the skins, a dark reveal round it
        M.sx('glass', s * (HW - 0.04), s, za, zb2, Y.win0, Y.win1, [1, 1, 1]);
        for(const [y, n] of [[Y.win0, 1], [Y.win1, -1]]) M.sy('o', y, n, s * IN, s * HW, za, zb2, C.dark);
      }
    }
    for(const [a, b] of wins) for(const z of [a, b]) M.sz('o', z, z === a ? 1 : -1, s * IN, s * HW, Y.win0, Y.win1, C.dark);
    for(const [a, b] of doors){
      for(const z of [a, b]) M.sz('o', z, z === a ? 1 : -1, s * IN, s * HW, 0, Y.door, C.skirt);
      M.sy('o', Y.door, -1, s * IN, s * HW, a, b, C.skirt);
      M.sy('o', 0.005, 1, s * IN, s * HW, a, b, 0x9a9da1);                                 // door threshold
      // inside: a line-colour strip and a dark panel over the door
      M.sx('stripe', s * (IN - 0.01), -s, a - 0.1, b + 0.1, Y.door + 0.02, Y.door + 0.1, [1, 1, 1]);
      M.sx('o', s * (IN - 0.01), -s, a + 0.15, b - 0.15, Y.door + 0.12, TRAIN.ceiling - 0.03, C.dark);
    }
  }
  // ---- roof (outside), ceiling, floor, underframe
  const rf = TRAIN.roof, roofPts = [[HW, Y.eave], [HW - 0.25, rf - 0.05], [0, rf]];
  for(let i = 0; i + 1 < roofPts.length; i++) for(const s of [-1, 1]){
    const [xa, ya] = roofPts[i], [xb, yb] = roofPts[i + 1];
    M.face('o', [[s * xa, ya, -half], [s * xa, ya, half], [s * xb, yb, half], [s * xb, yb, -half]], [s * (yb - ya), Math.abs(xa - xb), 0], C.roof, i ? 1 : 0.92);
  }
  for(const z of [-5.5, 5.5]) M.box('o', -0.9, 0.9, rf - 0.02, rf + 0.28, z - 1.6, z + 1.6, C.ac);       // air conditioners
  M.sy('o', TRAIN.ceiling, -1, -IN, IN, inZ0, inZ1, C.ceil);
  for(const x of [-0.55, 0.55]) M.sy('o', TRAIN.ceiling - 0.012, -1, x - 0.09, x + 0.09, inZ0 + 0.3, inZ1 - 0.3, C.light);
  M.sy('o', 0, 1, -IN, IN, inZ0, inZ1, C.floor);
  M.sy('o', 0.003, 1, -0.45, 0.45, inZ0, inZ1, C.floorMid);
  M.sy('o', Y.skirt, -1, -HW, HW, zb, zf, C.dark);
  for(const z of [-TRAIN.bogie, TRAIN.bogie]){
    M.box('o', -1.15, 1.15, -0.62, -0.32, z - 1.35, z + 1.35, C.dark);
    for(const zz of [z - 1.05, z + 1.05]) for(const s of [-1, 1]) M.box('o', s * 0.72 - 0.06, s * 0.72 + 0.06, -0.88, -0.45, zz - 0.42, zz + 0.42, 0x2c2f33);
  }
  // ---- seats along the walls between the doors, poles and hand rails
  const segs = [], es = [inZ0, ...doors.flat(), inZ1];
  for(let i = 0; i + 1 < es.length; i += 2) segs.push([es[i] + 0.12, es[i + 1] - 0.12]);
  for(const s of [-1, 1]) for(const [a, b] of segs){
    if(b - a < 0.8) continue;
    M.box('o', s > 0 ? IN - 0.46 : -IN, s > 0 ? IN : -IN + 0.46, 0.0, 0.44, a, b, C.seat, [1.1, 0.75, 0.85, 0.6]);
    M.box('o', s > 0 ? IN - 0.1 : -IN, s > 0 ? IN : -IN + 0.1, 0.44, 1.0, a, b, C.seatBack, [1, 0.9, 0.85, 0.7]);
    // a pole at each seat end, by the doors
    for(const z of [a - 0.05, b + 0.05]) if(inDoor(z + (z === a - 0.05 ? -0.3 : 0.3))) M.box('o', s * (IN - 0.5) - 0.02, s * (IN - 0.5) + 0.02, 0, TRAIN.ceiling, z - 0.02, z + 0.02, C.steel);
  }
  for(const x of [-0.78, 0.78]) M.box('o', x - 0.018, x + 0.018, 1.9, 1.94, inZ0 + 0.2, inZ1 - 0.2, C.steel);
  for(const [a, b] of doors) M.box('o', -0.02, 0.02, 0, TRAIN.ceiling, (a + b) / 2 - 0.02, (a + b) / 2 + 0.02, C.steel);     // middle pole at each door
  // ---- ends
  for(const end of [1, -1]){
    const z = end > 0 ? half : -half;
    if(cab === end){
      // cab nose: chamfered corners, a big windscreen, head or tail lights
      const zn = z + end * 0.3, xn = HW - 0.28;
      for(const s of [-1, 1]){
        const n = [s * 0.28, 0, end * 0.25], o = [s * 0.003, 0, end * 0.003];
        M.face('o', [[s * HW, Y.skirt, z], [s * xn, Y.skirt, zn], [s * xn, Y.eave, zn], [s * HW, Y.eave, z]], n, C.body, 0.9);
        M.face('stripe', [[s * HW + o[0], Y.stripe0, z + o[2]], [s * xn + o[0], Y.stripe0, zn + o[2]], [s * xn + o[0], Y.stripe1, zn + o[2]], [s * HW + o[0], Y.stripe1, z + o[2]]], n, [1, 1, 1]);
      }
      M.sz('o', zn, end, -xn, xn, Y.skirt, Y.eave, C.body);
      M.sz('o', zn + end * 0.004, end, -xn, xn, 0.88, 2.12, C.cab);
      M.sz('glass', zn + end * 0.008, end, -xn + 0.12, xn - 0.12, 0.98, 2.02, [1, 1, 1]);
      M.sz('stripe', zn + end * 0.004, end, -xn, xn, Y.stripe0, Y.stripe1, [1, 1, 1]);
      M.sz('o', zn + end * 0.004, end, -xn, xn, Y.skirt, -0.35, C.dark);
      for(const s of [-1, 1]) M.sz('o', zn + end * 0.006, end, s * 1.0 - 0.17, s * 1.0 + 0.17, 0.22, 0.4, cab === 1 ? C.lamp : C.tail);
      M.face('o', [[-xn, Y.eave, zn], [xn, Y.eave, zn], [HW - 0.25, rf - 0.05, z], [-(HW - 0.25), rf - 0.05, z]], [0, 0.5, end * 0.5], C.roof);
      // the cab partition, seen from the passengers
      const zp = end * pz;
      for(const [x0, x1] of [[-IN, -0.4], [0.4, IN]]) M.sz('o', zp, -end, x0, x1, 0, TRAIN.ceiling, C.wall);
      M.sz('o', zp, -end, -0.4, 0.4, Y.door, TRAIN.ceiling, C.wall);
      M.sz('o', zp, -end, -0.4, 0.4, 0, Y.door, 0x9ea3a8);
      // cab inside (seen through the windscreen): dark desk
      M.box('o', -IN, IN, 0, 0.95, zp + end * 0.3, zn - end * 0.35, C.cab);
      M.sy('o', TRAIN.ceiling, -1, -IN, IN, Math.min(zp, zn), Math.max(zp, zn), C.cab);
      for(const s of [-1, 1]) M.sx('o', s * IN, -s, Math.min(zp, z), Math.max(zp, z), 0, TRAIN.ceiling, C.cab);
    }else{
      // car end with an open gangway to the next car
      const g = 0.62;
      for(const [x0, x1] of [[-HW, -g], [g, HW]]){ M.sz('o', z, end, x0, x1, Y.skirt, Y.eave, C.bodyLo); M.sz('o', z - end * 0.08, -end, Math.max(x0, -IN), Math.min(x1, IN), 0, TRAIN.ceiling, C.wall); }
      M.sz('o', z, end, -g, g, Y.door, Y.eave, C.bodyLo); M.sz('o', z - end * 0.08, -end, -g, g, Y.door, TRAIN.ceiling, C.wall);
      M.sz('o', z, end, -g, g, Y.skirt, 0, C.dark);
      // bellows across half the gap
      const z2 = z + end * 0.21;
      for(const s of [-1, 1]) M.sx('o', s * g, -s, Math.min(z - end * 0.08, z2), Math.max(z - end * 0.08, z2), 0, Y.door, C.gangway);
      M.sy('o', Y.door, -1, -g, g, Math.min(z - end * 0.08, z2), Math.max(z - end * 0.08, z2), C.gangway);
      M.sy('o', 0.004, 1, -g, g, Math.min(z - end * 0.08, z2), Math.max(z - end * 0.08, z2), 0x55595e);
      for(const s of [-1, 1]) M.sx('o', s * (g + 0.06), s, Math.min(z, z2), Math.max(z, z2), Y.skirt + 0.3, Y.door + 0.2, C.gangway);
    }
  }
  return M;
}

// one door leaf (car or platform screen door), centred on z = 0, floor at y = 0;
// outer face +x
export function buildLeaf(w, h, t, outer, inner, win){
  const M = new Mesh3(), x0 = -t / 2, x1 = t / 2, hz = w / 2;
  const [w0, w1, wz] = win;
  const ys = [0, w0, w1, h], zs = [-hz, -wz, wz, hz];
  for(let i = 0; i < 3; i++) for(let j = 0; j < 3; j++){
    if(i === 1 && j === 1) continue;
    M.sx('o', x1, 1, zs[j], zs[j + 1], ys[i], ys[i + 1], outer); M.sx('o', x0, -1, zs[j], zs[j + 1], ys[i], ys[i + 1], inner);
  }
  M.sx('glass', 0, 1, -wz, wz, w0, w1, [1, 1, 1]);
  M.sz('o', hz, 1, x0, x1, 0, h, 0x3a3e44); M.sz('o', -hz, -1, x0, x1, 0, h, 0x3a3e44); M.sy('o', h, 1, x0, x1, -hz, hz, 0x3a3e44);
  return M;
}

function textTex(w, h){
  if(typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

export class Trains {
  constructor(metro, data){
    this.metro = metro; this.lines = new TrainLines(data);
    this.group = new THREE.Group(); this.group.name = 'trains'; this.group.visible = false;
    this.ride = null; this.maxTrains = 14;
    this._m = new THREE.Matrix4(); this._v = new THREE.Vector3(); this._x = new THREE.Vector3(); this._y = new THREE.Vector3(); this._z = new THREE.Vector3();
  }
  addTo(scene){
    this.buildTunnels(); this.buildCars(); this.buildPsdLeaves(); this.buildBoards();
    // passengers in the cars (src/passengers.js), unlit like the cars
    this.pax = new Passengers(this.maxTrains * N * 18, () => new THREE.MeshBasicMaterial({ vertexColors: true }));
    this.pax.renderOrder = UNDER_ORDER; this.group.add(this.pax.group); this.paxLayouts = new Map();
    scene.add(this.group);
  }
  // ---- tunnels ---------------------------------------------------------------
  buildTunnels(){
    const G = new Geo(), bed = METRO.track.bed, depth = METRO.track.depth, top = METRO.track.tunnelTop, seg = TRAIN.segment;
    for(const tr of this.lines.tracks){
      const inHall = s => tr.stops.some(st => Math.abs(s - st.s) < st.p.len / 2 - 0.01);
      const P = s => { const a = this.lines.at(tr, s), b = this.lines.at(tr, s + 0.5);
        let tx = b[0] - a[0], tz = b[2] - a[2]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
        return { x: a[0], z: a[2], yb: a[1] - depth, yT: a[1] + top, rx: -tz, rz: tx, s }; };
      // pieces outside the platform halls, cut exactly at the platform ends
      const cuts = [0]; for(const st of tr.stops) cuts.push(st.s - st.p.len / 2, st.s + st.p.len / 2); cuts.push(tr.len);
      cuts.sort((a, b) => a - b);
      for(let c = 0; c + 1 < cuts.length; c++){
        const s0 = cuts[c], s1 = cuts[c + 1]; if(s1 - s0 < 0.5 || inHall((s0 + s1) / 2)) continue;
        const n = Math.max(1, Math.ceil((s1 - s0) / seg)), Q = []; for(let i = 0; i <= n; i++) Q.push(P(s0 + (s1 - s0) * i / n));
        for(let i = 0; i < n; i++){
          const a = Q[i], b = Q[i + 1], h = bed / 2;
          const L = (q, o) => [q.x - q.rx * o, q.z - q.rz * o];          // left of the way the track runs
          const al = L(a, h), bl = L(b, h), ar = L(a, -h), br = L(b, -h);
          const u0 = a.s / 2, u1 = b.s / 2;
          // floor, roof, walls
          G.quad('track', [al[0], a.yb, al[1]], [ar[0], a.yb, ar[1]], [br[0], b.yb, br[1]], [bl[0], b.yb, bl[1]], [[0, u0 * 0.8], [1.76, u0 * 0.8], [1.76, u1 * 0.8], [0, u1 * 0.8]], 1, false);
          G.quad('dark', [al[0], a.yT, al[1]], [bl[0], b.yT, bl[1]], [br[0], b.yT, br[1]], [ar[0], a.yT, ar[1]], [[0, u0], [0, u1], [2.2, u1], [2.2, u0]], 0.6, false);
          G.quad('dark', [al[0], a.yb, al[1]], [bl[0], b.yb, bl[1]], [bl[0], b.yT, bl[1]], [al[0], a.yT, al[1]], [[u0, 0], [u1, 0], [u1, 2], [u0, 2]], [0.7, 0.7, 0.95, 0.95], false);
          G.quad('dark', [br[0], b.yb, br[1]], [ar[0], a.yb, ar[1]], [ar[0], a.yT, ar[1]], [br[0], b.yT, br[1]], [[u1, 0], [u0, 0], [u0, 2], [u1, 2]], [0.7, 0.7, 0.95, 0.95], false);
          // cable trays along both walls, a lamp every 20 m
          for(const o of [h - 0.02, -h + 0.02]){
            const p0 = L(a, o), p1 = L(b, o), sgn = o > 0 ? 1 : -1;
            const y0a = a.yb + depth + 0.25, y0b = b.yb + depth + 0.25;
            const q = sgn > 0 ? [[p0[0], y0a, p0[1]], [p1[0], y0b, p1[1]], [p1[0], y0b + 0.14, p1[1]], [p0[0], y0a + 0.14, p0[1]]]
                              : [[p1[0], y0b, p1[1]], [p0[0], y0a, p0[1]], [p0[0], y0a + 0.14, p0[1]], [p1[0], y0b + 0.14, p1[1]]];
            G.quad('black', ...q, undefined, 1, false);
          }
          if(Math.floor(a.s / 20) !== Math.floor(b.s / 20)) for(const o of [h - 0.03, -h + 0.03]){
            const p0 = L(a, o), p1 = L(b, o), y = a.yb + depth + 1.15, f = (Math.ceil(a.s / 20) * 20 - a.s) / (b.s - a.s);
            const cx = p0[0] + (p1[0] - p0[0]) * f, cz = p0[1] + (p1[1] - p0[1]) * f, dx = (p1[0] - p0[0]) / (b.s - a.s) * 0.35, dz = (p1[1] - p0[1]) / (b.s - a.s) * 0.35;
            const q = o > 0 ? [[cx - dx, y, cz - dz], [cx + dx, y, cz + dz], [cx + dx, y + 0.12, cz + dz], [cx - dx, y + 0.12, cz - dz]]
                            : [[cx + dx, y, cz + dz], [cx - dx, y, cz - dz], [cx - dx, y + 0.12, cz - dz], [cx + dx, y + 0.12, cz + dz]];
            G.quad('light', ...q, undefined, 1, false);
          }
          // rails
          for(const g of [-0.72, 0.72]){
            const r0 = L(a, g + 0.04), r1 = L(b, g + 0.04), l0 = L(a, g - 0.04), l1 = L(b, g - 0.04);
            G.quad('steel', [r0[0], a.yb + 0.17, r0[1]], [l0[0], a.yb + 0.17, l0[1]], [l1[0], b.yb + 0.17, l1[1]], [r1[0], b.yb + 0.17, r1[1]], undefined, 1.1, false);
            G.quad('steel', [l0[0], a.yb, l0[1]], [l1[0], b.yb, l1[1]], [l1[0], b.yb + 0.17, l1[1]], [l0[0], a.yb + 0.17, l0[1]], undefined, 0.7, false);
            G.quad('steel', [r1[0], b.yb, r1[1]], [r0[0], a.yb, r0[1]], [r0[0], a.yb + 0.17, r0[1]], [r1[0], b.yb + 0.17, r1[1]], undefined, 0.7, false);
          }
        }
      }
      // the far ends of the leads (beyond the map's stations)
      for(const s of [0.02, tr.len - 0.02]){
        const q = P(s), h = bed / 2, sg = s < 1 ? 1 : -1, a = [q.x - q.rx * h, q.z - q.rz * h], b = [q.x + q.rx * h, q.z + q.rz * h];
        G.quad('black', ...(sg > 0 ? [[b[0], q.yb, b[1]], [a[0], q.yb, a[1]], [a[0], q.yT, a[1]], [b[0], q.yT, b[1]]] : [[a[0], q.yb, a[1]], [b[0], q.yb, b[1]], [b[0], q.yT, b[1]], [a[0], q.yT, a[1]]]), undefined, 1, false);
      }
    }
    const M = this.metro.materials();
    for(const [key, p] of G.parts){
      if(!p.idx.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p.pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(p.uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(p.col, 3));
      g.setIndex(p.idx); g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, M[key]); mesh.renderOrder = UNDER_ORDER; mesh.name = 'tunnel-' + key;
      this.group.add(mesh);
    }
  }
  // ---- cars ------------------------------------------------------------------
  buildCars(){
    const opaque = new THREE.MeshBasicMaterial({ vertexColors: true });
    const stripe = new THREE.MeshBasicMaterial({ vertexColors: true });
    const glass = new THREE.MeshBasicMaterial({ vertexColors: true, color: 0x7f97a3, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide });
    this.carMeshes = [];
    for(const cab of [1, 0, -1]){
      const B = buildCar(cab), per = cab === 0 ? N - 2 : 1, n = this.maxTrains * per, set = { cab, list: [] };
      for(const [k, mat] of [['o', opaque], ['stripe', stripe], ['glass', glass]]){
        const g = B.geometry(k); if(!g) continue;
        const m = new THREE.InstancedMesh(g, mat, n); m.count = 0; m.frustumCulled = false;
        m.renderOrder = UNDER_ORDER; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.name = 'train-' + cab + '-' + k;
        if(k === 'stripe'){ m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3); }
        set.list.push(m); this.group.add(m);
      }
      this.carMeshes.push(set);
    }
    // door leaves
    const dw = TRAIN.doorWidth / 2, L = buildLeaf(dw, TRAIN.doorHeight, 0.03, C.body, C.wall, [Y.win0, Y.win1, dw / 2 - 0.08]);
    const nl = this.maxTrains * N * TRAIN.doors.length * 4;
    this.leafMeshes = [];
    for(const [k, mat] of [['o', opaque], ['glass', glass]]){
      const m = new THREE.InstancedMesh(L.geometry(k), mat, nl); m.count = 0; m.frustumCulled = false; m.renderOrder = UNDER_ORDER;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.name = 'train-door-' + k; this.leafMeshes.push(m); this.group.add(m);
    }
  }
  // ---- platform screen door leaves -------------------------------------------
  buildPsdLeaves(){
    const D = this.metro.psdDoors, hw = TRAIN.psdDoorWidth / 2;
    if(!D.length){ this.psd = null; return; }
    const h = D[0].y1 - D[0].y0;
    const L = buildLeaf(hw, h, 0.04, 0x9aa0a6, 0x9aa0a6, [0.12, h - 0.1, hw / 2 - 0.05]);
    const M = this.metro.materials();
    const steel = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.psd = { doors: D, meshes: [], open: new Map(), last: new Map() };
    for(const [k, mat] of [['o', steel], ['glass', M.glass]]){
      const m = new THREE.InstancedMesh(L.geometry(k), mat, D.length * 2); m.frustumCulled = false; m.renderOrder = UNDER_ORDER;
      m.name = 'psd-door-' + k; this.psd.meshes.push(m); this.group.add(m);
    }
    this.setPsd(true);
  }
  setPsd(force = false){
    const P = this.psd; if(!P) return;
    const open = new Map();
    for(const t of this.lines.trains) if(t.mode !== 'run'){ const st = t.track.stops[t.stop]; if(st) open.set(st.key, Math.max(open.get(st.key) || 0, t.door)); }
    let dirty = force;
    for(const [k, v] of open) if(Math.abs((P.last.get(k) || 0) - v) > 1e-3) dirty = true;
    for(const [k, v] of P.last) if(v > 0 && !open.has(k)) dirty = true;
    if(!dirty) return;
    P.last = open;
    const hw = TRAIN.psdDoorWidth / 2, m = this._m, q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(1, 1, 1), v = this._v;
    let i = 0;
    for(const d of P.doors){
      const f = open.get(d.key) || 0, yaw = Math.atan2(d.d[0], d.d[1]);
      q.setFromEuler(e.set(0, yaw, 0));
      for(const s of [-1, 1]){
        const o = s * (hw / 2 + f * hw * 0.96);
        v.set(d.c[0] + d.d[0] * o, d.y0, d.c[1] + d.d[1] * o); m.compose(v, q, sc);
        for(const mesh of P.meshes) mesh.setMatrixAt(i, m);
        i++;
      }
    }
    for(const mesh of P.meshes) mesh.instanceMatrix.needsUpdate = true;
  }
  // ---- next train boards over each platform side --------------------------
  buildBoards(){
    this.boards = [];
    if(typeof document === 'undefined') return;
    for(const tr of this.lines.tracks) for(const [i, st] of tr.stops.entries()){
      const p = st.p, v = [-p.u[1], p.u[0]], tex = textTex(512, 128);
      const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
      const geo = new THREE.PlaneGeometry(2.4, 0.6);
      for(const k of [-0.25, 0.25]){
        const c = [p.c[0] + p.u[0] * p.len * k + v[0] * st.side * (p.w / 2 - 0.9), p.c[1] + p.u[1] * p.len * k + v[1] * st.side * (p.w / 2 - 0.9)];
        const m = new THREE.Mesh(geo, mat); m.position.set(c[0], p.y + 3.2, c[1]);
        m.rotation.y = Math.atan2(-v[0] * st.side, -v[1] * st.side); m.renderOrder = UNDER_ORDER; this.group.add(m);
        const rod = new THREE.Mesh(new THREE.BoxGeometry(0.04, METRO.platform.height - 3.5, 0.04), this.metro.materials().steel);
        rod.position.set(c[0], p.y + 3.5 + (METRO.platform.height - 3.5) / 2, c[1]); this.group.add(rod);
      }
      this.boards.push({ tr, i, st, tex, text: '' });
    }
    this.boardT = 0;
  }
  drawBoards(){
    for(const b of this.boards){
      const e = this.lines.eta(b.tr, b.i), color = '#' + (METRO.lines[b.tr.line]?.color ?? 0x888888).toString(16).padStart(6, '0');
      const last = b.i + 1 >= b.tr.stops.length;
      const line2 = e === 0 ? (last ? '本列車往地圖外，請勿上車' : '列車停靠中') : e === null ? '— —' : e < 30 ? '列車即將進站' : `約 ${Math.floor(e / 60)} 分 ${String(Math.round(e % 60 / 5) * 5 % 60).padStart(2, '0')} 秒`;
      const text = b.tr.dest + '|' + line2;
      if(text === b.text || !b.tex) continue;
      b.text = text;
      const cv = b.tex.image, g = cv.getContext('2d');
      g.fillStyle = '#0d0f12'; g.fillRect(0, 0, 512, 128);
      g.fillStyle = color; g.fillRect(0, 0, 14, 128);
      g.font = 'bold 44px "Noto Sans TC","Microsoft JhengHei",sans-serif'; g.textBaseline = 'top'; g.textAlign = 'left';
      g.fillStyle = '#ffffff'; g.fillText('往 ' + b.tr.dest, 34, 10, 460);
      g.font = 'bold 40px "Noto Sans TC","Microsoft JhengHei",sans-serif'; g.fillStyle = '#ffb02e'; g.fillText(line2, 34, 66, 460);
      b.tex.needsUpdate = true;
    }
  }
  // ---- per frame -----------------------------------------------------------
  update(dt, camY){
    this.lines.update(dt);
    const show = camY < -0.4 || !!this.ride;
    this.group.visible = show;
    this.setPsd();
    if(!show) return;
    this.boardT -= dt; if(this.boardT <= 0 && this.boards.length){ this.boardT = 1; this.drawBoards(); }
    // cars
    const m = this._m, X = this._x, Yv = this._y, Z = this._z, lm = this._lm || (this._lm = new THREE.Matrix4());
    const nX = this._nX || (this._nX = new THREE.Vector3()), nZ = this._nZ || (this._nZ = new THREE.Vector3());
    const counts = [0, 0, 0], col = new THREE.Color();
    let nl = 0;
    const leafW = TRAIN.doorWidth / 2;
    this.pax.begin(); if(this.paxLayouts.size > 3000) this.paxLayouts.clear();
    for(const t of this.lines.trains.slice(0, this.maxTrains)){
      col.setHex(METRO.lines[t.track.line]?.color ?? 0x888888);
      for(let k = 0; k < N; k++){
        const pose = this.lines.carPose(t, k), type = k === 0 ? 0 : k === N - 1 ? 2 : 1;
        Z.set(pose.fx, pose.fy, pose.fz); X.set(pose.lx, 0, pose.lz); Yv.crossVectors(Z, X).normalize();
        m.makeBasis(X, Yv, Z); m.setPosition(pose.x, pose.y, pose.z);
        const set = this.carMeshes[type], idx = counts[type]++;
        for(const mesh of set.list){ mesh.setMatrixAt(idx, m); if(mesh.instanceColor) mesh.setColorAt(idx, col); }
        { const key = (t.id ?? this.lines.trains.indexOf(t)) * 16 + k; let lay = this.paxLayouts.get(key);
          if(!lay){ lay = carLayout(key + 1, type === 0 ? 1 : type === 2 ? -1 : 0); this.paxLayouts.set(key, lay); }
          this.pax.add(m, lay); }
        // door leaves (left side opens at a station)
        for(const s of [-1, 1]){
          // the leaves of the right side face out the other way (turned half round)
          if(s > 0) lm.makeBasis(X, Yv, Z); else lm.makeBasis(nX.copy(X).negate(), Yv, nZ.copy(Z).negate());
          const f = s > 0 ? t.door : 0, x = s * (HW - 0.04);
          for(const dz of TRAIN.doors) for(const e of [-1, 1]){
            const z = dz + e * (leafW / 2 + f * leafW * 0.97);
            lm.setPosition(pose.x + X.x * x + Z.x * z, pose.y + Z.y * z, pose.z + X.z * x + Z.z * z);
            for(const mesh of this.leafMeshes) mesh.setMatrixAt(nl, lm);
            nl++;
          }
        }
      }
    }
    for(let i = 0; i < 3; i++) for(const mesh of this.carMeshes[i].list){ mesh.count = counts[i]; mesh.instanceMatrix.needsUpdate = true; if(mesh.instanceColor) mesh.instanceColor.needsUpdate = true; }
    for(const mesh of this.leafMeshes){ mesh.count = nl; mesh.instanceMatrix.needsUpdate = true; }
    this.pax.end();
  }
  // dark fog in the tunnels and on the platforms (trains come out of the dark)
  fog(scene, camY){
    if(camY < DARK_TUNNEL_Y){ scene.fog.color.setRGB(0.035, 0.038, 0.042); scene.fog.near = 60; scene.fog.far = 480; }
  }

  // ---- riding ----------------------------------------------------------------
  // E on a platform: the open door within reach, or null
  boardable(x, feetY, z){ return this.lines.nearestOpenDoor(x, feetY, z); }
  board(door){
    const t = door.train; t.aboard = true;
    this.ride = { train: t, zt: door.zt, x: 0.9, yaw: null, camZt: null, camX: 0, camY: 1.7 };
    return this.pose();
  }
  // where the rider stands: feet world position and the car's yaw
  pose(){
    const R = this.ride, L = this.lines, { k, z } = L.carAt(R.zt), cp = L.carPose(R.train, k);
    const p = L.local(R.train, k, R.x, 0, z, cp);
    return { x: p[0], y: p[1], z: p[2], carYaw: cp.yaw, cp };
  }
  canAlight(){ const t = this.ride && this.ride.train; return !!t && t.mode !== 'run' && t.door > 0.9; }
  alight(){
    const R = this.ride; if(!R || !this.canAlight()) return null;
    const p = this.lines.alightPoint(R.train, R.zt);
    R.train.aboard = false; this.ride = null; return p;
  }
  // walking in the train: move (world x,z per second) -> new feet position
  walk(dt, mx, mz){
    const R = this.ride, L = this.lines, { k } = L.carAt(R.zt), cp = L.carPose(R.train, k);
    // world move -> car frame (x left, z forward)
    const lx = mx * cp.lx + mz * cp.lz, lz = mx * cp.fx + mz * cp.fz;
    let zt = R.zt + lz * dt, x = R.x + lx * dt;
    const lim = TRAIN.cars * TRAIN.carLen / 2 - (TRAIN.carLen / 2 - 9.4) - 0.45;
    zt = Math.max(-lim, Math.min(lim, zt));
    const { z } = L.carAt(zt), nearDoor = TRAIN.doors.some(d => Math.abs(z - d) < TRAIN.doorWidth / 2 - 0.15);
    const joint = Math.abs(z) > TRAIN.body / 2 - 0.35;
    const xm = joint ? 0.32 : nearDoor ? IN - 0.3 : IN - 0.46 - 0.3;
    R.zt = zt; R.x = Math.max(-xm, Math.min(xm, x));
    return this.pose();
  }
  label(){ return this.ride ? this.lines.rideLabel(this.ride.train) : ''; }
  // camera inside the train: the spring arm, kept in the car (train frame)
  camera(cam, dt, yaw, pitch, dist){
    const R = this.ride, L = this.lines, me = this.pose();
    const head = [me.x, me.y + 1.55, me.z], cp = me.cp;
    const d = Math.min(dist, 3.2);
    const wx = Math.sin(yaw) * Math.cos(pitch) * d, wz = Math.cos(yaw) * Math.cos(pitch) * d, wy = Math.sin(pitch) * d;
    // to the car frame
    let cx = R.x + wx * cp.lx + wz * cp.lz, cz = R.zt + wx * cp.fx + wz * cp.fz, cy = 1.55 + wy;
    const lim = TRAIN.cars * TRAIN.carLen / 2 - (TRAIN.carLen / 2 - 9.4) - 0.3;
    cz = Math.max(-lim, Math.min(lim, cz));
    const { z } = L.carAt(cz), joint = Math.abs(z) > TRAIN.body / 2 - 0.4;
    const xm = joint ? 0.45 : IN - 0.25; cx = Math.max(-xm, Math.min(xm, cx)); cy = Math.max(0.5, Math.min(TRAIN.ceiling - 0.2, cy));
    if(R.camZt === null || Math.abs(R.camZt - cz) > 8){ R.camZt = cz; R.camX = cx; R.camY = cy; }
    const a = Math.min(1, dt * 10); R.camZt += (cz - R.camZt) * a; R.camX += (cx - R.camX) * a; R.camY += (cy - R.camY) * a;
    const c = L.carAt(R.camZt), p = L.local(R.train, c.k, R.camX, R.camY, c.z);
    cam.position.set(p[0], p[1], p[2]); cam.lookAt(head[0], head[1], head[2]);
    return head;
  }
}
