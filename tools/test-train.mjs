// MRT train test (node + Rapier, no browser). Uses src/trainline.js (the
// train timetable and track geometry) and src/metro.js (stations, platform
// screen doors and their colliders), the same way main.js and src/train.js do.
// Checks:
//  1. at every stop, each of the train's doors stands in front of a platform
//     screen door gap (and every gap has a train door);
//  2. the tracks are smooth (curve radius, grade) and the two tracks of a line
//     never touch;
//  3. the walker cannot walk off the platform edge through the screen doors;
//  4. on every track: stand on the platform at a screen door, wait for a
//     train with open doors, board it, ride to the next station, get off; the
//     get-off point is on that station's platform floor, free of walls;
//  5. at the last station on the map the doors stay open while aboard.
// It does NOT show what the screen looks like.
import RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { Metro } from '../src/metro.js';
import { TrainLines } from '../src/trainline.js';
import { TRAIN } from '../src/config/train.js';
import { METRO } from '../src/config/metro.js';

await RAPIER.init();
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
const data = JSON.parse(readFileSync(new URL('../public/data/metro.json', import.meta.url)));
const metro = new Metro(data); metro.build();
const FEET = 0.95;
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
metro.addColliders(RAPIER, world);
world.step();
const capsule = new RAPIER.Capsule(0.55, 0.34);
function free(x, feetY, z, skip){
  let hit = false;
  world.intersectionsWithShape({ x, y: feetY + FEET + 0.06, z }, { x: 0, y: 0, z: 0, w: 1 }, capsule, (h) => { if (h.handle !== skip) { hit = true; return false; } return true; });
  return !hit;
}
function floorBelow(x, y, z){
  const hit = world.castRay(new RAPIER.Ray({ x, y: y + 1, z }, { x: 0, y: -1, z: 0 }), 3, true);
  return hit ? y + 1 - hit.timeOfImpact : null;
}

// ---- 1. doors line up with the screen doors --------------------------------
const T = new TrainLines(data, { prewarm: 0 });
check(T.tracks.length === 4, `4 tracks (board line both ways), got ${T.tracks.length}`);
let worst = 0, unmatched = 0, stops = 0;
for (const tr of T.tracks) for (const st of tr.stops) {
  stops++;
  const fake = { track: tr, s: st.s };
  const gaps = metro.psdDoors.filter(g => g.key === st.key);
  const used = new Set();
  for (const zt of T.doorZs()) {
    const { k, z } = T.carAt(zt), q = T.local(fake, k, METRO.track.bed / 2, 0, z);
    let bi = -1, bd = Infinity;
    gaps.forEach((g, i) => { const d = Math.hypot(q[0] - g.c[0], q[2] - g.c[1]); if (d < bd) { bd = d; bi = i; } });
    worst = Math.max(worst, bd); used.add(bi);
    if (Math.abs(q[1] - gaps[bi].y0) > 0.1) unmatched++;
  }
  if (used.size !== gaps.length || gaps.length !== T.doorZs().length) unmatched++;
}
check(stops === 8, `8 stops in all, got ${stops}`);
check(worst < 0.25 && unmatched === 0, `every train door stands at a screen door gap at every stop (worst ${worst.toFixed(3)} m, ${unmatched} mismatches)`);

// ---- 2. smooth tracks ---------------------------------------------------------
let minR = Infinity, maxG = 0;
for (const tr of T.tracks) for (let i = 5; i < tr.X.length - 5; i++) {
  const a = [tr.X[i - 5] - tr.X[i], tr.Z[i - 5] - tr.Z[i]], b = [tr.X[i + 5] - tr.X[i], tr.Z[i + 5] - tr.Z[i]];
  const ang = Math.PI - Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / Math.hypot(...a) / Math.hypot(...b))));
  if (ang > 1e-6) minR = Math.min(minR, 10 / ang);
  maxG = Math.max(maxG, Math.abs(tr.Y[i + 1] - tr.Y[i]));
}
check(minR > 300 && maxG < 0.04, `curves wider than 300 m (min ${minR.toFixed(0)} m), grade under 4% (max ${(maxG * 100).toFixed(2)}%)`);
for (const line of new Set(T.tracks.map(t => t.line))) {
  const [A, B] = T.tracks.filter(t => t.line === line); let md = Infinity;
  for (let i = 0; i < A.X.length; i += 2) for (let j = 0; j < B.X.length; j += 2) md = Math.min(md, Math.hypot(A.X[i] - B.X[j], A.Z[i] - B.Z[j]));
  check(md > TRAIN.width + 1, `${line}: the two tracks stay apart (closest ${md.toFixed(2)} m)`);
}

// ---- walker: same capsule and controller as main.js --------------------------
const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 50, 0));
const col = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.34).setFriction(0.6), body);
const ctrl = world.createCharacterController(0.02);
ctrl.setSlideEnabled(true); ctrl.setMaxSlopeClimbAngle(45 * Math.PI / 180); ctrl.setMinSlopeSlideAngle(50 * Math.PI / 180);
ctrl.enableAutostep(0.4, 0.25, true); ctrl.enableSnapToGround(0.45);
function place(x, feetY, z){ body.setTranslation({ x, y: feetY + FEET, z }, true); body.setNextKinematicTranslation({ x, y: feetY + FEET, z }); world.step(); }
function walk(dx, dz, secs, speed = 1.6){
  const dt = 1 / 60, n = Math.hypot(dx, dz);
  for (let i = 0; i < secs / dt; i++) {
    const p = body.translation();
    ctrl.computeColliderMovement(col, { x: dx / n * speed * dt, y: -9.81 * dt * 0.5, z: dz / n * speed * dt });
    const m = ctrl.computedMovement();
    body.setNextKinematicTranslation({ x: p.x + m.x, y: p.y + m.y, z: p.z + m.z }); world.step();
  }
  return body.translation();
}

// ---- 3. the screen doors hold the walker back (doors shut: colliders always) -
let held = 0, tried = 0;
for (const st of T.tracks.flatMap(tr => tr.stops)) {
  const g = metro.psdDoors.find(d => d.key === st.key);
  const v = [-g.d[1], g.d[0]], side = Math.sign((g.c[0] - st.p.c[0]) * v[0] + (g.c[1] - st.p.c[1]) * v[1]);
  const out = [v[0] * side, v[1] * side];                       // toward the track
  place(g.c[0] - out[0] * 1.2, g.y0, g.c[1] - out[1] * 1.2);
  const p = walk(out[0], out[1], 3);
  const past = (p.x - g.c[0]) * out[0] + (p.z - g.c[1]) * out[1];
  tried++; if (past < 0 && p.y - FEET > g.y0 - 0.2) held++;
}
check(held === tried, `walking at the platform edge stops at the screen doors (${held}/${tried})`);

// ---- 4. board, ride, get off ---------------------------------------------------
const L = new TrainLines(data, { prewarm: 0 });
col.setEnabled(true);
for (const tr of L.tracks) for (let si = 0; si + 1 < tr.stops.length; si++) {
  const st = tr.stops[si], nx = tr.stops[si + 1];
  const g = metro.psdDoors.find(d => d.key === st.key);
  const v = [-g.d[1], g.d[0]], side = Math.sign((g.c[0] - st.p.c[0]) * v[0] + (g.c[1] - st.p.c[1]) * v[1]);
  const wx = g.c[0] - v[0] * side * 0.8, wz = g.c[1] - v[1] * side * 0.8;
  place(wx, g.y0, wz);
  const fy = body.translation().y - FEET;
  let door = null, waited = 0;
  while (!(door = L.nearestOpenDoor(wx, fy, wz)) || door.train.track !== tr) { L.update(0.1); waited += 0.1; if (waited > 600) break; }
  const name = `${tr.name} 往${tr.dest}: ${st.station} → ${nx.station}`;
  if (!door || door.train.track !== tr) { check(false, `${name}: a train came with open doors`); continue; }
  const t = door.train; t.aboard = true; col.setEnabled(false);
  const zt = door.zt; let rode = 0, minDoorWhileRun = 0;
  while (!(t.stop === si + 1 && t.mode !== 'run' && t.door > 0.9)) {
    L.update(0.1); rode += 0.1; if (t.mode === 'run') minDoorWhileRun = Math.max(minDoorWhileRun, t.door);
    if (rode > 600 || !L.trains.includes(t)) break;
  }
  const arrived = t.stop === si + 1 && t.mode !== 'run';
  const a = L.alightPoint(t, zt); t.aboard = false; col.setEnabled(true);
  const fl = floorBelow(a.x, a.y, a.z);
  const ok = arrived && fl !== null && Math.abs(fl - nx.y) < 0.15 && free(a.x, fl, a.z, col.handle) && minDoorWhileRun === 0;
  check(ok, `${name}: waited ${waited.toFixed(0)} s, rode ${rode.toFixed(0)} s with doors shut, got off on the platform (floor ${fl?.toFixed(2)} vs ${nx.y.toFixed(2)})`);
  if (ok) {
    place(a.x, fl, a.z);
    const p = walk(Math.sin(a.yaw), Math.cos(a.yaw), 1.5);           // the way the hero faces: away from the train
    const moved = (p.x - a.x) * Math.sin(a.yaw) + (p.z - a.z) * Math.cos(a.yaw);
    check(Math.abs(p.y - FEET - nx.y) < 0.2 && moved > 1.5, `${name}: after getting off, walks ${moved.toFixed(1)} m away from the train on the platform`);
  }
}

// ---- 5. last stop: doors stay open while aboard --------------------------------
{
  const H = new TrainLines(data, { prewarm: 0 });
  const tr = H.tracks[0], last = tr.stops.length - 1;
  const t = H.spawn(tr); t.aboard = true;
  let secs = 0; while (!(t.stop === last && t.mode !== 'run') && secs < 900) { H.step(t, 0.1); secs += 0.1; }
  for (let i = 0; i < 1200; i++) H.step(t, 0.1);                        // 2 minutes
  check(t.mode === 'hold' && t.door > 0.9 && H.rideLabel(t).includes('按 E 下車'), `at the last station on the map the doors stay open while aboard (${t.mode}, "${H.rideLabel(t)}")`);
  t.aboard = false; for (let i = 0; i < 400; i++) H.step(t, 0.1);
  check(t.mode === 'run', 'after getting off, that train leaves');
}

console.log(fail ? `${fail} FAILED` : 'ALL PASS');
process.exit(fail ? 1 : 0);
