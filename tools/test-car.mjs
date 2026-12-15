// Car physics test (npm run test-car, also part of npm test).
// Drives the player sedan with src/vehicle/carPhysics.js and the
// 國民轎車 entry of src/config/handling.js on flat Rapier ground and prints
// the numbers docs/SA-STYLE-SPEC.md section 18 asks for:
//   0-100 km/h time (target 10-13 s), braking distance from 100 km/h
//   (target 38-45 m), handbrake turn at 60 km/h (yaw rate vs no handbrake).
// Plus: the car sits on its drawn wheels, stays still at rest, reaches its
// top speed, reverses, turns at full lock without rolling over, lands a drop.
// It tests the physics model only; it does not show what the screen looks like.
import RAPIER from '@dimforge/rapier3d-compat';
import { HANDLING } from '../src/config/handling.js';
import { createCar } from '../src/vehicle/carPhysics.js';
import { sedanGeometry } from './car-geom.mjs';
await RAPIER.init();
const geom = sedanGeometry(), H = HANDLING.sedan, DT = 1 / 60;
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
const IDLE = { throttle: 0, brake: 0, steer: 0, handbrake: false };
function setup(opts = {}) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(6000, 0.5, 6000).setTranslation(0, -0.5, 0).setFriction(1));
  const car = createCar(RAPIER, world, geom, H, opts);
  const step = inp => { car.phys.step(DT, inp); world.step(); };
  for (let i = 0; i < 90; i++) step(IDLE);
  return { world, car, step };
}
const yawRate = car => { const a = car.body.angvel(); return a.y; };
const upY = car => { const q = car.body.rotation(); return 1 - 2 * (q.x * q.x + q.z * q.z); };
const kmh = car => car.phys.forwardSpeed * 3.6;
console.log(`car ${geom.width.toFixed(2)} m wide, wheelbase ${(geom.wheels[0].z - geom.wheels[2].z).toFixed(2)} m, track ${(geom.wheels[0].x - geom.wheels[1].x).toFixed(2)} m, wheel radius ${geom.wheelRadius.toFixed(3)} m, ${H.mass} kg ${H.driveType === 'F' ? 'FWD' : H.driveType}`);

// 1. sits on its wheels
{
  const { car, step } = setup();
  const w = car.phys.wheels, load = w.reduce((s, x) => s + x.Fz, 0);
  check(w.every(x => x.contact) && w.every(x => Math.abs(x.x - car.phys.restX) < 0.03),
    `at rest: 4 wheels on the ground, compression ${w.map(x => x.x.toFixed(3)).join('/')} m (drawn position ${car.phys.restX.toFixed(3)} m ±0.03)`);
  check(Math.abs(load / (H.mass * 9.81) - 1) < 0.03, `static wheel loads ${w.map(x => Math.round(x.Fz)).join('/')} N, sum = ${(load / (H.mass * 9.81) * 100).toFixed(1)}% of weight`);
  const p0 = car.body.translation();
  for (let i = 0; i < 300; i++) step(IDLE);
  const p1 = car.body.translation(), d = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  check(d < 0.05, `no input for 5 s: car moves ${(d * 100).toFixed(1)} cm`);
}
// 2. 0-100 and top speed
let accelTime = null;
{
  const { car, step } = setup();
  const gears = []; let t = 0, top = 0;
  for (let i = 0; i < 70 * 60; i++) {
    step({ ...IDLE, throttle: 1 }); t += DT;
    if (gears.at(-1) !== car.phys.gear) gears.push(car.phys.gear);
    if (accelTime === null && kmh(car) >= 100) accelTime = t;
    top = Math.max(top, kmh(car));
  }
  check(accelTime !== null && accelTime >= 10 && accelTime <= 13, `0-100 km/h: ${accelTime?.toFixed(2)} s (target 10-13 s)`);
  check(gears.join('') === '12345', `gears used while accelerating: ${gears.join(' → ')}`);
  check(top >= 170 && top <= 185, `top speed after 70 s: ${top.toFixed(1)} km/h (maxVelocity ${H.maxVelocity})`);
}
// 3. 100-0 braking
{
  const { car, step } = setup();
  while (kmh(car) < 100) step({ ...IDLE, throttle: 1 });
  const p0 = car.body.translation(), v0 = kmh(car);
  let maxKappa = 0, t = 0;
  while (car.phys.forwardSpeed > 0.05 && t < 15) { step({ ...IDLE, brake: 1 }); t += DT;
    if (car.phys.forwardSpeed > 5) for (const w of car.phys.wheels) maxKappa = Math.min(maxKappa, w.kappa); }
  const p1 = car.body.translation(), d = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  check(d >= 38 && d <= 45, `braking from ${v0.toFixed(1)} km/h: stops in ${d.toFixed(1)} m, ${t.toFixed(2)} s (target 38-45 m)`);
  check(Math.abs(p1.x - p0.x) < 0.5, `braking stays straight: sideways ${Math.abs(p1.x - p0.x).toFixed(2)} m, ABS held the most negative wheel slip at ${maxKappa.toFixed(2)} above 18 km/h (no lock)`);
}
// 4. handbrake turn at 60 km/h vs plain full-lock turn
function turn(hand) {
  const { car, step } = setup();
  while (kmh(car) < 60) step({ ...IDLE, throttle: 1 });
  let peak = 0, minUp = 1, heading = 0;
  for (let i = 0; i < 90; i++) {
    step({ throttle: 0, brake: 0, steer: 1, handbrake: hand && i < 60 });
    peak = Math.max(peak, Math.abs(yawRate(car))); minUp = Math.min(minUp, upY(car));
    heading += yawRate(car) * DT;
  }
  return { peak, minUp, heading: heading * 180 / Math.PI };
}
{
  const a = turn(false), b = turn(true);
  check(b.peak > a.peak * 1.3, `60 km/h full steer: peak yaw rate ${a.peak.toFixed(2)} rad/s without handbrake, ${b.peak.toFixed(2)} rad/s with handbrake (×${(b.peak / a.peak).toFixed(2)}); heading change in 1.5 s ${a.heading.toFixed(0)}° vs ${b.heading.toFixed(0)}°`);
  check(a.minUp > 0.8 && b.minUp > 0.8, `no rollover in either turn (lowest roof-up value ${Math.min(a.minUp, b.minUp).toFixed(2)}, 1 = level)`);
}
// 5. reverse
{
  const { car, step } = setup();
  const z0 = car.body.translation().z;
  for (let i = 0; i < 180; i++) step({ ...IDLE, brake: 1 });
  check(car.phys.gear === -1 && car.body.translation().z < z0 - 2, `hold S from rest: gear ${car.phys.gear < 0 ? 'R' : car.phys.gear}, backs up ${(z0 - car.body.translation().z).toFixed(1)} m in 3 s`);
}
// 6. drop from 2 m lands on its wheels
{
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(100, 0.5, 100).setTranslation(0, -0.5, 0).setFriction(1));
  const car = createCar(RAPIER, world, geom, H, { y: 2 });
  for (let i = 0; i < 180; i++) { car.phys.step(DT, IDLE); world.step(); }
  check(upY(car) > 0.98 && car.phys.wheels.every(w => w.contact), `drop from 2 m: lands upright on 4 wheels (y ${car.body.translation().y.toFixed(2)})`);
}
// 7. r15 steering feel (Peter: 車輛有點難控制方向): city agility, fast
// self-centring, high-speed stability
{
  // 40 km/h city corner: 90 degrees promptly, no spin
  const { car, step } = setup();
  while (kmh(car) < 40) step({ ...IDLE, throttle: 1 });
  let head = 0, t = null;
  for (let i = 0; i < 600 && t === null; i++){
    step({ throttle: 0.25, brake: 0, steer: 1, handbrake: false });
    head += yawRate(car) * DT; if (head > Math.PI / 2) t = (i + 1) * DT;
  }
  check(t !== null && t < 3, `40 km/h full lock: 90° corner in ${t?.toFixed(2)} s`);
}
{
  // release the key at 60 km/h: wheel centres fast, car straightens
  const { car, step } = setup();
  while (kmh(car) < 60) step({ ...IDLE, throttle: 1 });
  for (let i = 0; i < 90; i++) step({ throttle: 0.3, brake: 0, steer: 1, handbrake: false });
  const held = car.phys.steerAngle * 180 / Math.PI;
  let tRet = null;
  for (let i = 0; i < 180; i++){
    step({ throttle: 0.3, brake: 0, steer: 0, handbrake: false });
    if (tRet === null && Math.abs(car.phys.steerAngle) < 0.02) tRet = (i + 1) * DT;
  }
  check(held > 8 && held < 19 && tRet !== null && tRet < 0.3,
    `60 km/h held steer ${held.toFixed(1)}° (was 20°), centres in ${tRet?.toFixed(2)} s on release (was 0.42 s)`);
}
{
  // 100 km/h lane change: A 0.6 s, D 0.6 s, release -- settles, no fishtail
  const { car, step } = setup();
  while (kmh(car) < 100) step({ ...IDLE, throttle: 1 });
  let head = 0, peak = 0;
  for (let i = 0; i < 300; i++){
    step({ throttle: 0.4, brake: 0, steer: i < 36 ? 1 : i < 72 ? -1 : 0, handbrake: false });
    head += yawRate(car) * DT; peak = Math.max(peak, Math.abs(yawRate(car)));
  }
  check(Math.abs(head * 180 / Math.PI) < 24 && Math.abs(yawRate(car)) < 0.08,
    `100 km/h lane change: heading error ${(head * 180 / Math.PI).toFixed(1)}° after 5 s (was -34°), peak yaw ${peak.toFixed(2)} rad/s, settled`);
}
{
  // parking pace: full lock circle stays tight
  const { car, step } = setup();
  while (kmh(car) < 15) step({ ...IDLE, throttle: 1 });
  const pts = [];
  for (let i = 0; i < 360; i++){
    step({ throttle: 0.22, brake: 0, steer: 1, handbrake: false });
    const p = car.body.translation(); pts.push([p.x, p.z]);
  }
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const r = pts.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cz), 0) / pts.length;
  check(r < 7.5, `low-speed full-lock circle radius ~${r.toFixed(1)} m at ${(kmh(car)).toFixed(0)} km/h`);
}
console.log(fail ? `${fail} FAILED` : 'all PASS');
process.exit(fail ? 1 : 0);
