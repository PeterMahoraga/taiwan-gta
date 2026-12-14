// Climbing test (node + Rapier, no browser). Builds walls, ledges, a thin
// wall and the player car, puts the walker (same capsule and character
// controller settings as main.js) 0.5 m in front of each, presses jump, and
// runs src/climb.js like main.js does. Then walks a few more frames with the
// character controller to check the walker stays up there.
// It does NOT show what the screen looks like.
import RAPIER from '@dimforge/rapier3d-compat';
import { findLedge, startClimb, climbStep } from '../src/climb.js';
import { CLIMB } from '../src/config/climb.js';
import { HANDLING } from '../src/config/handling.js';
import { createCar } from '../src/vehicle/carPhysics.js';
import { sedanGeometry } from './car-geom.mjs';

await RAPIER.init();
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };

function setup(build) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(200, 0.5, 200).setTranslation(0, -0.5, 0));
  const box = (x, y, z, hx, hy, hz) => world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z));
  build(world, box);
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, CLIMB.feet, 0));
  const col = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.34).setFriction(0.6), body);
  const ctrl = world.createCharacterController(0.02);
  ctrl.setSlideEnabled(true); ctrl.setMaxSlopeClimbAngle(45 * Math.PI / 180); ctrl.setMinSlopeSlideAngle(50 * Math.PI / 180);
  ctrl.enableAutostep(0.4, 0.25, true); ctrl.enableSnapToGround(0.45);
  for (let i = 0; i < 5; i++) world.step();
  return { world, body, col, ctrl };
}
// walker at z = 0 facing +z; obstacle face at z = 0.84 (0.5 m gap from the capsule)
function attempt(name, build, expect) {
  const { world, body, col, ctrl } = setup(build);
  const pos = body.translation(), dir = { x: 0, z: 1 };
  const ledge = findLedge(world, RAPIER, col, pos, dir);
  if (!expect) { check(!ledge, `${name}: no climb (${ledge ? ledge.kind + ' to ' + ledge.top.toFixed(2) : 'jumps instead'})`); return; }
  if (!ledge) { check(false, `${name}: found nothing to climb`); return; }
  const c = startClimb(ledge, pos, dir); let r, t = 0;
  do { r = climbStep(c, 1 / 60); body.setNextKinematicTranslation(r.pos); world.step(); t += 1 / 60; } while (!r.done && t < 5);
  // then walk forward 1 s with the controller (as main.js)
  let vy = 0, low = Infinity;
  for (let i = 0; i < 60; i++) {
    vy -= 9.81 / 60; ctrl.computeColliderMovement(col, { x: 0, y: vy / 60, z: expect.walk ? 1.2 / 60 : 0 });
    const m = ctrl.computedMovement(), p = body.translation();
    body.setNextKinematicTranslation({ x: p.x + m.x, y: Math.max(CLIMB.feet, p.y + m.y), z: p.z + m.z });
    world.step(); if (ctrl.computedGrounded()) vy = 0;
    low = Math.min(low, body.translation().y - CLIMB.feet);
  }
  const feet = body.translation().y - CLIMB.feet;
  check(ledge.kind === expect.kind && Math.abs(feet - expect.top) < 0.12 && low > expect.top - 0.12,
    `${name}: ${ledge.kind} in ${t.toFixed(2)} s, feet at ${feet.toFixed(2)} m after 1 s walking on (top ${expect.top} m, lowest ${low.toFixed(2)} m)`);
}
const face = 0.84;
for (const h of [0.6, 1.2, 1.8, 2.3]) attempt(`wall ${h} m`, (w, box) => box(0, h / 2, face + 2, 3, h / 2, 2), { kind: 'climb', top: h, walk: true });
attempt('wall 2.9 m (too high)', (w, box) => box(0, 1.45, face + 2, 3, 1.45, 2), null);
attempt('kerb 0.3 m (walked up, no climb)', (w, box) => box(0, 0.15, face + 2, 3, 0.15, 2), null);
attempt('ledge 1.5 m under a ceiling 1 m above it', (w, box) => { box(0, 0.75, face + 2, 3, 0.75, 2); box(0, 2.6, face + 2.5, 3, 0.1, 2); }, null);
attempt('thin wall 1.0 m: vault over', (w, box) => box(0, 0.5, face + 0.1, 3, 0.5, 0.1), { kind: 'vault', top: 0, walk: false });
attempt('fence 2.0 m, thin: climb to its top is not offered', (w, box) => box(0, 1.0, face + 0.06, 3, 1.0, 0.06), null);
// the player car, side on: climb onto the roof
{
  const G = sedanGeometry();
  const roof = G.cabin.y1;
  attempt(`player car roof (${roof.toFixed(2)} m)`, (w) => {
    const c = createCar(RAPIER, w, G, HANDLING.sedan, { x: 0, y: 0, z: face + G.chassis.hx, yaw: Math.PI / 2 });
    for (let i = 0; i < 120; i++) { c.phys.step(1 / 60, { throttle: 0, brake: 0, steer: 0, handbrake: true }); w.step(); }
  }, { kind: 'climb', top: +roof.toFixed(2), walk: false });
}
console.log(fail ? `\n${fail} FAIL` : '\nall PASS');
process.exit(fail ? 1 : 0);
