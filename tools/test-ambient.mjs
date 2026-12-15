// Ambient population test (node tools/test-ambient.mjs). Numbers only, no
// GPU: it does NOT show the screen. Loads real island tiles around cities
// away from the Taipei spawn and checks that src/ambient.js fills them with
// traffic / pedestrians / kerbside parking that stays on the roads, keeps
// moving, refills after a teleport, and stays out of the excluded Taipei
// data rect.
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { IslandData, decodeTile } from '../src/islandData.js';
import { HIGHWAY_TYPES } from '../src/chunkbin.js';
import { ISLAND_LOOK } from '../src/config/island.js';
import { AmbientPopulation } from '../src/ambient.js';

let fail = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) fail++;
};
// deterministic RNG so the test is reproducible
const rng = seed => () => {
  seed |= 0; seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};
const proj = (lat, lon) => ({
  x: (lon - 121.53535) * 111320 * Math.cos(25.04216 * Math.PI / 180),
  z: -(lat - 25.04216) * 110574,
});
const CITY_RECT = { minX: -893, maxX: 1125, minZ: -1033, maxZ: 626 };
const inCity = (x, z) => x > CITY_RECT.minX && x < CITY_RECT.maxX && z > CITY_RECT.minZ && z < CITY_RECT.maxZ;

const root = new URL('../public/data/island/', import.meta.url);
function loadTiles(data, focus) {
  const tx = Math.floor(focus.x / 1024), tz = Math.floor(focus.z / 1024);
  for (let a = tx - 1; a <= tx + 1; a++) for (let b = tz - 1; b <= tz + 1; b++) {
    if (data.tiles.has(data.key(a, b))) continue;
    const url = new URL(`t/${a}/${b}.bin`, root);
    if (!existsSync(url)) continue;
    let buf = readFileSync(url);
    if (buf[0] === 0x1f) buf = gunzipSync(buf);
    data.tiles.set(data.key(a, b),
      decodeTile(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)));
  }
}
function makeAmbient(data, seed) {
  const scene = { add() {}, remove() {} };
  return new AmbientPopulation(scene, {
    islandData: data,
    groundY: (x, z) => Math.max(data.heightAt(x, z), -0.6),
    exclude: inCity,
    random: rng(seed),
  });
}
const within = (list, f, r) => list.filter(e => !e.gone &&
  Math.hypot(e.x - f.x, e.z - f.z) <= r).length;
const nearest = (list, f) => Math.min(...list.filter(e => !e.gone)
  .map(e => Math.hypot(e.x - f.x, e.z - f.z)), Infinity);
function meshCount(amb) {
  let n = 0;
  const count = g => g.traverse(o => { if (o.isMesh) n++; });
  for (const c of amb.cars) if (!c.gone) count(c.v.group);
  for (const p of amb.parked) if (!p.gone) count(p.v.group);
  for (const p of amb.npcs) if (!p.gone) count(p.c.group);
  if (amb.signals) count(amb.signals.group);
  return n;
}
// independent on-road check against the raw tile roads
function roadCheck(data, amb) {
  const segs = [];
  for (const t of data.tiles.values()) for (const r of t.roads) {
    if (r.flags & 2) continue;
    const hw = HIGHWAY_TYPES[r.hw];
    if (['footway', 'path', 'steps', 'cycleway', 'pedestrian'].includes(hw)) continue;
    const W = ISLAND_LOOK.roadWidth[hw] ?? 4;
    const w = r.lanes ? Math.max(W, Math.min(30, r.lanes * 3.3)) : W;
    for (let k = 2; k < r.pts.length; k += 2)
      segs.push([t.cx + r.pts[k - 2], t.cz + r.pts[k - 1], t.cx + r.pts[k], t.cz + r.pts[k + 1], w]);
  }
  let offRoad = 0, wrongSide = 0, checked = 0;
  for (const car of amb.cars) {
    if (car.gone || car.dead) continue;
    checked++;
    // on some carriageway: within half width + 1 m of any road centreline
    // (the nearest centreline may be a parallel alley, so test them all)
    let margin = 1e18;
    for (const [ax, az, bx, bz, w] of segs) {
      if (car.x < Math.min(ax, bx) - 20 || car.x > Math.max(ax, bx) + 20 ||
          car.z < Math.min(az, bz) - 20 || car.z > Math.max(az, bz) + 20) continue;
      const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez || 1e-9;
      const t = Math.max(0, Math.min(1, ((car.x - ax) * ex + (car.z - az) * ez) / l2));
      const d = Math.hypot(ax + ex * t - car.x, az + ez * t - car.z);
      if (d - w / 2 < margin) margin = d - w / 2;
    }
    if (margin > 1) offRoad++;
    // right-hand side: offset from the car's own edge centreline, measured
    // along the right vector of its heading, must not be negative on a
    // two-way road
    if (car.edge && !car.edge.oneway) {
      const p = amb.pointAt(car.edge, car.s);
      const rightDot = (car.x - p.x) * -car.hz + (car.z - p.z) * car.hx;
      if (rightDot < -0.05) wrongSide++;
    }
  }
  return { offRoad, wrongSide, checked };
}

const PLACES = [
  ['三重', 25.0619, 121.4879], ['板橋', 25.0143, 121.4672],
  ['台中', 24.1477, 120.6736], ['高雄', 22.6273, 120.3014],
  ['花蓮', 23.9772, 121.6044],
];
let seed = 12345;
for (const [name, lat, lon] of PLACES) {
  const focus = { ...proj(lat, lon), y: 0 };
  const data = new IslandData();
  loadTiles(data, focus);
  focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
  const amb = makeAmbient(data, seed += 777);
  const heading = { x: 0.3, z: -0.95 };
  for (let i = 0; i < 60; i++) amb.update(1 / 30, focus, { heading });   // 2 s
  // r14 visibility: the nearest of each kind must be in sight range, not
  // 50+ m away with an empty street in front of the player. 花蓮's test
  // point sits 60 m from the nearest road, so there the bound is the road
  // distance itself.
  const nearBound = name === '花蓮' ? [70, 70, 70] : [40, 35, 50];
  check(`${name}: nearest car/npc/parked visible after fill`,
    nearest(amb.cars, focus) <= nearBound[0] &&
    nearest(amb.npcs, focus) <= nearBound[1] &&
    nearest(amb.parked, focus) <= nearBound[2],
    `nearest ${nearest(amb.cars, focus).toFixed(0)} m car, ` +
    `${nearest(amb.npcs, focus).toFixed(0)} m npc, ${nearest(amb.parked, focus).toFixed(0)} m parked`);
  const frontCars = amb.cars.filter(c => !c.gone &&
    Math.hypot(c.x - focus.x, c.z - focus.z) <= 90 &&
    (c.x - focus.x) * heading.x + (c.z - focus.z) * heading.z > 0).length;
  check(`${name}: traffic in the front hemisphere within 90 m`, frontCars >= 1,
    `${frontCars} cars ahead`);
  const cars = within(amb.cars, focus, 350);
  const npcs = within(amb.npcs, focus, 350);
  const parked = within(amb.parked, focus, 350);
  check(`${name}: traffic within 350 m`, cars >= 10, `${cars} cars (target ${amb.stats.targetCars})`);
  check(`${name}: pedestrians within 350 m`, npcs >= 8, `${npcs} npcs (target ${amb.stats.targetNpcs})`);
  check(`${name}: kerbside parking within 350 m`, parked >= 4, `${parked} parked (target ${amb.stats.targetParked})`);
  check(`${name}: nothing inside the excluded Taipei rect`,
    ![...amb.cars, ...amb.npcs, ...amb.parked].some(e => !e.gone && inCity(e.x, e.z)));
  const rc = roadCheck(data, amb);
  check(`${name}: cars on the carriageway`, rc.offRoad === 0, `${rc.offRoad} off road of ${rc.checked}`);
  check(`${name}: two-way traffic keeps right`, rc.wrongSide === 0, `${rc.wrongSide} wrong side`);
  console.log(`      ${name}: segments=${amb.stats.segments} urban=${amb.stats.urban} ` +
    `signals=${amb.stats.signals} poles=${amb.signals ? amb.signals.count : 0} meshes=${meshCount(amb)}`);
  amb.dispose();
}

// 60 s of traffic in 板橋: cars keep moving, stay on roads, population holds
{
  const focus = { ...proj(25.0143, 121.4672), y: 0 };
  const data = new IslandData();
  loadTiles(data, focus);
  focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
  const amb = makeAmbient(data, 999);
  amb.update(1 / 30, focus);
  const dist = new Map(), last = new Map();
  for (let i = 0; i < 60 * 20; i++) {
    amb.update(1 / 20, focus);
    for (const car of amb.cars) {
      if (car.gone) { last.delete(car.id); continue; }
      const prev = last.get(car.id);
      if (prev) {
        const d = Math.hypot(car.x - prev[0], car.z - prev[1]);
        if (d < 30) dist.set(car.id, (dist.get(car.id) || 0) + d);   // ignore respawn jumps
      }
      last.set(car.id, [car.x, car.z]);
    }
  }
  const speeds = [...dist.values()].map(d => d / 60);
  const moving = speeds.filter(v => v > 2).length;
  check('板橋 60 s: most cars keep moving (mean speed > 2 m/s)',
    speeds.length >= 10 && moving / speeds.length >= 0.6,
    `${moving}/${speeds.length} cars, mean speeds ${speeds.map(v => v.toFixed(1)).join(',')}`);
  check('板橋 60 s: population still around the focus',
    within(amb.cars, focus, 350) >= 10 && within(amb.npcs, focus, 350) >= 8,
    `${within(amb.cars, focus, 350)} cars, ${within(amb.npcs, focus, 350)} npcs, ${within(amb.parked, focus, 350)} parked`);
  const rc = roadCheck(data, amb);
  check('板橋 60 s: cars still on the carriageway', rc.offRoad === 0 && rc.wrongSide === 0,
    `${rc.offRoad} off road, ${rc.wrongSide} wrong side of ${rc.checked}`);
  check('板橋 60 s: no NaN positions',
    [...amb.cars, ...amb.npcs, ...amb.parked].every(e => e.gone ||
      (Number.isFinite(e.x) && Number.isFinite(e.z) && Number.isFinite(e.y))));
  amb.dispose();
}

// teleport 板橋 -> 高雄: refills at the new city, empties the old one
{
  const a = { ...proj(25.0143, 121.4672), y: 0 };
  const b = { ...proj(22.6273, 120.3014), y: 0 };
  const data = new IslandData();
  loadTiles(data, a); loadTiles(data, b);
  a.y = Math.max(data.heightAt(a.x, a.z), -0.6);
  b.y = Math.max(data.heightAt(b.x, b.z), -0.6);
  const amb = makeAmbient(data, 4242);
  for (let i = 0; i < 30; i++) amb.update(1 / 30, a);
  amb.update(1 / 30, b);                       // the teleport frame itself
  const carsNow = within(amb.cars, b, 350);
  for (let i = 0; i < 60; i++) amb.update(1 / 30, b);   // +2 s
  check('teleport: traffic present at the new city within 2 s',
    carsNow >= 10 && within(amb.cars, b, 350) >= 10 &&
    within(amb.npcs, b, 350) >= 8 && within(amb.parked, b, 350) >= 4,
    `immediately ${carsNow} cars; after 2 s ${within(amb.cars, b, 350)} cars, ` +
    `${within(amb.npcs, b, 350)} npcs, ${within(amb.parked, b, 350)} parked`);
  check('teleport: old city emptied',
    within(amb.cars, a, 350) === 0 && within(amb.npcs, a, 350) === 0);
  amb.dispose();
}

// excluded Taipei rect: nothing spawns there; leaving it refills
{
  const home = { x: 0, y: 0, z: 0 };
  const out = { ...proj(25.0619, 121.4879), y: 0 };
  const data = new IslandData();
  loadTiles(data, home); loadTiles(data, out);
  out.y = Math.max(data.heightAt(out.x, out.z), -0.6);
  const amb = makeAmbient(data, 31337);
  for (let i = 0; i < 60; i++) amb.update(1 / 30, home);
  check('exclude: no ambient population inside the Taipei data rect',
    amb.stats.active === 0, `active=${amb.stats.active}`);
  for (let i = 0; i < 60; i++) amb.update(1 / 30, out);
  check('exclude: population appears after leaving the rect',
    within(amb.cars, out, 350) >= 10 && within(amb.npcs, out, 350) >= 8,
    `${within(amb.cars, out, 350)} cars, ${within(amb.npcs, out, 350)} npcs`);
  for (let i = 0; i < 60; i++) amb.update(1 / 30, home);
  check('exclude: population recycled on re-entering the rect', amb.stats.active === 0,
    `active=${amb.stats.active}`);
  amb.dispose();
}

// take / takeParked / quality / dead NPC recycle / useModels smoke checks
{
  const focus = { ...proj(24.1477, 120.6736), y: 0 };
  const data = new IslandData();
  loadTiles(data, focus);
  focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
  const amb = makeAmbient(data, 2718);
  for (let i = 0; i < 30; i++) amb.update(1 / 30, focus);
  const car = amb.cars.find(c => !c.gone);
  const takenType = car.type;
  const old = amb.take(car, focus);
  check('take: returns the old visual with its type',
    !!old && !!old.group && old.length > 0 && old.type === takenType);
  check('take: replacement car spawned away from the player',
    !car.gone && Math.hypot(car.x - focus.x, car.z - focus.z) >= 40,
    `replacement ${car.type} at ${Math.hypot(car.x - focus.x, car.z - focus.z).toFixed(0)} m`);
  const p = amb.parked.find(q => !q.gone);
  const oldP = amb.takeParked(p, focus);
  check('takeParked: returns the old visual, replacement parked elsewhere',
    !!oldP && !!oldP.group && oldP.type !== undefined && !p.gone &&
    Math.hypot(p.x - focus.x, p.z - focus.z) >= 35,
    `old=${oldP && oldP.type} replacement=${p.type} gone=${p.gone} ` +
    `at ${Math.hypot(p.x - focus.x, p.z - focus.z).toFixed(0)} m`);
  const npc = amb.npcs.find(n => !n.gone);
  npc.dead = true; npc.hp = 0; npc.deadT = 100;    // combat killed them long ago
  amb.update(1 / 30, focus);
  check('dead npc: recycled back alive elsewhere', !npc.dead && npc.hp === 100 && !npc.gone);
  amb.setQuality('low');
  amb.update(1 / 30, focus);
  check('setQuality low: half the population shown',
    amb.stats.cars <= 16 && amb.stats.npcs <= 12 && amb.stats.parked <= 6,
    `${amb.stats.cars} cars, ${amb.stats.npcs} npcs, ${amb.stats.parked} parked`);
  amb.setQuality('high');
  for (let i = 0; i < 30; i++) amb.update(1 / 30, focus);
  check('setQuality high: population restored', amb.stats.cars >= 20,
    `${amb.stats.cars} cars`);
  amb.useModels();   // no Kenney models loaded in node: must not crash
  amb.update(1 / 30, focus);
  check('useModels: no crash without loaded models', amb.stats.cars >= 20);
  console.log(`      台中 meshes (active visuals + signal poles) = ${meshCount(amb)}`);
  amb.dispose();
  check('dispose: pools emptied', amb.cars.length === 0 && amb.npcs.length === 0);
}


// rural / mountain: traffic is thinner but not zero, few pedestrians
for (const [name, lat, lon, minCars, maxNpcs] of [
  ['阿里山', 23.5103, 120.8053, 5, 6], ['太魯閣', 24.1587, 121.6219, 6, 8],
  ['埔里', 23.9667, 120.9667, 15, 24],
]) {
  const focus = { ...proj(lat, lon), y: 0 };
  const data = new IslandData();
  loadTiles(data, focus);
  focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
  const amb = makeAmbient(data, 60606);
  for (let i = 0; i < 90; i++) amb.update(1 / 30, focus);
  check(`${name}: rural traffic present but scaled`,
    within(amb.cars, focus, 350) >= minCars && within(amb.npcs, focus, 350) <= maxNpcs,
    `${within(amb.cars, focus, 350)} cars, ${within(amb.npcs, focus, 350)} npcs, ` +
    `${within(amb.parked, focus, 350)} parked, urban=${amb.stats.urban}`);
  amb.dispose();
}

// moving focus: population follows a player driving east from 板橋
{
  let focus = { ...proj(25.0143, 121.4672), y: 0 };
  const data = new IslandData();
  loadTiles(data, focus);
  focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
  const amb = makeAmbient(data, 5150);
  amb.update(1 / 30, focus);
  let minCars = 99, minNpcs = 99;
  for (let i = 0; i < 45 * 30; i++) {
    focus = { x: focus.x + 14 / 30, z: focus.z - 3 / 30, y: focus.y };
    loadTiles(data, focus);
    focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
    amb.update(1 / 30, focus, { playerInVehicle: true, playerSpeed: 14 });
    if (i % 150 === 0) {
      minCars = Math.min(minCars, within(amb.cars, focus, 350));
      minNpcs = Math.min(minNpcs, within(amb.npcs, focus, 350));
    }
  }
  check('moving focus: population follows for 45 s of driving',
    minCars >= 12 && minNpcs >= 6, `min ${minCars} cars / ${minNpcs} npcs within 350 m`);
  amb.dispose();
}

// bridge deck: focus on an elevated road near 三重, traffic runs on the deck
{
  const f0 = proj(25.0619, 121.4879);
  const data = new IslandData();
  loadTiles(data, f0);
  let best = null;
  for (const t of data.tiles.values()) for (const r of t.roads) {
    if (!(r.flags & 1) || !r.deck) continue;
    const k = Math.floor(r.pts.length / 4) * 2;
    const x = t.cx + r.pts[k], z = t.cz + r.pts[k + 1];
    const d = Math.hypot(x - f0.x, z - f0.z);
    if (!best || d < best.d) best = { d, x, z, deck: r.deck[Math.floor(r.deck.length / 2)] };
  }
  const focus = { x: best.x, z: best.z, y: best.deck };
  const amb = makeAmbient(data, 2468);
  let deckCars = 0, maxErr = 0;
  for (let i = 0; i < 60 * 10; i++) {
    amb.update(1 / 30, focus);
    for (const c of amb.cars) {
      if (c.gone || !c.edge || !c.edge.bridge) continue;
      deckCars++;
      maxErr = Math.max(maxErr, Math.abs(c.y - amb.edgeY(c.edge, amb.pointAt(c.edge, c.s))));
    }
  }
  check('bridge: traffic runs on the deck at deck height',
    deckCars > 200 && maxErr < 0.01 && within(amb.cars, focus, 350) >= 10,
    `${deckCars} deck car-frames, max height error ${maxErr.toFixed(3)} m`);
  // scooter visuals are merged down to a bounded mesh count, parts intact
  const sc = amb.cars.find(c => c.type === 'scooter' || c.type === 'scooter2') ||
    amb.parked.find(p => p.kind === 'scooter');
  let meshes = 0;
  sc.v.group.traverse(o => { if (o.isMesh) meshes++; });
  check('scooter visual: merged meshes, wheels/steering kept',
    meshes <= 20 && sc.v.wheels.length === 2 && !!sc.v.steering, `${meshes} meshes`);
  amb.dispose();
}

// r14 repro point 下埤頭 (x1322 z-2118, Peter's screenshot: zero cars /
// NPCs / parked in view) + sustained visibility + late tiles + exclude edge
{
  const focus = { x: 1322, y: 0, z: -2118 };
  const data = new IslandData();
  const amb = makeAmbient(data, 14014);
  const heading = { x: 0.3, z: -0.95 };
  // tiles not loaded yet: targets are 0, but the fill must survive the gap
  for (let i = 0; i < 30; i++) amb.update(1 / 30, focus, { heading });
  check('late tiles: no population before tiles load', amb.stats.active === 0);
  loadTiles(data, focus);
  focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
  let fillT = -1;
  const worst = { c: 0, n: 0, p: 0 };
  for (let i = 0; i < 30 * 20; i++) {
    amb.update(1 / 30, focus, { heading });
    if (fillT < 0 && amb.stats.cars >= 20 && nearest(amb.cars, focus) <= 40)
      fillT = (i + 1) / 30;
    if (i >= 90 && i % 30 === 0) {
      worst.c = Math.max(worst.c, nearest(amb.cars, focus));
      worst.n = Math.max(worst.n, nearest(amb.npcs, focus));
      worst.p = Math.max(worst.p, nearest(amb.parked, focus));
    }
  }
  check('late tiles: population fills within 1 s of tiles arriving',
    fillT > 0 && fillT <= 1, `fill at ${fillT.toFixed(2)} s, active=${amb.stats.active}`);
  check('下埤頭: nearest car/npc/parked within 40/35/50 m, sustained 20 s',
    worst.c <= 40 && worst.n <= 35 && worst.p <= 50,
    `worst nearest ${worst.c.toFixed(0)} m car, ${worst.n.toFixed(0)} m npc, ${worst.p.toFixed(0)} m parked`);
  amb.dispose();
}
{
  // just inside the excluded Taipei rect edge: reduced ambient population
  // on the outside roads, nothing inside the rect (no dead ring)
  const focus = { x: 1100, y: 0, z: 0 };
  const data = new IslandData();
  loadTiles(data, focus);
  focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
  const amb = makeAmbient(data, 777001);
  for (let i = 0; i < 90; i++) amb.update(1 / 30, focus, { heading: { x: 1, z: 0 } });
  check('exclude edge: population on outside roads, none inside the rect',
    amb.stats.active >= 10 &&
    ![...amb.cars, ...amb.npcs, ...amb.parked].some(e => !e.gone && inCity(e.x, e.z)),
    `active=${amb.stats.active}, nearest car ${nearest(amb.cars, focus).toFixed(0)} m`);
  amb.dispose();
}

console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
