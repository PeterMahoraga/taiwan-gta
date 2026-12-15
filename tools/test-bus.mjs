// node tools/test-bus.mjs : taking a bus swaps the player car physics to
// bus geometry/handling (src/vehicle/carPhysics.js setGeometry).
import RAPIER from '@dimforge/rapier3d-compat';
import { createCar } from '../src/vehicle/carPhysics.js';
import { HANDLING } from '../src/config/handling.js';
await RAPIER.init();
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
world.timestep = 1 / 60;
world.createCollider(RAPIER.ColliderDesc.cuboid(400, 1, 400).setTranslation(0, -1, 0));
const sedanGeom = { wheelRadius: 0.34,
  wheels: [[0.82, 1.45], [-0.82, 1.45], [0.82, -1.45], [-0.82, -1.45]].map(([x, z]) => ({ x, y: 0.34, z })),
  chassis: { hx: 0.88, hz: 2.25, y0: 0.3, y1: 1.2 }, cabin: { hx: 0.8, hz: 1.1, y0: 1.2, y1: 1.62, z: -0.1 } };
export const BUS_GEOM = { wheelRadius: 0.5, noCabin: true,
  wheels: [[0.95, 3.4], [-0.95, 3.4], [0.95, -3.4], [-0.95, -3.4]].map(([x, z]) => ({ x, y: 0.5, z })),
  chassis: { hx: 1.25, hz: 5.6, y0: 0.45, y1: 3.05 } };

const { body, phys } = createCar(RAPIER, world, sedanGeom, HANDLING.sedan, { x: 0, y: 0.2, z: 0, yaw: 0 });
phys.surfaceAt = () => 'asphalt';
const step = (input, secs) => { for (let i = 0; i < secs * 60; i++){ phys.step(1 / 60, input); world.step(); } };
step({ throttle: 0, brake: 1, steer: 0, handbrake: false }, 1);

phys.setGeometry(BUS_GEOM, HANDLING.bus);
body.setTranslation({ x: 0, y: phys.yc + 0.1, z: 0 }, true);
body.setLinvel({ x: 0, y: 0, z: 0 }, true); body.setAngvel({ x: 0, y: 0, z: 0 }, true);
ok(Math.abs(phys.collider.halfExtents().z - 5.6) < 0.01, 'bus collider is 11.2 m long (hz=' + phys.collider.halfExtents().z.toFixed(2) + ')');
ok(Math.abs(body.mass() - HANDLING.bus.mass) < 1, 'bus mass ' + Math.round(body.mass()) + ' kg');
ok(phys.surfaceAt !== null, 'surface callback survives the swap');
step({ throttle: 0, brake: 1, steer: 0, handbrake: false }, 1.5);
const y0 = body.translation().y;
ok(y0 > 1.2 && y0 < 2.2, 'bus settles on its wheels (body y=' + y0.toFixed(2) + ')');
step({ throttle: 1, brake: 0, steer: 0, handbrake: false }, 8);
const v = phys.forwardSpeed * 3.6;
ok(v > 35 && v < 95, 'bus accelerates like a bus (' + v.toFixed(0) + ' km/h after 8 s)');
let minV = 1e9;
for (let i = 0; i < 6 * 60; i++){ phys.step(1 / 60, { throttle: 0, brake: 1, steer: 0, handbrake: false }); world.step(); minV = Math.min(minV, Math.abs(phys.forwardSpeed)); }
ok(minV < 1.5, 'bus brakes to a stop (slowest ' + (minV * 3.6).toFixed(1) + ' km/h; holding S then engages reverse, as in SA)');
// full lock at walking pace: turning circle is bus-sized, not sedan-sized
body.setTranslation({ x: 0, y: phys.yc + 0.1, z: 0 }, true);
body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
body.setLinvel({ x: 0, y: 0, z: 0 }, true); body.setAngvel({ x: 0, y: 0, z: 0 }, true);
step({ throttle: 0.55, brake: 0, steer: 1, handbrake: false }, 14);
const t = body.translation(), travelled = Math.hypot(t.x, t.z);
ok(travelled > 4 && travelled < 60, 'bus turns in a wide circle (ended ' + travelled.toFixed(1) + ' m from start after 14 s full lock)');
// back to sedan
phys.setGeometry(sedanGeom, HANDLING.sedan);
ok(Math.abs(phys.collider.halfExtents().z - 2.25) < 0.01 && Math.abs(body.mass() - HANDLING.sedan.mass) < 1,
  'sedan geometry/mass restored');
console.log(fail ? 'SOME FAILED' : 'ALL PASS'); process.exit(fail ? 1 : 0);
