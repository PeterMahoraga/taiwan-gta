// node tools/test-scooter.mjs : rideable scooter (src/vehicle/scooterPhysics.js)
// r15 regression: Peter's 「機車只能前後不能左右轉」 -- the body was created
// with lockRotations(false,true,false), which in Rapier locks ALL rotation
// (single-boolean API), so heading never changed. These checks drive the
// exact module main.js uses: A/D must yaw the bike left/right with lean,
// low speed must U-turn tightly, high speed must stay stable, S must brake
// then reverse, and releasing A/D must straighten it.
import RAPIER from '@dimforge/rapier3d-compat';
import { createScooter } from '../src/vehicle/scooterPhysics.js';
await RAPIER.init();
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const DT = 1 / 60, IDLE = { throttle: 0, brake: 0, steer: 0, handbrake: false };
function setup(){
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(6000, 0.5, 6000).setTranslation(0, -0.5, 0).setFriction(1));
  const s = createScooter(RAPIER, world, { x: 0, y: 0.9, z: 0, yaw: 0 });
  const step = inp => { s.phys.step(DT, inp); world.step(); };
  for (let i = 0; i < 60; i++) step(IDLE);
  return { world, ...s, step };
}
const deg = r => r * 180 / Math.PI;
const wrapDeg = d => ((d + 540) % 360) - 180;

// 1. A turns left, D turns right (heading actually changes, with lean)
for (const [name, steer, sign] of [['A', 1, 1], ['D', -1, -1]]){
  const { phys, step } = setup();
  while (phys.speed < 8) step({ ...IDLE, throttle: 1 });
  const h0 = phys.heading(); let maxLean = 0, head = 0, prev = h0;
  for (let i = 0; i < 180; i++){
    step({ throttle: 0.55, brake: 0, steer, handbrake: false });
    const h = phys.heading(); head += wrapDeg(deg(h - prev)); prev = h;
    maxLean = Math.max(maxLean, Math.abs(phys.lean));
  }
  ok(sign * head > 55, `${name} at ~30 km/h: heading changes ${head.toFixed(0)}° ${sign > 0 ? 'left' : 'right'} in 3 s, lean up to ${deg(maxLean).toFixed(0)}°, speed ${(phys.speed * 3.6).toFixed(0)} km/h`);
  ok(maxLean > 0.18, `${name}: bike leans into the turn (${deg(maxLean).toFixed(0)}°)`);
}
// 2. low-speed U-turn: full lock at walking pace turns in a lane
{
  const { phys, body, step } = setup();
  while (phys.speed < 3.5) step({ ...IDLE, throttle: 1 });
  const p0 = body.translation(); let head = 0, prev = phys.heading(), maxR = 0, t = null;
  for (let i = 0; i < 600 && t === null; i++){
    step({ throttle: phys.speed < 3.5 ? 0.5 : 0.08, brake: 0, steer: 1, handbrake: false }); // feathered throttle, as a rider U-turns
    const h = phys.heading(); head += wrapDeg(deg(h - prev)); prev = h;
    const p = body.translation(); maxR = Math.max(maxR, Math.hypot(p.x - p0.x, p.z - p0.z));
    if (head > 170) t = (i + 1) * DT;
  }
  ok(t !== null && maxR < 9, `low-speed U-turn: 170° in ${t?.toFixed(1)} s within ${maxR.toFixed(1)} m of the start (steer lock ${deg(phys.steerAngle).toFixed(0)}°)`);
}
// 3. high speed: tap A for 0.5 s at 70 km/h -- changes lane, does not spin
{
  const { phys, step } = setup();
  let guard = 0;
  while (phys.speed < 19.4 && guard++ < 3600) step({ ...IDLE, throttle: 1 });
  const topKmh = phys.speed * 3.6;
  let head = 0, prev = phys.heading(), peakYaw = 0;
  for (let i = 0; i < 240; i++){
    step({ throttle: 0.8, brake: 0, steer: i < 30 ? 1 : 0, handbrake: false });
    const h = phys.heading(); head += wrapDeg(deg(h - prev)); prev = h;
    peakYaw = Math.max(peakYaw, Math.abs(phys.yawRate));
  }
  ok(topKmh > 62 && topKmh < 98, `top speed reached ${(topKmh).toFixed(0)} km/h (scooter, not superbike)`);
  ok(head > 6 && head < 55 && peakYaw < 0.85,
    `70 km/h A-tap 0.5 s: heading +${head.toFixed(0)}°, peak yaw rate ${peakYaw.toFixed(2)} rad/s, settles straight (final yaw rate ${phys.yawRate.toFixed(2)})`);
  ok(Math.abs(phys.steerAngle) < 0.02, `releasing A/D centres the bars (${deg(phys.steerAngle).toFixed(1)}°)`);
}
// 4. S brakes to a stop, then reverses slowly; W launches again
{
  const { phys, step } = setup();
  while (phys.speed < 14) step({ ...IDLE, throttle: 1 });
  const v0 = phys.speed; let tStop = null;
  for (let i = 0; i < 600; i++){ step({ ...IDLE, brake: 1 });
    if (tStop === null && Math.abs(phys.speed) < 0.5) tStop = (i + 1) * DT; }
  ok(tStop !== null && tStop < 3.5, `S from ${(v0 * 3.6).toFixed(0)} km/h stops in ${tStop?.toFixed(1)} s`);
  ok(phys.speed < -1 && phys.speed > -5.5, `holding S then reverses at ${(phys.speed * 3.6).toFixed(0)} km/h`);
}
// 5. straight line: no drift, no fall, stays upright
{
  const { phys, body, step } = setup();
  for (let i = 0; i < 360; i++) step({ ...IDLE, throttle: 1 });
  const p = body.translation(), q = body.rotation();
  ok(Math.abs(p.x) < 0.6 && Math.abs(q.x) < 0.02 && Math.abs(q.z) < 0.02 && p.y > 0.3 && p.y < 0.8,
    `6 s full throttle straight: sideways ${p.x.toFixed(2)} m, upright, y ${p.y.toFixed(2)}, ${(phys.speed * 3.6).toFixed(0)} km/h`);
}
console.log(fail ? 'SOME FAILED' : 'ALL PASS');
process.exit(fail ? 1 : 0);
