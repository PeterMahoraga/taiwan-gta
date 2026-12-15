// Metro station walking test (node + Rapier, no browser). Builds every
// station of public/data/metro.json with src/metro.js, adds the street
// ground (and a sidewalk slab under exits that start on a sidewalk), puts the
// walker (same capsule and character controller settings as main.js, with the
// street ground left out of its moves while src/metro.js walkerMode() says so)
// on the street in front of each exit kiosk, and walks it with the
// controller along a route found on a 0.5 m grid of free floor: down the exit
// stair, through the concourse, down the platform stair to the platform.
// Then walks back up from one platform to the street for every station.
// Checks it arrives and never falls through a floor.
// It does NOT show what the screen looks like.
import RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync, writeFileSync } from 'node:fs';
import { Metro } from '../src/metro.js';

await RAPIER.init();
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
const data = JSON.parse(readFileSync(new URL('../public/data/metro.json', import.meta.url)));
const metro = new Metro(data); metro.build();

const FEET = 0.95, CELL = 0.5, SPEED = 1.6;
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
const ground = new Set();
const g = world.createCollider(RAPIER.ColliderDesc.cuboid(2000, 0.5, 2000).setTranslation(0, -0.5, 0)); ground.add(g.handle);
for (const e of data.exits) if (e.y > 0.05) {
  // the sidewalk this exit starts on (city.js draws sidewalks as 0.15 m slabs)
  const k = e.kiosk, c = world.createCollider(RAPIER.ColliderDesc.cuboid(k.len / 2 + 4, 0.075, k.w / 2 + 3).setTranslation(k.c[0], 0.075, k.c[1])
    .setRotation(quatY(Math.atan2(k.dir[1], k.dir[0]))));
  ground.add(c.handle);
}
function quatY(a){ return { x: 0, y: Math.sin(-a / 2), z: 0, w: Math.cos(-a / 2) }; }
metro.addColliders(RAPIER, world);
world.step();

const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, FEET, 0));
const col = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.34).setFriction(0.6), body);
const ctrl = world.createCharacterController(0.02);
ctrl.setSlideEnabled(true); ctrl.setMaxSlopeClimbAngle(45 * Math.PI / 180); ctrl.setMinSlopeSlideAngle(50 * Math.PI / 180);
ctrl.enableAutostep(0.4, 0.25, true); ctrl.enableSnapToGround(0.45);
const capsule = new RAPIER.Capsule(0.55, 0.34);

// ---- free-floor grid per level -------------------------------------------
const inPoly = (x, z, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [a, b] = r[i], [d, e] = r[j]; if ((b > z) !== (e > z) && x < (d - a) * (z - b) / (e - b) + a) c = !c; } return c; };
const inPolys = (x, z, polys) => polys.some(p => inPoly(x, z, p[0]) && !p.slice(1).some(h => inPoly(x, z, h)));
function free(x, y, z){
  let hit = false;
  world.intersectionsWithShape({ x, y: y + FEET + 0.06, z }, { x: 0, y: 0, z: 0, w: 1 }, capsule, (h) => { if (h.handle !== col.handle && !ground.has(h.handle)) { hit = true; return false; } return true; });
  return !hit;
}
const grids = new Map();
function grid(lv){
  if (grids.has(lv)) return grids.get(lv);
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of lv.polys) for (const [x, z] of p[0]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const nx = Math.ceil((x1 - x0) / CELL), nz = Math.ceil((z1 - z0) / CELL), ok = new Uint8Array(nx * nz);
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const x = x0 + (i + 0.5) * CELL, z = z0 + (j + 0.5) * CELL;
    if (inPolys(x, z, lv.polys) && free(x, lv.y, z)) ok[i * nz + j] = 1;
  }
  const G = { lv, x0, z0, nx, nz, ok, cell: (x, z) => [Math.floor((x - x0) / CELL), Math.floor((z - z0) / CELL)], at: (i, j) => [x0 + (i + 0.5) * CELL, z0 + (j + 0.5) * CELL] };
  if (process.env.DUMP_GRID) writeFileSync(`/tmp/grid-${lv.station}-${lv.y}.json`, JSON.stringify({ x0, z0, nx, nz, ok: Array.from(ok) }));
  grids.set(lv, G); return G;
}
// nearest free cell to (x,z) within 2 m
function snap(G, x, z){
  const [ci, cj] = G.cell(x, z); let best = null, bd = Infinity;
  for (let i = ci - 4; i <= ci + 4; i++) for (let j = cj - 4; j <= cj + 4; j++) {
    if (i < 0 || j < 0 || i >= G.nx || j >= G.nz || !G.ok[i * G.nz + j]) continue;
    const [px, pz] = G.at(i, j), d = Math.hypot(px - x, pz - z); if (d < bd) { bd = d; best = [i, j]; }
  }
  return best;
}
// BFS (8 neighbours, no corner cutting) from a to b on one grid; list of points
function route(G, a, b){
  const A = snap(G, ...a), B = snap(G, ...b); if (!A || !B) return null;
  const N = G.nx * G.nz, prev = new Int32Array(N).fill(-1), q = new Int32Array(N); let h = 0, t = 0;
  const s = A[0] * G.nz + A[1], goal = B[0] * G.nz + B[1]; prev[s] = s; q[t++] = s;
  while (h < t) {
    const c = q[h++]; if (c === goal) break;
    const ci = Math.floor(c / G.nz), cj = c % G.nz;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= G.nx || j >= G.nz) continue;
      const n = i * G.nz + j; if (!G.ok[n] || prev[n] >= 0) continue;
      if (di && dj && (!G.ok[ci * G.nz + j] || !G.ok[i * G.nz + cj])) continue;
      prev[n] = c; q[t++] = n;
    }
  }
  if (prev[goal] < 0) return null;
  const pts = []; for (let c = goal; ; c = prev[c]) { pts.push(G.at(Math.floor(c / G.nz), c % G.nz)); if (c === s) break; }
  return pts.reverse();
}

// ---- walking ----------------------------------------------------------------
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];
function place(x, y, z){ body.setTranslation({ x, y: y + FEET, z }, true); body.setNextKinematicTranslation({ x, y: y + FEET, z }); world.step(); }
// walk through points; returns { ok, low, feet, at }
function walk(points, floorMin){
  let vy = 0, low = Infinity;
  for (const [tx, tz] of points) {
    const p0 = body.translation(), maxF = Math.ceil((Math.hypot(tx - p0.x, tz - p0.z) / SPEED * 1.6 + 4) * 60);
    for (let f = 0; f < maxF; f++) {
      const p = body.translation(), dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
      if (d < 0.25) break;
      const st = Math.min(d, SPEED / 60);
      const inMetro = metro.walkerMode(p.x, p.y - FEET, p.z);
      vy = Math.max(vy - 9.81 / 60, -20);
      ctrl.computeColliderMovement(col, { x: dx / d * st, y: vy / 60, z: dz / d * st }, undefined, undefined, inMetro ? (c) => !ground.has(c.handle) : undefined);
      const m = ctrl.computedMovement();
      const ny = inMetro ? p.y + m.y : Math.max(FEET, p.y + m.y);
      body.setNextKinematicTranslation({ x: p.x + m.x, y: ny, z: p.z + m.z }); world.step();
      if (ctrl.computedGrounded()) vy = 0;
      low = Math.min(low, body.translation().y - FEET);
      if (f === maxF - 1) { const q = body.translation(); return { ok: false, low, feet: q.y - FEET, at: [q.x, q.z], stuck: [tx, tz] }; }
    }
    if (low < floorMin - 0.4) { const q = body.translation(); return { ok: false, low, feet: q.y - FEET, at: [q.x, q.z], fell: true }; }
  }
  const q = body.translation(); return { ok: true, low, feet: q.y - FEET, at: [q.x, q.z] };
}
// settle a few frames
function settle(){ for (let i = 0; i < 20; i++) { const p = body.translation(); const inMetro = metro.walkerMode(p.x, p.y - FEET, p.z);
  ctrl.computeColliderMovement(col, { x: 0, y: -0.15, z: 0 }, undefined, undefined, inMetro ? (c) => !ground.has(c.handle) : undefined);
  const m = ctrl.computedMovement(); body.setNextKinematicTranslation({ x: p.x, y: inMetro ? p.y + m.y : Math.max(FEET, p.y + m.y), z: p.z }); world.step(); } }

const fmt = p => `(${p[0].toFixed(1)}, ${p[1].toFixed(1)})`;
for (const st of data.stations) {
  const levels = data.levels.filter(l => l.station === st.name);
  const conc = levels.find(l => l.kind === 'concourse');
  const plats = data.platforms.filter(p => p.station === st.name);
  const pstairs = data.stairs.filter(s => s.station === st.name && s.kind === 'platform');
  for (const e of data.exits.filter(e => e.station === st.name)) {
    const s = data.stairs.find(x => x.station === st.name && x.kind === 'exit' && x.ref === e.ref);
    const k = e.kiosk, entry = add(k.c, k.dir, -k.len / 2 - 1.5), bot = add(s.top, s.dir, s.len);
    for (const p of plats) {
      const ps = pstairs.find(x => x.line === p.line);
      const plv = levels.find(l => l.kind === 'platform' && l.y === p.y);
      const pbot = add(ps.top, ps.dir, ps.len);
      place(entry[0], s.yTop, entry[1]); settle();
      // street -> stair top -> stair foot
      const legs = [[add(s.top, s.dir, -0.6), add(s.top, s.dir, 0.4), add(bot, s.dir, -0.3), add(bot, s.dir, 0.9)]];
      const r1 = route(grid(conc), add(bot, s.dir, 0.9), add(ps.top, ps.dir, -0.7));
      const r2 = route(grid(plv), add(pbot, ps.dir, 0.9), add(p.c, ps.dir, ps.len / 2 + 6 > p.len / 2 - 2 ? -(ps.len / 2 + 4) : ps.len / 2 + 6));
      const name = `${st.name} 出口 ${e.ref} -> ${p.line} 月台`;
      if (!r1 || !r2) { check(false, `${name}: no free route on the ${!r1 ? 'concourse' : 'platform'} (grid)`); continue; }
      let r = walk([...legs[0], ...r1, add(ps.top, ps.dir, 0.4), add(pbot, ps.dir, -0.3), ...r2], p.y);
      const ok = r.ok && Math.abs(r.feet - p.y) < 0.15 && r.low > p.y - 0.3;
      check(ok, `${name}: ${r.ok ? 'arrived' : r.fell ? 'FELL' : 'stuck at ' + fmt(r.at) + ' going to ' + fmt(r.stuck)}, feet ${r.feet.toFixed(2)} m (platform ${p.y}), lowest ${r.low.toFixed(2)} m`);
    }
  }
  // back up: first platform -> concourse -> first exit -> street
  const p = plats[0], ps = pstairs.find(x => x.line === p.line), plv = levels.find(l => l.kind === 'platform' && l.y === p.y), pbot = add(ps.top, ps.dir, ps.len);
  const e = data.exits.find(x => x.station === st.name), s = data.stairs.find(x => x.station === st.name && x.kind === 'exit' && x.ref === e.ref), bot = add(s.top, s.dir, s.len);
  const start = add(p.c, ps.dir, -(ps.len / 2 + 4));
  place(...[start[0], p.y, start[1]]); settle();
  const r2 = route(plv && grid(plv), start, add(pbot, ps.dir, 0.9)), r1 = route(grid(conc), add(ps.top, ps.dir, -0.7), add(bot, s.dir, 0.9));
  if (!r1 || !r2) { check(false, `${st.name}: no route back up (grid)`); continue; }
  const k = e.kiosk, out = add(k.c, k.dir, -k.len / 2 - 2);
  const r = walk([...r2, add(pbot, ps.dir, -0.3), add(ps.top, ps.dir, 0.4), add(ps.top, ps.dir, -0.7), ...r1, add(bot, s.dir, -0.3), add(s.top, s.dir, 0.4), add(s.top, s.dir, -0.6), out], p.y);
  const ok = r.ok && Math.abs(r.feet - s.yTop) < 0.15;
  check(ok, `${st.name} ${p.line} 月台 -> 出口 ${e.ref} -> 街上: ${r.ok ? 'arrived' : r.fell ? 'FELL' : 'stuck at ' + fmt(r.at) + ' going to ' + fmt(r.stuck)}, feet ${r.feet.toFixed(2)} m (street ${s.yTop})`);
}
// street props must keep out of the kiosks
check(metro.kiosks.every(k => metro.blocked(k.c[0], k.c[1])) && !metro.blocked(0, 0), 'kiosk footprints block street props');
// entrance visibility: every exit has a tall sign pillar (boards over 4 m
// up) and a line-colour ground guide; every station has to-platform /
// to-exit / escalator-direction / next-train signs inside
for (const { station, geo } of metro.built) {
  const keys = [...geo.parts.keys()];
  const exits = data.exits.filter(e => e.station === station.name);
  const pillars = keys.filter(k => k.startsWith('kpillar|' + station.name + '|'));
  let pillarTop = 0;
  for (const k of pillars) { const p = geo.parts.get(k).pos; for (let i = 1; i < p.length; i += 3) pillarTop = Math.max(pillarTop, p[i]); }
  check(pillars.length === exits.length && pillarTop >= 5,
    `${station.name}: sign pillar at every exit (${pillars.length}/${exits.length}), board top ${pillarTop.toFixed(2)} m`);
  check(keys.some(k => k.startsWith('guide_')), `${station.name}: line-colour ground guide at the entries`);
  for (const kind of ['toplat', 'toexit', 'escup', 'escdown', 'next|'])
    check(keys.some(k => k.startsWith(kind)), `${station.name}: ${kind} signs inside`);
}
console.log(fail ? `${fail} FAIL` : 'all PASS');
process.exit(fail ? 1 : 0);
