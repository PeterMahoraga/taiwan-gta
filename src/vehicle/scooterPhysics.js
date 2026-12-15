// Rideable scooter physics (r15). Rapier ray-cast vehicle, two wheels in
// line, yaw-only body rotation; everything else (steering lock by speed,
// engine taper, brakes/reverse, lean for the visual) is computed here so
// tools/test-scooter.mjs can drive it in node exactly as main.js does.
//
// Root cause of Peter's 「機車只能前後不能左右轉」: main.js created the body
// with .lockRotations(false, true, false). In Rapier's JS API
// lockRotations(locked) is a single boolean for ALL axes (the extra
// arguments are ignored), so the body could not yaw at all -- A/D only
// produced a sideways drift, heading stayed at exactly 0.0 degrees in the
// node reproduction. The per-axis API is enabledRotations(x, y, z); a
// scooter wants yaw only: enabledRotations(false, true, false). The
// steering sign was also inverted for this wheel setup (positive Rapier
// wheel steering yaws right), so A turned right once yaw was unlocked.
import { SCOOTER } from '../config/handling.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createScooter(RAPIER, world, { x = 0, y = 0.9, z = 0, yaw = 0 } = {}){
  const S = SCOOTER;
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(x, y, z)
    .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) })
    .setLinearDamping(S.linearDamping).setAngularDamping(S.angularDamping)
    .setCanSleep(false).setCcdEnabled(true)
    .enabledRotations(false, true, false));   // yaw only: cannot fall over
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.3, 0.42, 0.95)
    .setDensity(S.density).setFriction(0.55), body);
  const controller = world.createVehicleController(body);
  for (const pz of [S.wheelZ, -S.wheelZ]){
    controller.addWheel({ x: 0, y: -0.05, z: pz }, { x: 0, y: -1, z: 0 },
      { x: -1, y: 0, z: 0 }, S.suspensionRest, S.wheelRadius);
    const i = controller.numWheels() - 1;
    controller.setWheelSuspensionStiffness(i, S.suspensionStiffness);
    controller.setWheelSuspensionCompression(i, S.suspensionCompression);
    controller.setWheelSuspensionRelaxation(i, S.suspensionRelaxation);
    controller.setWheelMaxSuspensionTravel(i, S.maxSuspensionTravel);
    controller.setWheelFrictionSlip(i, i === 0 ? S.frictionSlipFront : S.frictionSlipRear);
    if (controller.setWheelSideFrictionStiffness)
      controller.setWheelSideFrictionStiffness(i, S.sideFrictionStiffness);
  }
  const phys = new ScooterPhysics(body, controller);
  return { body, controller, phys };
}

export class ScooterPhysics {
  constructor(body, controller){
    this.body = body; this.controller = controller;
    this.steerAngle = 0;      // rad, + = left (A), as the car physics
    this.lean = 0;            // rad for the visual, - = leaned left
    this.speed = 0;           // signed forward speed m/s
    this.yawRate = 0;
  }
  // steering lock shrinks with speed: big angle for U-turns, small and
  // stable at speed (SA bike feel, no tank-slapper from a tap of A/D)
  lockAt(v){
    const S = SCOOTER;
    return S.lockHigh + (S.lockLow - S.lockHigh) * Math.exp(-Math.abs(v) / S.lockSpeed);
  }
  heading(){
    const q = this.body.rotation();
    return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
  }
  // input: throttle 0..1 (W), brake 0..1 (S: brake, then reverse at a stop),
  // steer -1..1 (+ = left), handbrake bool (Space)
  step(dt, input){
    const S = SCOOTER, body = this.body, ctrl = this.controller;
    const q = body.rotation(), lv = body.linvel();
    const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    this.speed = lv.x * fx + lv.z * fz;
    this.yawRate = body.angvel().y;
    const v = this.speed;

    // steering: rate-limited toward the speed-sensitive target, faster
    // return to centre than turn-in so releasing A/D straightens the bike
    const target = clamp(input.steer || 0, -1, 1) * this.lockAt(v);
    // turn-in rate scales with the available lock: a tap at speed is a
    // lane change, not a swerve; return to centre stays fast
    const rate = Math.abs(target) > Math.abs(this.steerAngle)
      ? S.steerRate * clamp(this.lockAt(v) / 0.3, 0.35, 1) : S.steerReturnRate;
    this.steerAngle += clamp(target - this.steerAngle, -rate * dt, rate * dt);

    // engine: strong launch, tapering to a scooter top speed; S brakes
    // first and only reverses (slowly) once nearly stopped
    const m = body.mass();
    let engine = 0, brake = 0;
    if (input.throttle > 0){
      const a = S.accel * clamp(1 - v / S.topSpeed, 0, 1) + (v < S.topSpeed ? 0.35 : 0);
      engine = m * a * input.throttle;          // axle -x: Rapier forward = +z (bike nose)
    }
    if (input.brake > 0){
      if (v > 0.8) brake = S.brakeForce * input.brake;
      else if (v > -S.reverseSpeed) engine = -m * S.reverseAccel * input.brake;
    }
    if (input.handbrake) brake = Math.max(brake, S.brakeForce * 1.2);
    if (!input.throttle && !input.brake && !input.handbrake)
      brake = Math.abs(v) > 0.4 ? S.coastBrake : S.holdBrake;

    for (let i = 0; i < ctrl.numWheels(); i++){
      // front wheel steers; with the -x axle, +steerAngle (left, A) is
      // positive Rapier wheel steering and yaws the bike left
      ctrl.setWheelSteering(i, i === 0 ? this.steerAngle : 0);
      ctrl.setWheelEngineForce(i, i === 1 ? engine : 0);
      ctrl.setWheelBrake(i, input.handbrake && i === 0 ? brake * 0.25 : brake);
    }
    // gentle yaw damping when the rider is not steering: kills wobble
    // after a turn without fighting an intentional turn
    if (!input.steer && Math.abs(this.yawRate) > 0.02)
      body.applyTorqueImpulse({ x: 0, y: -this.yawRate * m * S.yawDamp * dt, z: 0 }, true);
    ctrl.updateVehicle(dt);

    // lean into the turn for the visual (and the rider): atan(v·ω/g),
    // smoothed, capped; upright at walking pace
    const leanT = clamp(-Math.atan2(v * this.yawRate, 9.81), -S.leanMax, S.leanMax)
      * clamp(Math.abs(v) / 4, 0, 1);
    this.lean += (leanT - this.lean) * Math.min(1, dt * 6);
    return this;
  }
}
