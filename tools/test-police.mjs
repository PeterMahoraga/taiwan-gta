// node tools/test-police.mjs : police pursuit steering (src/police.js)
import { stepUnit, unitsForWanted, POLICE } from '../src/police.js';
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
console.log(fail ? 'SOME FAILED' : 'ALL PASS'); process.exit(fail ? 1 : 0);
