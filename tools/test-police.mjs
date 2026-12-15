// node tools/test-police.mjs : police pursuit steering (src/police.js)
import { stepUnit, unitsForWanted, POLICE, Police } from '../src/police.js';
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

ok(unitsForWanted(0) === 0 && unitsForWanted(1) === 1 && unitsForWanted(5) === POLICE.maxUnits,
  'units by stars: 0->0, 1->1, 5->' + unitsForWanted(5));

// chase a fleeing car: closes in and stays with it
{
  const u = { x: 0, z: -140, yaw: 0, speed: 0 };
  const t = { x: 0, z: 0, vx: 0, vz: 13 };
  let min = 1e9;
  for (let i = 0; i < 60 * 30; i++){ t.z += t.vz / 60; const { dist } = stepUnit(u, 1 / 60, t, { wanted: 2 }); min = Math.min(min, dist); }
  ok(min < 12, 'catches a 47 km/h fleeing car (closest ' + min.toFixed(1) + ' m)');
}
// walker: stops in a ring, does not run him over
{
  const u = { x: 0, z: -80, yaw: 0, speed: 0 };
  const t = { x: 0, z: 0, vx: 0, vz: 0 };
  let min = 1e9, last = null;
  for (let i = 0; i < 60 * 20; i++){ last = stepUnit(u, 1 / 60, t, { wanted: 1, onFoot: true }); min = Math.min(min, last.dist); }
  ok(min > 4 && last.dist < POLICE.bustRadius && Math.abs(u.speed) < 1,
    'stops in the bust ring (closest ' + min.toFixed(1) + ' m, final ' + last.dist.toFixed(1) + ' m, speed ' + u.speed.toFixed(1) + ')');
}
// target behind: reverses round instead of driving away forever
{
  const u = { x: 0, z: 0, yaw: 0, speed: 8 };
  const t = { x: 0, z: -14, vx: 0, vz: 0 };
  let min = 1e9;
  for (let i = 0; i < 60 * 12; i++){ const { dist } = stepUnit(u, 1 / 60, t, { wanted: 1, onFoot: true }); min = Math.min(min, dist); }
  ok(min < POLICE.bustRadius, 'turns round to a target behind (closest ' + min.toFixed(1) + ' m)');
}
// r14: 2 stars must mean 2 units within 60 m inside 10 s, even when
// main's spawnPoint answers with a far-away road (the old spawn->despawn
// loop that left units=0 in Peter's screenshot) or with nothing at all.
function policeSim(spawnPoint, { wanted = 2, seconds = 12, obstacle = null } = {}) {
  const scene = { add() {}, remove() {} };
  const pol = new Police(scene, { groundAt: () => 0, spawnPoint, obstacle });
  const focus = { x: 0, y: 0, z: 0 };
  let bothNearT = -1, minUnits = Infinity, maxSpawnD = 0;
  for (let i = 0; i < seconds * 30; i++) {
    pol.update(1 / 30, { focus, pos: focus, vel: { x: 0, z: 0 }, wanted,
      onFoot: true, inVehicle: false, flying: false });
    if (i === 0) for (const u of pol.units)
      maxSpawnD = Math.max(maxSpawnD, Math.hypot(u.x, u.z));
    minUnits = Math.min(minUnits, pol.units.length);
    if (bothNearT < 0 && pol.units.length >= 2 &&
        pol.units.every(u => Math.hypot(u.x, u.z) <= 60)) bothNearT = (i + 1) / 30;
  }
  return { pol, bothNearT, minUnits, maxSpawnD,
    dists: pol.units.map(u => Math.hypot(u.x, u.z)) };
}
{
  // spawnPoint snaps to a road 400 m away (nearestRoad search radius)
  const r = policeSim((f, ang) => ({ x: f.x + Math.sin(ang) * 400, z: f.z + Math.cos(ang) * 400, yaw: 0 }));
  ok(r.minUnits === 2 && r.bothNearT > 0 && r.bothNearT <= 10,
    `far spawnPoint: 2 units kept, both within 60 m by ${r.bothNearT.toFixed(1)} s ` +
    `(spawn ${r.maxSpawnD.toFixed(0)} m, final ${r.dists.map(d => d.toFixed(0)).join('/')} m)`);
}
{
  const r = policeSim(() => null);
  ok(r.minUnits === 2 && r.bothNearT > 0 && r.bothNearT <= 10,
    `null spawnPoint: fallback ring, both within 60 m by ${r.bothNearT.toFixed(1)} s ` +
    `(spawn ${r.maxSpawnD.toFixed(0)} m)`);
}
{
  const r = policeSim((f, ang, dist) => ({ x: f.x + Math.sin(ang) * dist, z: f.z + Math.cos(ang) * dist, yaw: ang + Math.PI }));
  ok(r.minUnits === 2 && r.bothNearT > 0 && r.bothNearT <= 10 && r.maxSpawnD <= 95,
    `road spawnPoint: spawn <=95 m, both within 60 m by ${r.bothNearT.toFixed(1)} s`);
}
{
  // permanently veering obstacle: arrival guarantee still lands them close
  const r = policeSim(() => null, { obstacle: () => 1 });
  ok(r.minUnits === 2 && r.bothNearT > 0 && r.bothNearT <= 10,
    `blocked streets: both within 60 m by ${r.bothNearT.toFixed(1)} s (final ${r.dists.map(d => d.toFixed(0)).join('/')} m)`);
}
{
  const r = policeSim(() => null, { wanted: 1 });
  ok(r.pol.units.length === 1, '1 star: exactly 1 unit');
  const scene = { add() {}, remove() {} };
  const pol = new Police(scene, { groundAt: () => 0, spawnPoint: () => null });
  const focus = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 90; i++) pol.update(1 / 30, { focus, pos: focus, vel: { x: 0, z: 0 },
    wanted: 2, onFoot: true, inVehicle: false, flying: false });
  for (let i = 0; i < 90; i++) pol.update(1 / 30, { focus, pos: focus, vel: { x: 0, z: 0 },
    wanted: 0, onFoot: true, inVehicle: false, flying: false });
  ok(pol.units.length === 0, 'wanted cleared: units despawn');
}
console.log(fail ? 'SOME FAILED' : 'ALL PASS'); process.exit(fail ? 1 : 0);
