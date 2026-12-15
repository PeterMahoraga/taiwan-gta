// node tools/test-mrt-stations.mjs : walking into the island MRT stations
// (src/mrtStation.js through src/mrt.js), node + Rapier, no browser.
// For every station of public/data/mrt.json on the real terrain heights:
//   - the layout and the station build without errors, ramps are walkable
//     (no steeper than 40 degrees), the doors of a train line up with the
//     screen door openings
// For a sample of stations of each kind (elevated, underground, ground):
//   - the walker (same capsule and controller settings as main.js, street
//     ground left out while Mrt.walkerMode says so) walks from the street
//     door along the station's walking path to the platform and back out
//   - the escalators carry a walker standing on them
//   - getting on a train standing at the platform and off again puts the
//     walker in the car and then back on the same platform
// It does NOT show what the screen looks like.
import RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { heightAt, setDem, setIslandData } from '../src/terrain.js';
import { IslandData } from '../src/islandData.js';
import { TERRAIN } from '../src/config/terrain.js';
import { gunzipSync } from 'node:zlib';
import { Mrt } from '../src/mrt.js';
import { MRT } from '../src/config/mrt.js';
import { TRAIN } from '../src/config/train.js';
import { toLocal } from '../src/mrtStation.js';
import { installPhysicsOrigin, physicsOrigin } from '../src/physorigin.js';

await RAPIER.init();
{ const f = readFileSync(new URL('../public/data/terrain/dem.bin', import.meta.url)); setDem(f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength)); }
const data = JSON.parse(readFileSync(new URL('../public/data/mrt.json', import.meta.url)));
let fail = 0;
// the game's floating origin (src/physorigin.js): each test world is centred on its station
installPhysicsOrigin(RAPIER, new RAPIER.World({ x: 0, y: -9.81, z: 0 }));
const centre = S => { const O = physicsOrigin(); O.x = Math.round(S.lay.px / 1024) * 1024; O.z = Math.round(S.lay.pz / 1024) * 1024; };
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
// the game's ground for the MRT (src/main.js camGround): 0 in the Taipei
// city rectangle, the island tiles' heights elsewhere (the overview until a
// tile is loaded, as in the game)
const D = new IslandData(new URL('../public/data/island/', import.meta.url).pathname);
await D.load(async u => { const b = readFileSync(u); const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
  return { ok: true, json: async () => JSON.parse(b.toString()), arrayBuffer: async () => (b[0] === 0x1f && b[1] === 0x8b ? (() => { const g = gunzipSync(b); return g.buffer.slice(g.byteOffset, g.byteOffset + g.length); })() : ab) }; });
setIslandData(D);
const inTaipeiRect = (x, z) => { const F = TERRAIN.far; return x > F.minX && x < F.maxX && z > F.minZ && z < F.maxZ; };
const groundAt = (x, z) => inTaipeiRect(x, z) ? 0 : Math.max(heightAt(x, z), -0.6);
const groundReady = (x, z) => { if (inTaipeiRect(x, z)) return true; const tx = Math.floor(x / 1024), tz = Math.floor(z / 1024); return !D.has(tx, tz) || !!D.tile(tx, tz); };
const loadAround = async S => { for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) await D.loadTile(Math.floor(S.p.x / 1024) + i, Math.floor(S.p.z / 1024) + j); };
const mrt = new Mrt(data, { groundAt, groundReady });
mrt.mats = {};

// ---- every station: layout and build -------------------------------------------
let built = 0, steep = 0, errs = [], psdOff = 0;
const kinds = { elevated: [], underground: [], ground: [] };
let relaid = 0; const shallow = { d: Infinity, n: '', k: 0 }, low = { d: Infinity, n: '' }, step = { d: 0, n: '', k: 0 };
for (const S of mrt.stations) {
  try {
    const before = mrt.layout(S).exact;
    await loadAround(S);
    const lay = mrt.layout(S); if (!before && lay.exact) relaid++;
    if (!lay.exact) throw new Error('tiles in, layout still not on them');
    for (const e of lay.exits) { const r = e.ramp, a = Math.atan2(Math.abs(r.yb - r.ya), Math.abs(r.ub - r.ua)) * 180 / Math.PI; if (a > 40) steep++; }
    const b = mrt.buildStationMeshes(S); built++;
    // train doors (both directions) against the screen door openings
    if (lay.psd) {
      const L = S.line, zs = (L.carLen - 0.4) / TRAIN.body, half = L.cars * L.carLen / 2;
      for (const dir of [1, -1]) for (let k = 0; k < L.cars; k++) for (const d of TRAIN.doors) {
        const u = dir * (half - (k + 0.5) * L.carLen) + dir * d * zs;
        if (!b.doorUs.some(x => Math.abs(x - u) < 0.05)) psdOff++;
      }
    }
    kinds[lay.kind].push(S);
    if (lay.kind === 'underground') { const c = Math.min(lay.g0, ...lay.exits.map(e => e.g)) - lay.top; if (c < shallow.d) Object.assign(shallow, { d: c, n: S.line.id + ' ' + S.st.name }); if (c < 4.8) shallow.k++; }
    for (const e of lay.exits) { const d = lay.F(e.door[0], e.door[1], 0), m = Math.abs(groundAt(d[0], d[2]) - e.g); if (m > step.d) Object.assign(step, { d: m, n: S.line.id + ' ' + S.st.name }); if (m > 0.4) { step.k++; console.log(`  ${S.line.id} ${S.st.name} (${lay.kind}) side ${e.s}: street ${groundAt(d[0], d[2]).toFixed(2)}, door ${e.g.toFixed(2)}`); } }
    if (lay.kind === 'elevated') { const c = Math.min(...lay.exits.map(e => lay.top - e.g)); if (c < low.d) Object.assign(low, { d: c, n: S.line.id + ' ' + S.st.name }); }
  } catch (e) { errs.push(S.line.id + ' ' + S.st.name + ': ' + e.message); }
}
check(errs.length === 0, `every station builds (${built}/${mrt.stations.length})` + (errs.length ? ' ' + errs.slice(0, 3).join('; ') : ''));
check(steep === 0, `escalator and stair ramps no steeper than 40 degrees (${steep} over)`);
check(psdOff === 0, `train doors line up with the screen door openings (${psdOff} off)`);
console.log(`  ${relaid} laid out again on the loaded tiles`);
check(shallow.k === 0, `underground halls stay under the street (least cover ${shallow.d.toFixed(1)} m at ${shallow.n}, ${shallow.k} under 4.8 m)`);
check(step.k === 0, `street doors meet the street within a step (largest ${step.d.toFixed(2)} m at ${step.n}, ${step.k} over 0.4 m)`);
console.log(`  lowest elevated platform ${low.d.toFixed(1)} m over its street (${low.n})`);
console.log(`  kinds: elevated ${kinds.elevated.length}, underground ${kinds.underground.length}, ground ${kinds.ground.length}`);

// ---- walking ---------------------------------------------------------------------
const FEET = 0.95, SPEED = 3.6;   // main.js walking speed
function walkStation(S){
  centre(S);
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  mrt.setPhysics(RAPIER, world);
  const lay = S.lay, b = mrt.buildStationMeshes(S); S.built = b; mrt.near = [S];
  // the street: a flat 10 m box round each street door at its ground (left out while walkerMode says so)
  const ground = new Set(), out = [];
  for (const e of lay.exits) {
    const d = lay.F(e.door[0], e.door[1], 0), c = world.createCollider(RAPIER.ColliderDesc.cuboid(5, 0.5, 5).setTranslation(d[0], e.g - 0.5 - 0.02, d[2]));
    ground.add(c.handle);
  }
  world.step();
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 0, 0));
  const col = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.34).setFriction(0.6), body);
  const ctrl = world.createCharacterController(0.02);
  ctrl.setSlideEnabled(true); ctrl.setMaxSlopeClimbAngle(45 * Math.PI / 180); ctrl.setMinSlopeSlideAngle(50 * Math.PI / 180);
  ctrl.enableAutostep(0.4, 0.25, true); ctrl.enableSnapToGround(0.45);
  let vy = 0, grounded = false;
  const place = (x, y, z) => { body.setTranslation({ x, y: y + FEET + 0.05, z }, true); body.setNextKinematicTranslation({ x, y: y + FEET + 0.05, z }); world.step(); vy = 0; };
  const stepOnce = (mx, mz) => {
    const p = body.translation(), under = mrt.walkerMode(p.x, p.y - FEET, p.z);
    const esc = grounded ? mrt.escalatorAt(p.x, p.y - FEET, p.z) : null;
    vy = grounded ? -1.2 : Math.max(vy - 9.81 / 60, -20);
    const d = { x: (mx + (esc ? esc.x : 0)) / 60, y: vy / 60, z: (mz + (esc ? esc.z : 0)) / 60 };
    if (esc && esc.y > 0) d.y = Math.max(d.y, 0);
    ctrl.computeColliderMovement(col, d, undefined, undefined, under ? (c => !ground.has(c.handle)) : undefined);
    const m = ctrl.computedMovement();
    body.setNextKinematicTranslation({ x: p.x + m.x, y: p.y + m.y, z: p.z + m.z }); world.step();
    grounded = ctrl.computedGrounded();
  };
  const walkTo = pts => {
    let low = Infinity;
    for (const [u, v, y] of pts) {
      const t = lay.F(u, v, y), p0 = body.translation(), lim = 60 * (10 + Math.hypot(t[0] - p0.x, t[1] - p0.y + FEET, t[2] - p0.z) / 0.8);
      for (let f = 0; ; f++) {
        const p = body.translation(), dx = t[0] - p.x, dz = t[2] - p.z, d = Math.hypot(dx, dz);
        if (d < 0.3) break;
        if (f > lim) {
          if (process.env.DBG) { const hits = [], idx = new Map(b.phys.list.map((c, i) => [c.handle, i]));
            world.intersectionsWithShape({ x: p.x + dx / d * 0.1, y: p.y + 0.02, z: p.z + dz / d * 0.1 }, { x: 0, y: 0, z: 0, w: 1 }, new RAPIER.Capsule(0.56, 0.36), h => { hits.push(idx.has(h.handle) ? b.phys.tags[idx.get(h.handle)] : (ground.has(h.handle) ? 'street' : 'other')); return true; });
            const [lu, lv] = toLocal(lay, p.x, p.z); console.log('   stuck at u', lu.toFixed(2), 'v', lv.toFixed(2), 'feet', (p.y - FEET).toFixed(2), 'under', mrt.walkerMode(p.x, p.y - FEET, p.z), 'hits:', hits.join(' | ')); }
          return { ok: false, at: p, target: [u, v, y], low };
        }
        stepOnce(dx / d * Math.min(SPEED, d * 60), dz / d * Math.min(SPEED, d * 60));
        low = Math.min(low, body.translation().y - FEET);
      }
    }
    return { ok: true, at: body.translation(), low };
  };
  const res = { name: `${S.line.id} ${S.st.name} (${lay.kind})` };
  for (const e of lay.exits) {
    // in: street door -> platform -> a spot on the platform
    const R = e.path.slice().reverse();
    { const d0 = lay.F(R[0][0], R[0][1], 0); place(d0[0], e.g + 0.1, d0[2]); }
    for (let i = 0; i < 20; i++) stepOnce(0, 0);
    const spot = [e.s * 5, e.s * (lay.vi + 2), lay.top];
    const a = walkTo([...R.slice(1), spot]);
    const feet = a.at.y - FEET;
    out.push({ side: e.s, dir: 'in', ok: a.ok && Math.abs(feet - lay.top) < 0.35, feet, top: lay.top, low: a.low, at: a.at, target: a.target });
    // out again
    const b2 = walkTo(e.path);
    const f2 = b2.at.y - FEET;
    out.push({ side: e.s, dir: 'out', ok: b2.ok && Math.abs(f2 - e.g) < 0.5, feet: f2, top: e.g, low: b2.low, at: b2.at, target: b2.target });
  }
  // escalators carry a standing walker
  const carry = [];
  for (const l of b.lanes) {
    const t0 = 0.3, uu = l.ua + (l.ub - l.ua) * t0, vv = (l.v0 + l.v1) / 2, yy = l.ya + (l.yb - l.ya) * t0, w = lay.F(uu, vv, yy);
    place(w[0], yy, w[2]); grounded = true;
    for (let i = 0; i < 60 * 3; i++) stepOnce(0, 0);
    const p = body.translation(), [u2] = toLocal(lay, p.x, p.z), moved = (u2 - uu) * Math.sign(l.ub - l.ua) * l.dir;
    carry.push(moved);
  }
  res.carry = carry;
  res.walks = out;
  for (const c of b.phys.list) world.removeCollider(c, false);
  world.free(); S.built = null; mrt.near = [];
  return res;
}
const pick = (arr, n) => { const out = []; for (let i = 0; i < n && arr.length; i++) out.push(arr[Math.floor(i * arr.length / n)]); return out; };
let sample = process.env.QUICK ? [] : [...kinds.elevated, ...kinds.underground, ...kinds.ground];   // every station
if (process.env.ONLY) sample = mrt.stations.filter(S => process.env.ONLY.split(',').includes(S.line.id + ':' + S.st.name));
let walkFail = 0, carryFail = 0;
for (const S of sample) {
  const r = walkStation(S);
  for (const w of r.walks) if (!w.ok) { walkFail++; console.log(`  ${r.name} side ${w.side} ${w.dir}: feet ${w.feet.toFixed(2)} want ${w.top.toFixed(2)}, lowest ${w.low.toFixed(2)}` + (w.target ? ` stuck before ${w.target.map(x => x.toFixed(1)).join(',')}` : '')); }
  for (const c of r.carry) if (!(c > 1.2)) { carryFail++; console.log(`  ${r.name}: escalator moved ${c.toFixed(2)} m in 3 s`); }
}
check(walkFail === 0, `street door to platform and back on ${sample.length} stations (${walkFail} walks failed)`);
check(carryFail === 0, `escalators carry a standing walker (${carryFail} not)`);

// ---- on and off a train ------------------------------------------------------------
{
  const S = kinds.underground[3] || kinds.elevated[0], lay = S.lay, L = S.line;
  centre(S);
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }); mrt.setPhysics(RAPIER, world);
  S.built = mrt.buildStationMeshes(S); mrt.near = [S];
  let tr = null;
  for (let t = 0; t < 7200 && !tr; t += 0.5) { mrt.net.update(0.5); tr = mrt.trainAt(S, 1, 0.9) || mrt.trainAt(S, -1, 0.9); }
  check(!!tr, `a train stops at ${S.st.name} with its doors open`);
  if (tr) {
    const s = L.sDir(tr.v)[1], u = S.built.doorUs[3];
    // walk toward the track at a door
    const w = lay.F(u, s * (lay.vi + 0.5), lay.top), toward = lay.F(u, 0, lay.top);
    const mx = (toward[0] - w[0]) / Math.hypot(toward[0] - w[0], toward[2] - w[2]) * 3.6, mz = (toward[2] - w[2]) / Math.hypot(toward[0] - w[0], toward[2] - w[2]) * 3.6;
    let on = false; for (let i = 0; i < 30 && !on; i++) on = mrt.walkBoard(w[0], lay.top, w[2], mx, mz, 1 / 60);
    check(on && !!mrt.ride, 'walking into an open door gets on');
    if (mrt.ride) {
      const rp = mrt.riderPose(), [ru, rv] = toLocal(lay, rp.x, rp.z);
      check(Math.abs(ru - u) < 1.0 && Math.abs(Math.abs(rv) - (MRT.gauge / 2 + 0.95)) < 0.6 && Math.sign(rv) === s, `in the car beside the door (u ${ru.toFixed(1)} v ${rv.toFixed(2)})`);
      // walk out of the door (car frame -x)
      for (let i = 0; i < 60 && !mrt.wantOut; i++) {
        const p = mrt.riderPose(), cy = Math.cos(p.carYaw), sy = Math.sin(p.carYaw);
        // car -x in world: -(cos, -sin)
        mrt.walk(1 / 60, -cy * 1.5, sy * 1.5);
      }
      check(!!mrt.wantOut, 'walking out of the open door asks to get off');
      const a = mrt.alight();
      const [au, av] = a ? toLocal(lay, a.x, a.z) : [0, 0];
      check(!!a && a.platform && Math.sign(av) === s && Math.abs(Math.abs(av) - (lay.vi + 1.2)) < 0.1 && Math.abs(a.y - lay.top) < 0.01, `off onto the same platform (v ${av.toFixed(2)}, y ${a ? a.y.toFixed(2) : '-'})`);
    }
  }
  world.free();
}
console.log(fail ? `${fail} FAILED` : 'ALL PASS');
process.exit(fail ? 1 : 0);
