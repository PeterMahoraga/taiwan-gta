// Ground and chase camera test (npm run test-ground, also part of npm test).
// Reproduces the bug Peter hit on 2026-12-14: driving past 1.2 km from NTUT
// the car fell through the world and the camera lay on the paving.
// Checks, headless (Rapier + three.js maths, no browser, no screenshot):
//   1. the old fixed ±1200 m ground box really drops the car at x = 1500 m
//   2. the following ground (src/physics/worldGround.js) keeps it on the
//      ground while driving 120 km/h from 1.1 km out to beyond 1.4 km
//   3. during that drive the near/far chase camera stays above the ground,
//      above the car's roof line and looks straight at the car
//   4. FallGuard puts a car that fell to y = -20 back upright on the ground
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { HANDLING } from '../src/config/handling.js';
import { createCar } from '../src/vehicle/carPhysics.js';
import { ChaseCamera } from '../src/camera/chaseCamera.js';
import { createFollowGround, FallGuard } from '../src/physics/worldGround.js';
import { sedanGeometry } from './car-geom.mjs';
await RAPIER.init();
const geom = sedanGeometry(), H = HANDLING.sedan, DT = 1 / 60;
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
const IDLE = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const GAS = { throttle: 1, brake: 0, steer: 0, handbrake: false };
const yaw90 = Math.PI / 2; // heading +x (east, away from NTUT)

// 1. old ground: one fixed box, half size 1200 m
{
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(1200, 0.5, 1200).setTranslation(0, -0.5, 0).setFriction(1));
  const car = createCar(RAPIER, world, geom, H, { x: 1500, y: 0, z: 0, yaw: yaw90 });
  for (let i = 0; i < 180; i++) { car.phys.step(DT, IDLE); world.step(); }
  const y = car.body.translation().y;
  check(y < -8, `old ±1200 m ground: car placed at x=1500 m is at y=${y.toFixed(1)} m after 3 s (bug reproduced: it falls)`);
}

// 2 + 3. following ground, drive east at full throttle with the chase camera
{
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const ground = createFollowGround(RAPIER, world);
  const car = createCar(RAPIER, world, geom, H, { x: 1100, y: 0, z: 0, yaw: yaw90 });
  const pos = () => car.body.translation();
  ground.follow(1100, 0);
  for (let i = 0; i < 90; i++) { car.phys.step(DT, IDLE); world.step(); }
  // get up to ~120 km/h first, then measure from there
  let t = 0;
  while (car.phys.forwardSpeed < 120 / 3.6 && t < 30) {
    const p = pos(); ground.follow(p.x, p.z); car.phys.step(DT, GAS); world.step(); t += DT;
  }
  const cam = new THREE.PerspectiveCamera(62, 16 / 9, 0.25, 3000), chase = new ChaseCamera(cam);
  const obj = new THREE.Object3D();
  const ray = (o, d, len) => world.castRay(new RAPIER.Ray({ x: o.x, y: o.y, z: o.z }, { x: d.x, y: d.y, z: d.z }), len, true,
    undefined, undefined, undefined, car.body);
  let minY = Infinity, maxVy = 0, minCamY = Infinity, minCamAboveTarget = Infinity, maxLookErr = 0, minArm = Infinity, maxArm = 0;
  const x0 = pos().x;
  for (const mode of ['near', 'far']) {
    chase.mode = mode; chase.reset();
    for (let i = 0; i < 300; i++) {
      const p = pos(); ground.follow(p.x, p.z);
      car.phys.step(DT, GAS); world.step();
      const q = car.body.rotation(), p2 = pos();
      obj.position.set(p2.x, p2.y, p2.z); obj.quaternion.set(q.x, q.y, q.z, q.w);
      const { target } = chase.update(DT, obj, Math.abs(car.phys.forwardSpeed), ray);
      minY = Math.min(minY, p2.y); maxVy = Math.max(maxVy, Math.abs(car.body.linvel().y));
      minCamY = Math.min(minCamY, cam.position.y); minCamAboveTarget = Math.min(minCamAboveTarget, cam.position.y - target.y);
      const want = target.clone().sub(cam.position).normalize(), look = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
      maxLookErr = Math.max(maxLookErr, look.angleTo(want) * 180 / Math.PI);
      const arm = cam.position.distanceTo(target); minArm = Math.min(minArm, arm); maxArm = Math.max(maxArm, arm);
    }
  }
  const x1 = pos().x;
  check(minY > 0.5 && x1 > 1400, `following ground: drove x ${x0.toFixed(0)} → ${x1.toFixed(0)} m at ${(car.phys.forwardSpeed * 3.6).toFixed(0)} km/h, lowest car height ${minY.toFixed(2)} m (rest ${car.phys.yc.toFixed(2)} m)`);
  check(maxVy < 0.5, `no bump when the ground moves in 30 m steps: largest vertical speed ${maxVy.toFixed(2)} m/s`);
  check(minCamY > 1.5 && minCamAboveTarget > 0.5, `chase camera stays up: lowest camera ${minCamY.toFixed(2)} m above ground, at least ${minCamAboveTarget.toFixed(2)} m above the look-at point`);
  check(maxLookErr < 1, `chase camera looks at the car: largest aim error ${maxLookErr.toFixed(2)}°`);
  check(minArm > 5.5 && maxArm < 10.5, `chase camera distance ${minArm.toFixed(1)}-${maxArm.toFixed(1)} m (near 6-8.5, far 7.5-10)`);
}

// 4. fall guard
{
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const ground = createFollowGround(RAPIER, world);
  const car = createCar(RAPIER, world, geom, H, { x: 0, y: 0, z: 0, yaw: 0 });
  const guard = new FallGuard();
  for (let i = 0; i < 120; i++) { ground.follow(0, 0); car.phys.step(DT, IDLE); world.step(); guard.update(car.body, DT); }
  car.body.setTranslation({ x: 0, y: -20, z: 0 }, true); car.body.setLinvel({ x: 0, y: -30, z: 0 }, true);
  const restored = guard.update(car.body, DT);
  for (let i = 0; i < 180; i++) { car.phys.step(DT, IDLE); world.step(); guard.update(car.body, DT); }
  const p = car.body.translation(), q = car.body.rotation(), up = 1 - 2 * (q.x * q.x + q.z * q.z);
  check(restored && p.y > 0.5 && up > 0.99 && Math.hypot(p.x, p.z) < 1, `fall guard: car dropped to y=-20 is back at (${p.x.toFixed(1)}, ${p.y.toFixed(2)}, ${p.z.toFixed(1)}), upright ${up.toFixed(3)}`);
}
console.log(fail ? `${fail} FAILED` : 'all ground/camera checks passed');
process.exit(fail ? 1 : 0);
