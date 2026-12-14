// Real-data drivability test (npm run test-drive). Builds every chunk at near
// LOD from the actual OSM data, the way the browser does, puts its physics
// colliders (buildings + 15 cm sidewalks) into Rapier, then:
//  1. casts a ray down on every drivable road centreline (every 2 m) and
//     counts samples where something stands on the road (a building, or a
//     sidewalk slab covering the carriageway);
//  2. drives the player car (Kenney sedan: wheel / chassis numbers from the
//     model, same suspension as main.js) along minor streets and checks that
//     it gets through;
//  3. drives the car over a 15 cm curb from rest and at an angle.
// It does NOT show what the screen looks like.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { StreetNetwork, setNetwork } from '../src/streets.js';
import { CityStreamer } from '../src/city.js';
import { HANDLING } from '../src/config/handling.js';
import { createCar } from '../src/vehicle/carPhysics.js';
import { sedanGeometry } from './car-geom.mjs';

const ctx = new Proxy({}, { get: (t, k) => k in t ? t[k] : (k === 'measureText' ? () => ({ width: 10 }) :
  k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
  set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
globalThis.fetch = async url => {
  const buf = readFileSync(join(root, 'public', String(url)));
  return { ok: true, json: async () => JSON.parse(buf.toString('utf8')),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
};
console.warn = () => {};
const net = new StreetNetwork(JSON.parse(readFileSync(join(root, 'public/data/network.json'), 'utf8')));
setNetwork(net);
await RAPIER.init();
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };

// --- the player car as driven in main.js: Kenney sedan geometry read from
// sedan.glb (tools/car-geom.mjs, same formula as src/playercar.js) and the
// 國民轎車 handling with src/vehicle/carPhysics.js ---
const GEOM = sedanGeometry(), H = HANDLING.sedan;
console.log(`car: ${GEOM.width.toFixed(2)} m wide, wheel radius ${GEOM.wheelRadius.toFixed(3)} m, chassis bottom ${GEOM.chassis.y0.toFixed(2)} m`);
function makeCar(world, x, z, yaw, y = 0) {
  const c = createCar(RAPIER, world, GEOM, H, { x, y, z, yaw });
  return { body: c.body, phys: c.phys };
}
const yawOf = q => Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
// Drive along a polyline like a careful player: steer at a point 5 m ahead
// on the street (pure pursuit), and if the car stops against something,
// back up for a second with the wheel turned the other way, then go on.
function drive(world, car, path, secs, maxSpeed = 8) {
  const cum = [0]; for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const total = cum.at(-1);
  const at = d => { d = Math.min(total, Math.max(0, d)); let i = 1; while (i < cum.length - 1 && cum[i] < d) i++;
    const t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t]; };
  const project = (x, z) => { let best = 1e9, bd = 0;
    for (let i = 1; i < path.length; i++) { const [ax, az] = path[i - 1], [bx, bz] = path[i], dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L)), e = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (e < best) { best = e; bd = cum[i - 1] + t * Math.sqrt(L); } } return bd; };
  let reverse = 0, slow = 0, recoveries = 0, steer = 0;
  for (let s = 0; s < secs * 60; s++) {
    const t = car.body.translation(), along = project(t.x, t.z);
    if (total - along < 3) return { ok: true, recoveries };
    const [tx, tz] = at(along + 5);
    const yaw = yawOf(car.body.rotation());
    let d = Math.atan2(tx - t.x, tz - t.z) - yaw; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    const v = Math.abs(car.phys.forwardSpeed);
    if (reverse > 0) { reverse--; steer = -Math.sign(d); }
    else steer = Math.max(-1, Math.min(1, d * 3));
    const input = reverse > 0 ? { throttle: 0, brake: 1, steer, handbrake: false }
      : { throttle: v < maxSpeed ? 1 : 0, brake: v > maxSpeed + 2 ? 0.5 : 0, steer, handbrake: false };
    car.phys.step(1 / 60, input); world.step();
    if (reverse === 0 && s > 60 && car.phys.gear > 0) { if (v < 0.3) slow++; else slow = 0;
      if (slow > 90) { slow = 0; reverse = 75; recoveries++;
        if (recoveries > 4) { const touch = []; world.contactPairsWith(car.body.collider(0), o => touch.push(o.handle));
          return { ok: false, at: car.body.translation(), touch, along: along.toFixed(0) + '/' + total.toFixed(0) }; } } }
  }
  return { ok: false, at: car.body.translation(), timeout: true, along: project(car.body.translation().x, car.body.translation().z).toFixed(0) + '/' + total.toFixed(0) };
}

// --- 3. curb test on a flat world with a 15 cm sidewalk slab ---
{
  for (const ang of [0, 35, 65]) {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.createCollider(RAPIER.ColliderDesc.cuboid(200, 0.5, 200).setTranslation(0, -0.5, 0).setFriction(1));
    world.createCollider(RAPIER.ColliderDesc.cuboid(60, 0.075, 20).setTranslation(0, 0.075, 26).setFriction(0.9));
    const a = ang * Math.PI / 180, car = makeCar(world, 0, 2, a);
    const end = [Math.sin(a) * 30, 2 + Math.cos(a) * 30];
    const r = drive(world, car, [[0, 2], end], 12, 3);   // crawl: 3 m/s, starts from rest
    const t = car.body.translation();
    check(r.ok && t.y > 0.9, `15 cm curb at ${ang}°, from rest at walking speed: car ends on the sidewalk (y ${t.y.toFixed(2)})`);
  }
}

// --- build all near-LOD colliders of the real city ---
const st = new CityStreamer(new THREE.Scene(), {});
await st.loadIndex();
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
const groundHandle = world.createCollider(RAPIER.ColliderDesc.cuboid(3000, 0.5, 3000).setTranslation(0, -0.5, 0).setFriction(1)).handle;
const buildingHandles = new Set();
let nCol = 0;
for (const c of st.index.chunks) {
  const e = await st.buildChunk(c, 0, false);
  for (const cd of e.colliders) {
    let col;
    if (cd.trimesh) col = world.createCollider(RAPIER.ColliderDesc.trimesh(cd.trimesh.vertices, cd.trimesh.indices).setFriction(0.9));
    else col = world.createCollider(RAPIER.ColliderDesc.cuboid(cd.hx, cd.h / 2, cd.hz).setTranslation(cd.x, cd.h / 2, cd.z).setFriction(0.9));
    if (cd.buildings || !cd.trimesh) buildingHandles.add(col.handle);
    nCol++;
  }
}
world.step();
console.log('colliders', nCol);

// --- 1. what stands on the road centrelines ---
const byClass = {};
const bridgeNear = (x, z) => { const n = net.nearest(x, z, r => r.bridge, 20); return n && n.dist < 12; };
for (const r of net.roads) {
  if (!r.drivable || r.bridge) continue;
  const s = byClass[r.highway] ??= { n: 0, bld: 0, curb: 0 };
  for (let i = 1; i < r.pts.length; i++) {
    const [ax, az] = r.pts[i - 1], [bx, bz] = r.pts[i], L = Math.hypot(bx - ax, bz - az);
    for (let d = 0; d < L; d += 2) {
      const x = ax + (bx - ax) * d / L, z = az + (bz - az) * d / L;
      if (bridgeNear(x, z)) continue;
      const hit = world.castRay(new RAPIER.Ray({ x, y: 80, z }, { x: 0, y: -1, z: 0 }), 100, true);
      s.n++;
      if (!hit) continue;
      const y = 80 - hit.timeOfImpact;
      if (buildingHandles.has(hit.collider.handle) && y > 0.5) s.bld++;
      else if (y > 0.05 && y < 0.5) s.curb++;
    }
  }
}
for (const [k, s] of Object.entries(byClass).sort((a, b) => b[1].n - a[1].n)) {
  const pb = 100 * s.bld / s.n, pc = 100 * s.curb / s.n;
  console.log(`  ${k.padEnd(14)} samples ${String(s.n).padStart(6)}  building on road ${pb.toFixed(2)}%  sidewalk on road ${pc.toFixed(2)}%`);
}
const all = Object.values(byClass).reduce((a, s) => ({ n: a.n + s.n, bld: a.bld + s.bld }), { n: 0, bld: 0 });
check(all.bld / all.n < 0.01, `building colliders on drivable road centrelines: ${(100 * all.bld / all.n).toFixed(2)}% (limit 1%)`);

// --- 2. drive the real car along minor streets ---
let rng = 12345; const rand = () => (rng = (rng * 1103515245 + 12345) % 2147483648) / 2147483648;
const minor = net.roads.filter(r => r.drivable && !r.bridge && ['residential', 'service', 'unclassified', 'living_street'].includes(r.highway));
let tried = 0, ok = 0; const stuckAt = [];
for (let n = 0; n < 1000 && tried < 150; n++) {
  const r = minor[Math.floor(rand() * minor.length)];
  // a 40 m stretch of this street
  const path = []; let acc = 0;
  for (let i = 0; i < r.pts.length; i++) { if (i) acc += Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]);
    path.push(r.pts[i]); if (acc > 40) break; }
  if (acc < 25) continue;
  if (path.some(([x, z]) => bridgeNear(x, z))) continue;
  tried++;
  const yaw = Math.atan2(path[1][0] - path[0][0], path[1][1] - path[0][1]);
  const car = makeCar(world, path[0][0], path[0][1], yaw);
  const res = drive(world, car, path, 30);
  world.removeRigidBody(car.body);
  if (res.ok) ok++; else {
    stuckAt.push(`${r.name || r.highway} #${r.id} (${res.at.x.toFixed(0)},${res.at.z.toFixed(0)})`);
    if (process.env.DEBUG) console.log('   ', r.id, r.highway, 'w', r.w, 'stopped at', res.along, res.timeout ? 'timeout' : 'blocked',
      res.touch ? JSON.stringify(res.touch.map(h => buildingHandles.has(h) ? 'building' : h === groundHandle ? 'ground' : 'sidewalk')) : '');
  }
}
console.log('  stuck on:', stuckAt.slice(0, 12).join('; ') || 'none');
check(ok / tried >= 0.95, `car drives through ${ok}/${tried} sampled minor-street stretches (limit 95%)`);
console.log(fail ? `\n${fail} FAIL` : '\nall PASS');
process.exit(fail ? 1 : 0);
