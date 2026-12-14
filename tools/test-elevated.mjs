// Elevated roads, overpasses and stairs (npm run test-elevated). Builds
// src/elevated.js from the real OSM network, puts its collider into Rapier
// on a flat ground, then:
//  1. drives the player car (same geometry and handling as main.js) up
//     every on-ramp that starts on the street and on along the deck, and
//     down every off-ramp that ends on the street;
//  2. steers the car into a parapet at an angle: it must stay on the deck;
//  3. walks the player (same Rapier character controller settings as
//     main.js) up the stairs of each overpass, across, and down the other
//     side, or back down where the overpass has one stair;
//  4. checks there is head room under the overpasses and the elevated roads.
// It does NOT show what the screen looks like.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { StreetNetwork, setNetwork } from '../src/streets.js';
import { buildElevated } from '../src/elevated.js';
import { HANDLING } from '../src/config/handling.js';
import { createCar } from '../src/vehicle/carPhysics.js';
import { sedanGeometry } from './car-geom.mjs';

const ctx = new Proxy({}, { get: (t, k) => k in t ? t[k] : (k === 'measureText' ? () => ({ width: 10 }) :
  k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
  set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
console.warn = () => {};
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const net = new StreetNetwork(JSON.parse(readFileSync(join(root, 'public/data/network.json'), 'utf8')));
setNetwork(net);
await RAPIER.init();
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };

const el = buildElevated(new THREE.Scene(), net);
const S = el.stats;
check(S.roads > 40 && S.footbridges >= 3 && S.stairs >= 3,
  `built ${S.roads} elevated road pieces, ${S.footbridges} pedestrian bridges, ${S.stairs} stairs (${S.steps} steps)`);
const tri = el.colliders.reduce((n, c) => n + c.trimesh.indices.length / 3, 0);
function newWorld() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(4000, 0.5, 4000).setTranslation(0, -0.5, 0).setFriction(1));
  for (const c of el.colliders) world.createCollider(RAPIER.ColliderDesc.trimesh(c.trimesh.vertices, c.trimesh.indices).setFriction(0.9));
  return world;
}
let world = newWorld();
check(tri > 0, `one collider, ${tri} triangles`);

// walls (steep triangles) near a point, by what they belong to: printed when a drive fails
function wallsNear(x, y, z, r = 4) {
  const out = new Map();
  for (const c of el.colliders) { const v = c.trimesh.vertices, ix = c.trimesh.indices;
    for (let t = 0; t < ix.length / 3; t++) {
      const a = ix[3 * t] * 3, b = ix[3 * t + 1] * 3, d = ix[3 * t + 2] * 3;
      const cx = (v[a] + v[b] + v[d]) / 3, cy = (v[a + 1] + v[b + 1] + v[d + 1]) / 3, cz = (v[a + 2] + v[b + 2] + v[d + 2]) / 3;
      if (Math.hypot(cx - x, cz - z) > r || cy < y - 1.5 || cy > y + 2) continue;
      const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[d] - v[a], wy = v[d + 1] - v[a + 1], wz = v[d + 2] - v[a + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, nl = Math.hypot(nx, ny, nz) || 1;
      if (Math.abs(ny / nl) > 0.7) continue;
      const k = c.tags?.[t] ?? '?'; out.set(k, (out.get(k) ?? 0) + 1);
    } }
  return [...out].map(([k, n]) => `${k}×${n}`).join(', ') || 'none';
}
// ---- helpers ----
const GEOM = sedanGeometry(), H = HANDLING.sedan;
const yawOf = q => Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.6;
const bridges = net.roads.filter(r => r.bridge && r.drivable && r.h);
// follow connected elevated road pieces from `r` (forwards) for about `len` m
// the middle of the deck built for road r (el.lanes), without the short
// extension at an elevated end
function lane(r) {
  let L = el.lanes.get(r.id); if (!L) return { pts: r.pts.map(p => [p[0], p[1]]), hs: [...r.h] };
  const near = (a, p) => Math.hypot(a[3] - p[0], a[4] - p[1]) < 0.2;
  if (!near(L[0], r.pts[0]) && L.length > 2) L = L.slice(1);
  if (!near(L.at(-1), r.pts.at(-1)) && L.length > 2) L = L.slice(0, -1);
  return { pts: L.map(q => [q[0], q[1]]), hs: L.map(q => q[2]) };
}
const joinLanes = roads => { const pts = [], hs = [];
  for (const r of roads) { const l = lane(r); const k = pts.length ? 1 : 0; pts.push(...l.pts.slice(k)); hs.push(...l.hs.slice(k)); }
  return { pts, hs, ids: roads.map(r => r.id) }; };
const roadLen = r => r.pts.slice(1).reduce((L, q, i) => L + Math.hypot(q[0] - r.pts[i][0], q[1] - r.pts[i][1]), 0);
// follow connected elevated road pieces from `r` (forwards) for about `len` m
function chain(r, len) {
  const roads = [r]; let L = roadLen(r), cur = r, guard = 0;
  while (L < len && guard++ < 10) {
    const end = cur.pts.at(-1);
    const nxt = bridges.find(o => o !== cur && same(o.pts[0], end) && Math.min(...o.h) > 3);
    if (!nxt) break;
    roads.push(nxt); L += roadLen(nxt); cur = nxt;
  }
  return joinLanes(roads);
}
function back(r, len) { // elevated pieces leading into r, then r
  const roads = [r]; let L = 0, cur = r, guard = 0;
  while (L < len && guard++ < 10) {
    // a deck piece, or the ramp climbing to it from the street (then stop)
    const prv = bridges.find(o => o !== cur && same(o.pts.at(-1), cur.pts[0]) && (Math.min(...o.h) > 3 || o.h.at(-1) > 3));
    if (!prv) break;
    roads.unshift(prv); L += roadLen(prv); cur = prv;
    if (Math.min(...prv.h) <= 3) break;
  }
  return joinLanes(roads);
}
const heightOn = (path, x, z) => { let best = 1e9, y = 0;
  for (let i = 1; i < path.pts.length; i++) { const [ax, az] = path.pts[i - 1], [bx, bz] = path.pts[i], dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L)), e = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (e < best) { best = e; y = path.hs[i - 1] + (path.hs[i] - path.hs[i - 1]) * t; } } return y; };
const pathLen = path => path.pts.slice(1).reduce((L, q, i) => L + Math.hypot(q[0] - path.pts[i][0], q[1] - path.pts[i][1]), 0);
// pure pursuit along the path; returns how far it got and the lowest body
// height relative to the deck under it
function drive(path, secs, maxSpeed) {
  const p = path.pts, cum = [0]; for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const total = cum.at(-1);
  const at = d => { d = Math.min(total, Math.max(0, d)); let i = 1; while (i < cum.length - 1 && cum[i] < d) i++;
    const t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t]; };
  const project = (x, z) => { let best = 1e9, bd = 0;
    for (let i = 1; i < p.length; i++) { const [ax, az] = p[i - 1], [bx, bz] = p[i], dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L)), e = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (e < best) { best = e; bd = cum[i - 1] + t * Math.sqrt(L); } } return bd; };
  const [x0, z0] = p[0], [x1, z1] = at(4);
  const c = createCar(RAPIER, world, GEOM, H, { x: x0, y: path.hs[0], z: z0, yaw: Math.atan2(x1 - x0, z1 - z0) });
  let lowest = 1e9, highest = -1e9, along = 0; const trace = [];
  for (let s = 0; s < secs * 60; s++) {
    const t = c.body.translation(); along = project(t.x, t.z);
    if (s % 6 === 0) trace.push([+t.x.toFixed(2), +t.y.toFixed(2), +t.z.toFixed(2)]);
    if (s > 30) { // body centre above the surface right under it (a ray from 1 m above the centre)
      const hit = world.castRay(new RAPIER.Ray({ x: t.x, y: t.y + 1, z: t.z }, { x: 0, y: -1, z: 0 }), 30, true, undefined, undefined, undefined, c.body);
      if (hit) { const toi = hit.timeOfImpact ?? hit.toi; lowest = Math.min(lowest, t.y - (t.y + 1 - toi)); }
      highest = Math.max(highest, t.y); }
    if (total - along < 4) break;
    // a driver: looks further ahead the faster it goes, keeps to the speed
    const v = Math.abs(c.phys.forwardSpeed);
    const [tx, tz] = at(along + 5 + 0.5 * v);
    let d = Math.atan2(tx - t.x, tz - t.z) - yawOf(c.body.rotation()); while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    c.phys.step(1 / 60, { throttle: v < maxSpeed ? 1 : 0, brake: v > maxSpeed + 1 ? 0.6 : 0, steer: Math.max(-1, Math.min(1, d * 2.2)), handbrake: false });
    world.step();
  }
  const end = c.body.translation();
  // what the body is touching (printed when the drive fails)
  const touch = [];
  world.contactPairsWith(c.collider, other => world.contactPair(c.collider, other, (m, flipped) => {
    for (let k = 0; k < m.numSolverContacts(); k++) { const q = m.solverContactPoint(k); const nn = m.normal();
      touch.push(`(${q.x.toFixed(1)},${q.y.toFixed(1)},${q.z.toFixed(1)} n ${(flipped ? -1 : 1) * nn.x.toFixed(2)},${((flipped ? -1 : 1) * nn.y).toFixed(2)},${((flipped ? -1 : 1) * nn.z).toFixed(2)})`); }
  }));
  end.touch = touch.slice(0, 4).join(' ');
  world.removeRigidBody(c.body);
  return { along, total, lowest, highest, end, trace, path };
}

// ---- 1. ramps ----
const FAILS = [];
const onRamps = bridges.filter(r => r.h[0] === 0 && r.h.at(-1) >= 6);
const offRamps = bridges.filter(r => r.h.at(-1) === 0 && r.h[0] >= 6);
let rampsOk = 0, worst = '';
const rampLog = [];
for (const r of onRamps) {
  const path = chain(r, 400);
  const res = drive(path, 30 + pathLen(path) / 12, 16);
  const ok = res.total - res.along < 6 && res.lowest > 0.2;
  if (!ok) FAILS.push({ name: 'up ' + (r.name || r.id), ...res });
  if (ok) rampsOk++; else worst += ` ${r.name || r.id}(${res.along.toFixed(0)}/${res.total.toFixed(0)} m, low ${res.lowest.toFixed(2)}, at ${res.end.x.toFixed(0)},${res.end.y.toFixed(1)},${res.end.z.toFixed(0)} walls: ${wallsNear(res.end.x, res.end.y, res.end.z)} touching ${res.end.touch || 'nothing'})`;
  rampLog.push(`${r.name || r.id} ${res.along.toFixed(0)} m top ${res.highest.toFixed(1)} m`);
}
check(rampsOk === onRamps.length, `drove up ${rampsOk}/${onRamps.length} on-ramps from the street and on along the deck at 16 m/s; never sank into the deck${worst ? ':' + worst : ''}`);
console.log('   ' + rampLog.join('; '));
let offOk = 0; worst = '';
for (const r of offRamps) { if (process.env.ONLY && String(r.id) !== process.env.ONLY) continue;
  const path = back(r, 300);
  const res = drive(path, 30 + pathLen(path) / 12, 16);
  const ok = res.total - res.along < 6 && res.lowest > 0.2;
  if (!ok) FAILS.push({ name: 'down ' + (r.name || r.id), ...res });
  if (ok) offOk++; else worst += ` ${r.name || r.id}(${res.along.toFixed(0)}/${res.total.toFixed(0)} m, low ${res.lowest.toFixed(2)}, at ${res.end.x.toFixed(0)},${res.end.y.toFixed(1)},${res.end.z.toFixed(0)} walls: ${wallsNear(res.end.x, res.end.y, res.end.z)} touching ${res.end.touch || 'nothing'})`;
}
check(offOk === offRamps.length, `drove down ${offOk}/${offRamps.length} off-ramps from the deck to the street${worst ? ':' + worst : ''}`);

// ---- 2. parapet ----
{
  const main = bridges.filter(r => r.layer === 2 && Math.min(...r.h) >= 12).sort((a, b) => b.pts.length - a.pts.length)[0];
  let fell = 0, n = 0;
  for (const side of [1, -1]) for (const ang of [20, 45]) {
    const [a, b] = [main.pts[0], main.pts[1]];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), dx = (b[0] - a[0]) / L, dz = (b[1] - a[1]) / L;
    const sx = a[0] + dx * Math.min(40, L / 2), sz = a[1] + dz * Math.min(40, L / 2);
    const yaw = Math.atan2(dx, dz) + side * ang * Math.PI / 180;
    const c = createCar(RAPIER, world, GEOM, H, { x: sx, y: main.h[0], z: sz, yaw });
    let min = 1e9;
    for (let s = 0; s < 360; s++) { c.phys.step(1 / 60, { throttle: 1, brake: 0, steer: 0, handbrake: false }); world.step(); if (s > 30) min = Math.min(min, c.body.translation().y); }
    n++; if (min < main.h[0] - 1) fell++;
    world.removeRigidBody(c.body);
  }
  check(fell === 0, `${main.name}: full throttle into the parapet at 20° and 45°, both sides: ${n - fell}/${n} stayed on the 13 m deck`);
}

// ---- 3. stairs on foot ----
function walker(x, y, z) {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y + 0.95, z));
  const col = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.34).setFriction(0.6), body);
  const cc = world.createCharacterController(0.02);
  cc.setSlideEnabled(true); cc.setMaxSlopeClimbAngle(45 * Math.PI / 180); cc.setMinSlopeSlideAngle(50 * Math.PI / 180);
  cc.enableAutostep(0.4, 0.25, true); cc.enableSnapToGround(0.45);
  return { body, col, cc, vy: 0 };
}
function walk(w, path, secs, speed = 3.6) {
  let i = 1, top = -1e9, minRel = 1e9;
  for (let s = 0; s < secs * 60 && i < path.length; s++) {
    const t = w.body.translation(), [tx, ty, tz] = path[i];
    const dx = tx - t.x, dz = tz - t.z, d = Math.hypot(dx, dz);
    if (d < 0.6) { i++; continue; }
    w.vy -= 9.81 / 60; if (w.vy < -1.2 && s < 5) w.vy = -1.2;
    w.cc.computeColliderMovement(w.col, { x: dx / d * speed / 60, y: w.vy / 60, z: dz / d * speed / 60 });
    const mv = w.cc.computedMovement();
    w.body.setNextKinematicTranslation({ x: t.x + mv.x, y: t.y + mv.y, z: t.z + mv.z });
    if (w.cc.computedGrounded() && w.vy < 0) w.vy = -1.2;
    world.step();
    const feet = w.body.translation().y - 0.95; top = Math.max(top, feet);
    // feet against the path's own height at the nearest point of the path
    const [px, py, pz] = path[Math.min(i, path.length - 1)], [qx, qy, qz] = path[i - 1];
    const sx = px - qx, sz = pz - qz, L = sx * sx + sz * sz || 1, u = Math.max(0, Math.min(1, ((t.x - qx) * sx + (t.z - qz) * sz) / L));
    minRel = Math.min(minRel, feet - (qy + (py - qy) * u));
  }
  return { reached: i >= path.length, top, minRel, at: w.body.translation() };
}
const stairsR = net.roads.filter(r => r.stairs && r.h);
const over = net.roads.filter(r => r.bridge && r.kind === 'overpass');
for (const ob of over) {
  const ends = stairsR.filter(s => ob.pts.some(p => same(p, s.pts[0]) || same(p, s.pts.at(-1))));
  if (!ends.length) continue;
  // stair from the ground up: ground end first
  const up = s => { const pts = s.pts.map((p, i) => [p[0], s.h[i], p[1]]); return s.h[0] > s.h.at(-1) ? pts.reverse() : pts; };
  const s1 = up(ends[0]);
  const top = s1.at(-1);
  let path;
  if (ends.length > 1) {
    const s2 = up(ends[1]).reverse();
    // across the deck from the top of one stair to the top of the other
    const i0 = ob.pts.findIndex(p => same(p, [top[0], top[2]])), i1 = ob.pts.findIndex(p => same(p, [s2[0][0], s2[0][2]]));
    const deck = (i0 <= i1 ? ob.pts.slice(i0, i1 + 1) : ob.pts.slice(i1, i0 + 1).reverse()).map((p, k) => [p[0], ob.h[0], p[1]]);
    path = [...s1, ...deck.slice(1), ...s2.slice(1)];
  } else {
    // up, along the deck to its far end, back, and down
    const far = ob.pts.map(p => [p[0], ob.h[0], p[1]]).sort((a, b) => Math.hypot(b[0] - top[0], b[2] - top[2]) - Math.hypot(a[0] - top[0], a[2] - top[2]))[0];
    path = [...s1, far, top, ...[...s1].reverse().slice(1)];
  }
  const w = walker(path[0][0], 0, path[0][2]);
  const r = walk(w, path, 120);
  check(r.reached && r.top > ob.h[0] - 0.3 && r.minRel > -0.4,
    `walked over the ${ob.name || 'overpass'} (${ob.id}): up ${ends.length > 1 ? 'one stair, across, down the other' : 'the stair, to the far end and back down'}; highest ${r.top.toFixed(2)} m (deck ${ob.h[0]} m), feet never more than ${(-Math.min(0, r.minRel)).toFixed(2)} m below the path${r.reached ? '' : ' — stopped at ' + [r.at.x, r.at.y, r.at.z].map(v => v.toFixed(1)).join(',')}`);
  world.removeRigidBody(w.body);
}
// handrails / parapets: walking sideways off the overpass deck is blocked
{
  let off = 0, n = 0;
  for (const ob of over) {
    const [a, b] = ob.pts; const L = Math.hypot(b[0] - a[0], b[1] - a[1]), nx = -(b[1] - a[1]) / L, nz = (b[0] - a[0]) / L;
    const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
    for (const side of [1, -1]) {
      const w = walker(mx, ob.h[0], mz);
      const r = walk(w, [[mx, ob.h[0], mz], [mx + side * nx * 6, ob.h[0], mz + side * nz * 6]], 3);
      n++; if (w.body.translation().y < ob.h[0] + 0.5) off++;
      world.removeRigidBody(w.body);
    }
  }
  check(off === 0, `walking straight at the parapet from the middle of each overpass deck: ${n - off}/${n} stayed on the deck`);
}
// small bridges over ditches: walk across
{
  const low = net.roads.filter(r => r.bridge && r.kind === 'low');
  let ok = 0;
  for (const b of low) {
    const [a, c] = [b.pts[0], b.pts.at(-1)], L = Math.hypot(c[0] - a[0], c[1] - a[1]), dx = (c[0] - a[0]) / L, dz = (c[1] - a[1]) / L;
    const w = walker(a[0] - dx * 3, 0, a[1] - dz * 3);
    const r = walk(w, [[a[0] - dx * 3, 0, a[1] - dz * 3], [c[0] + dx * 3, 0, c[1] + dz * 3]], 10);
    if (r.reached) ok++;
    world.removeRigidBody(w.body);
  }
  check(ok === low.length, `walked across ${ok}/${low.length} small bridges over ditches (deck 0.1 m)`);
}

// ---- 4. head room ----
// Along every street at ground level, look straight up: where a deck, a ramp
// or a pier cap is overhead, a truck (4.5 m) must fit under it. A hit lower
// than 2.5 m is something standing in the street (a pier or a ramp foot).
{
  let minClear = 1e9, where = '', blocked = [], landings = 0;
  // where a ramp comes down onto a street (its foot is a point of the street),
  // its last metres lie on the street's lanes: driving into that is driving
  // onto the ramp, not into a wall
  const feet = [];
  for (const r of bridges) { if (r.h[0] === 0) feet.push(r.pts[0]); if (r.h.at(-1) === 0) feet.push(r.pts.at(-1)); }
  const feetOn = r => feet.filter(f => r.pts.some(q => Math.hypot(q[0] - f[0], q[1] - f[1]) < 1.5));
  for (const r of net.roads) {
    if (!r.drivable || r.bridge || (r.layer ?? 0) < 0 || r.highway === 'service') continue;
    const P = r.pts;
    for (let i = 1; i < P.length; i++) {
      const dx = P[i][0] - P[i - 1][0], dz = P[i][1] - P[i - 1][1], L = Math.hypot(dx, dz);
      for (let s = 1.5; s < L - 1.5; s += 3) {
        const x = P[i - 1][0] + dx * s / L, z = P[i - 1][1] + dz * s / L;
        const hit = world.castRayAndGetNormal(new RAPIER.Ray({ x, y: 0.1, z }, { x: 0, y: 1, z: 0 }), 20, true);
        if (!hit) continue;
        const c = hit.timeOfImpact + 0.1;
        if (c < 0.6 && Math.abs(hit.normal.y) > 0.8 && feetOn(r).some(f => Math.hypot(f[0] - x, f[1] - z) < 25)) { landings++; continue; }
        if (c < 2.5) { blocked.push(`${r.name || r.id} @ ${x.toFixed(0)},${z.toFixed(0)} ${c.toFixed(1)} m`); continue; }
        if (c < minClear) { minClear = c; where = `${r.name || r.id} @ ${x.toFixed(0)},${z.toFixed(0)}`; }
      }
    }
  }
  check(minClear >= 4.5, `head room over the streets under overpasses and elevated roads: lowest ${minClear.toFixed(2)} m (${where})`);
  check(blocked.length === 0, `nothing low standing in a street under the decks (ramp feet lying on the street they land on: ${landings} points; other: ${blocked.length}${blocked.length ? ': ' + blocked.slice(0, +(process.env.NB||6)).join('; ') : ''})`);
}

if (process.env.ELEV_DUMP) (await import('node:fs')).writeFileSync(process.env.ELEV_DUMP, JSON.stringify(FAILS));
console.log(fail ? `\n${fail} FAIL` : '\nall PASS');
process.exit(fail ? 1 : 0);
