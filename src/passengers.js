import * as THREE from 'three';
import { TRAIN } from './config/train.js';
// Passengers in the MRT cars (old underground trains in src/train.js and the
// island-wide network in src/mrt.js). Self-made box figures, instanced: one
// mesh for skin, hair, trousers and shoes (vertex colours), one for the tops
// (white vertex colour times a colour per instance). A car's passengers come
// from a fixed layout per seed, in the car frame of buildCar (src/train.js):
// x across the car, y up from the car floor, z along the car (+z = front).

const _c = new THREE.Color();
const lin = h => { _c.setHex(h); return [_c.r, _c.g, _c.b]; };
const SKIN = [0xe6c3a0, 0xd8b08c, 0xc99a74, 0xb88660].map(lin);
const HAIR = [0x1d1a18, 0x2b2420, 0x3d3127, 0x55504c].map(lin);
const PANTS = [0x23262c, 0x2f3a4f, 0x4a4b4f, 0x5b4f43, 0x1f2a3a].map(lin);
export const TOPS = [0xf2f2f0, 0x24272c, 0x8a2f35, 0x2f5f9a, 0x3f7a55, 0xd9b44a, 0x7a7f88, 0xc96a8a, 0x5a4a8a, 0xe08a3c].map(h => new THREE.Color(h));

// box with outward faces; c = [r,g,b]; shades per face (top, x sides, z sides, bottom)
function box(P, x0, x1, y0, y1, z0, z1, c){
  const sh = [1, 0.82, 0.9, 0.6];
  const F = [
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], 0],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], 3],
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], 1],
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], 1],
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], 2],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 2],
  ];
  for (const [a, b, d, e, k] of F){
    const base = P.pos.length / 3;
    for (const q of [a, b, d, e]){ P.pos.push(...q); P.col.push(c[0] * sh[k], c[1] * sh[k], c[2] * sh[k]); }
    P.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}
function geo(P){
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P.pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(P.col, 3));
  g.setIndex(P.idx); g.computeVertexNormals(); g.computeBoundingSphere(); return g;
}
// one figure facing +z, feet (or seat) at y = 0 under the hips; v picks colours
function figure(seated, v){
  const body = { pos: [], col: [], idx: [] }, top = { pos: [], col: [], idx: [] };
  const skin = SKIN[v % 4], hair = HAIR[(v >> 2) % 4], pants = PANTS[(v >> 1) % 5], shoe = [0.05, 0.05, 0.06], W = [1, 1, 1];
  if (seated){
    // seat top at 0.44 m: thighs forward, shins down to the floor
    for (const s of [-1, 1]){
      box(body, s * 0.02, s * 0.17, 0.44, 0.6, -0.05, 0.42, pants);
      box(body, s * 0.03, s * 0.16, 0.06, 0.46, 0.32, 0.46, pants);
      box(body, s * 0.03, s * 0.16, 0, 0.07, 0.3, 0.56, shoe);
      box(top, s * 0.19, s * 0.27, 0.66, 1.1, -0.04, 0.12, W);            // upper arms
      box(body, s * 0.13, s * 0.24, 0.6, 0.68, 0.1, 0.36, skin);          // forearms on the lap
    }
    box(top, -0.2, 0.2, 0.58, 1.15, -0.13, 0.11, W);
    box(body, -0.06, 0.06, 1.15, 1.2, -0.05, 0.05, skin);
    box(body, -0.1, 0.1, 1.2, 1.42, -0.1, 0.12, skin);
    box(body, -0.11, 0.11, 1.35, 1.46, -0.12, 0.08, hair);
  } else {
    for (const s of [-1, 1]){
      box(body, s * 0.02, s * 0.16, 0.06, 0.9, -0.07, 0.07, pants);
      box(body, s * 0.02, s * 0.16, 0, 0.07, -0.08, 0.16, shoe);
      box(top, s * 0.19, s * 0.27, 1.0, 1.44, -0.06, 0.06, W);
    }
    // one hand up on the rail, the other down
    box(body, 0.2, 0.27, 1.44, 1.92, -0.04, 0.04, skin);
    box(body, -0.27, -0.2, 0.78, 1.0, -0.04, 0.04, skin);
    box(top, -0.2, 0.2, 0.86, 1.48, -0.12, 0.1, W);
    box(body, -0.06, 0.06, 1.48, 1.54, -0.05, 0.05, skin);
    box(body, -0.1, 0.1, 1.54, 1.76, -0.1, 0.12, skin);
    box(body, -0.11, 0.11, 1.69, 1.8, -0.12, 0.08, hair);
  }
  return { body: geo(body), top: geo(top) };
}

const KINDS = 4;          // colour variants of skin / hair / trousers per pose
// small seeded random
const rnd = s => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);

// where passengers sit and stand in a car (car frame, z scaled by zs):
// [{ x, z, yaw, seated, kind, top }]
export function carLayout(seed, cab, zs = 1, seated = 10, standing = 6){
  const R = rnd(seed * 7919 + 17), half = TRAIN.body / 2, IN = TRAIN.width / 2 - 0.08, dw = TRAIN.doorWidth / 2;
  const doors = TRAIN.doors.map(d => [d - dw, d + dw]);
  const z0 = cab === -1 ? -9.4 : -half + 0.05, z1 = cab === 1 ? 9.4 : half - 0.05;
  const es = [z0, ...doors.flat(), z1], segs = [];
  for (let i = 0; i + 1 < es.length; i += 2) if (es[i + 1] - es[i] > 1.2) segs.push([es[i] + 0.35, es[i + 1] - 0.35]);
  const seats = [];
  for (const s of [-1, 1]) for (const [a, b] of segs) for (let z = a + 0.25; z <= b - 0.2; z += 0.6) seats.push([s, z]);
  const out = [];
  for (let i = 0; i < seated && seats.length; i++){
    const [s, z] = seats.splice(Math.floor(R() * seats.length), 1)[0];
    out.push({ x: s * (IN - 0.24), z: z * zs, yaw: s > 0 ? -Math.PI / 2 : Math.PI / 2, seated: true, kind: Math.floor(R() * KINDS), top: Math.floor(R() * TOPS.length) });
  }
  for (let i = 0; i < standing; i++){
    const d = TRAIN.doors[Math.floor(R() * TRAIN.doors.length)];
    out.push({ x: (R() - 0.5) * 1.1, z: (d + (R() - 0.5) * 2.2) * zs, yaw: R() * Math.PI * 2, seated: false, kind: Math.floor(R() * KINDS), top: Math.floor(R() * TOPS.length) });
  }
  return out;
}

// instanced passengers: begin(), add(carMatrix, layout), end()
export class Passengers {
  constructor(max, makeMat = () => new THREE.MeshLambertMaterial({ vertexColors: true })){
    this.group = new THREE.Group(); this.group.name = 'passengers';
    this.sets = [];
    const bodyMat = makeMat(), topMat = makeMat();
    for (const seated of [true, false]) for (let v = 0; v < KINDS; v++){
      const f = figure(seated, v * 5 + 3), n = Math.ceil(max / KINDS);
      const body = new THREE.InstancedMesh(f.body, bodyMat, n), top = new THREE.InstancedMesh(f.top, topMat, n);
      top.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      for (const m of [body, top]){ m.count = 0; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.group.add(m); }
      this.sets.push({ seated, v, body, top, n, i: 0 });
    }
    this._m = new THREE.Matrix4(); this._l = new THREE.Matrix4();
  }
  set renderOrder(o){ for (const s of this.sets){ s.body.renderOrder = o; s.top.renderOrder = o; } }
  begin(){ for (const s of this.sets) s.i = 0; }
  // car: Matrix4 of the car frame (floor at y = 0); lift: floor above the matrix origin
  add(car, layout, lift = 0){
    const m = this._m, l = this._l;
    for (const p of layout){
      const s = this.sets[(p.seated ? 0 : KINDS) + p.kind]; if (s.i >= s.n) continue;
      l.makeRotationY(p.yaw); l.setPosition(p.x, lift, p.z); m.multiplyMatrices(car, l);
      s.body.setMatrixAt(s.i, m); s.top.setMatrixAt(s.i, m); s.top.setColorAt(s.i, TOPS[p.top]); s.i++;
    }
  }
  // one standing figure at a world matrix (feet at its origin, facing +z of
  // the matrix): platform crowds and passengers walking through the doors
  addOne(m, kind, top){
    const s = this.sets[KINDS + (kind % KINDS)]; if (s.i >= s.n) return;
    s.body.setMatrixAt(s.i, m); s.top.setMatrixAt(s.i, m); s.top.setColorAt(s.i, TOPS[top % TOPS.length]); s.i++;
  }
  end(){
    for (const s of this.sets){ for (const m of [s.body, s.top]){ m.count = s.i; m.instanceMatrix.needsUpdate = true; } s.top.instanceColor.needsUpdate = true; }
  }
}
