// Car physics (docs/SA-STYLE-SPEC.md 6.2). Rapier only simulates the chassis
// rigid body and its collisions; everything a car does on its wheels is
// computed here each physics step and pushed into Rapier as forces:
//   ray-cast suspension per wheel (spring, damper, bump stop, anti-roll bar),
//   torque curve + automatic gearbox, wheel spin per wheel,
//   simplified Pacejka tyre forces with a friction circle,
//   brakes with ABS, handbrake (rear lock, rear lateral grip down),
//   air drag, rolling resistance, speed-sensitive steering, air control.
// Load transfer is not scripted: the chassis pitches and rolls on its
// springs and each wheel's normal load comes out of its suspension force.
// No three.js here, so the same file runs in node for the tests.
import { SURFACES } from '../config/handling.js';

const RHO = 1.2, G = 9.81;
// ---- tiny vector helpers (plain {x,y,z}) ----
const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
const add = (a, b) => v3(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a, b) => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const mul = (a, s) => v3(a.x * s, a.y * s, a.z * s);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a, b) => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const len = a => Math.hypot(a.x, a.y, a.z);
const norm = a => { const l = len(a) || 1; return mul(a, 1 / l); };
function rotate(q, v) {   // quaternion * vector
  const ix = q.w * v.x + q.y * v.z - q.z * v.y, iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x, iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  return v3(ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x);
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
// Pacejka magic formula, D = 1: F/(μ·Fz)
export const pacejka = (x, { B, C, E }) => {
  const bx = B * x;
  return Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
};
// slip where the magic formula peaks (found numerically once per curve)
function peakSlip(t) {
  let best = 0, bx = 0;
  for (let x = 0.001; x < 1; x += 0.001) { const f = pacejka(x, t); if (f > best) { best = f; bx = x; } }
  return bx;
}
export function torqueShare(curve, rpm) {
  if (rpm <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    if (rpm <= curve[i][0]) {
      const [r0, t0] = curve[i - 1], [r1, t1] = curve[i];
      return t0 + (t1 - t0) * (rpm - r0) / (r1 - r0);
    }
  }
  return 0;
}

// Car geometry, in "car space": +z forward, +x to the car's left, y = 0 at
// the bottom of the drawn wheels. wheels: [{x,y,z}] wheel centres in the
// order front-left, front-right, rear-left, rear-right.
// chassis: collision box {hx, hz, y0, y1}.
export function createCar(RAPIER, world, geom, handling, { x = 0, y = 0, z = 0, yaw = 0 } = {}) {
  const c = geom.chassis, yc = (c.y0 + c.y1) / 2, hy = (c.y1 - c.y0) / 2;
  const h = handling, com = h.centreOfMass;
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(x, y + yc + 0.05, z)
    .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) })
    .setLinearDamping(0.0).setAngularDamping(0.25).setCanSleep(false).setCcdEnabled(true));
  // inertia of a solid box, with the yaw axis set by turnMass
  const w = 2 * c.hx, l = 2 * c.hz, hh = 2 * hy, m = h.mass;
  const inertia = { x: m * (hh * hh + l * l) / 12, y: h.turnMass, z: m * (w * w + hh * hh) / 12 };
  const collider = world.createCollider(RAPIER.ColliderDesc.cuboid(c.hx, hy, c.hz)
    .setMassProperties(m, { x: com.x, y: com.y, z: com.z }, inertia, { x: 0, y: 0, z: 0, w: 1 })
    .setFriction(0.55).setRestitution(0.1), body);
  if(geom.cabin){ const k = geom.cabin; // massless: the handling table sets the mass
    world.createCollider(RAPIER.ColliderDesc.cuboid(k.hx, (k.y1 - k.y0) / 2, k.hz).setDensity(0)
      .setTranslation(0, (k.y0 + k.y1) / 2 - yc, k.z || 0).setFriction(0.55).setRestitution(0.1), body); }
  const phys = new CarPhysics(RAPIER, world, body, collider, geom, handling);
  return { body, collider, phys };
}

export class CarPhysics {
  constructor(RAPIER, world, body, collider, geom, handling) {
    this.RAPIER = RAPIER; this.world = world; this.body = body; this.collider = collider;
    this.setup(geom, handling);
    this.gear = 1; this.shiftTimer = 0; this.rpm = handling.idleRpm; this.engineRpm = handling.idleRpm;
    this.steerAngle = 0; this.reverseHold = 0; this.forwardHold = 0;
    this.speed = 0; this.forwardSpeed = 0; this.surface = 'asphalt';
    this.surfaceAt = null; this.inputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    this.enginePower = 1;
  }
  // Swap the driven vehicle class (sedan <-> bus): geometry, handling,
  // collider size and mass all change together so a taken bus really is
  // 11 m long in physics, not a sedan wearing a bus skin.
  setGeometry(geom, handling) {
    const c = geom.chassis, hy = (c.y1 - c.y0) / 2, h = handling;
    if (this.collider.setHalfExtents) this.collider.setHalfExtents({ x: c.hx, y: hy, z: c.hz });
    const w = 2 * c.hx, l = 2 * c.hz, hh = 2 * hy, m = h.mass;
    const inertia = { x: m * (hh * hh + l * l) / 12, y: h.turnMass, z: m * (w * w + hh * hh) / 12 };
    if (this.collider.setMassProperties)
      this.collider.setMassProperties(m, { x: h.centreOfMass.x, y: h.centreOfMass.y, z: h.centreOfMass.z }, inertia, { x: 0, y: 0, z: 0, w: 1 });
    if (this.body.recomputeMassPropertiesFromColliders) this.body.recomputeMassPropertiesFromColliders();
    // the massless cabin box only fits the sedan; a bus chassis covers it
    if (this.body.numColliders && this.body.numColliders() > 1) {
      const cabin = this.body.collider(1);
      if (cabin && cabin.handle !== this.collider.handle && cabin.setEnabled) cabin.setEnabled(!geom.noCabin);
    }
    this.setup(geom, handling);
    this.gear = 1; this.rpm = handling.idleRpm; this.engineRpm = handling.idleRpm; this.steerAngle = 0;
  }
  setup(geom, handling) {
    this.h = handling; this.geom = geom;
    const c = geom.chassis, yc = (c.y0 + c.y1) / 2, h = handling;
    this.yc = yc;
    this.radius = geom.wheelRadius;
    this.travel = h.suspensionUpper - h.suspensionLower;
    this.restX = -h.suspensionLower;          // compression at the drawn wheel position
    this.com = v3(h.centreOfMass.x, h.centreOfMass.y, h.centreOfMass.z);
    const zf = (geom.wheels[0].z + geom.wheels[1].z) / 2, zr = (geom.wheels[2].z + geom.wheels[3].z) / 2;
    this.wheelbase = zf - zr;
    const frontShare = clamp((this.com.z - zr) / this.wheelbase, 0.2, 0.8);
    this.wheels = geom.wheels.map((p, i) => {
      const front = i < 2;
      const kBias = front ? 2 * h.suspensionBias : 2 * (1 - h.suspensionBias);
      const k = h.suspensionForce * kBias;
      const staticLoad = h.mass * G * (front ? frontShare : 1 - frontShare) / 2;
      return {
        front, left: i % 2 === 0,
        hard: v3(p.x, p.y - yc + h.suspensionUpper, p.z),   // top of travel, body space
        k, c: h.suspensionDamping * kBias,
        preload: staticLoad - k * this.restX,
        omega: 0, spin: 0, x: 0, contact: false, Fz: 0, kappa: 0, alpha: 0, Fx: 0, Fy: 0,
        normal: v3(0, 1, 0), point: v3(), drive: front ? h.driveType !== 'R' : h.driveType !== 'F',
      };
    });
    this.nDriven = this.wheels.filter(w => w.drive).length;
    this.kappaPeak = peakSlip(h.tyreLong);
    this.alphaPeak = peakSlip(h.tyreLat);
    // final drive so the top gear reaches maxVelocity at 97 % of redline
    const vmax = h.maxVelocity / 3.6, top = h.gearRatios[h.numberOfGears - 1];
    this.finalDrive = (h.redlineRpm * 0.97 * 2 * Math.PI / 60) * this.radius / (top * vmax);
    // peak torque from engineAcceleration: first-gear pull at the peak
    this.peakTorque = h.engineAcceleration * h.mass * this.radius /
      (h.gearRatios[0] * this.finalDrive * h.drivetrainEfficiency);
    if (this.surfaceAt === undefined) {   // first setup only; setGeometry keeps these
      this.gear = 1; this.shiftTimer = 0; this.rpm = h.idleRpm; this.engineRpm = h.idleRpm;
      this.steerAngle = 0; this.reverseHold = 0; this.forwardHold = 0;
      this.speed = 0; this.forwardSpeed = 0; this.surface = 'asphalt';
      this.surfaceAt = null; this.inputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
      this.enginePower = 1;
    }
  }
  get grounded() { return this.wheels.some(w => w.contact); }
  // Puts the body back on its wheels (R key): upright, same heading, 1.2 m up.
  flipUpright() {
    const t = this.body.translation(), q = this.body.rotation();
    const f = rotate(q, v3(0, 0, 1)), yaw = Math.atan2(f.x, f.z);
    this.body.setTranslation({ x: t.x, y: t.y + 1.2, z: t.z }, true);
    this.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true); this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const w of this.wheels) w.omega = 0;
  }
  // input: throttle 0..1 (W), brake 0..1 (S), steer -1..1 (+ = left), handbrake bool
  step(dt, input) {
    const h = this.h, body = this.body, r = this.radius;
    this.inputs = input;
    body.resetForces(true); body.resetTorques(true);
    const pos = body.translation(), q = body.rotation(), lv = body.linvel(), av = body.angvel();
    const up = rotate(q, v3(0, 1, 0)), fwd = rotate(q, v3(0, 0, 1)), left = rotate(q, v3(1, 0, 0));
    const comW = add(pos, rotate(q, this.com));
    const vel = v3(lv.x, lv.y, lv.z), ang = v3(av.x, av.y, av.z);
    const vF = dot(vel, fwd);
    this.forwardSpeed = vF; this.speed = len(vel);
    const surf = SURFACES[this.surfaceAt ? this.surfaceAt(pos.x, pos.z) : 'asphalt'] || SURFACES.asphalt;
    this.surface = this.surfaceAt ? this.surfaceAt(pos.x, pos.z) : 'asphalt';

    // ---- driver input -> throttle / brake / gear direction ----
    let throttle = 0, brake = 0;
    const wantF = input.throttle, wantB = input.brake;
    if (this.gear > 0) {
      throttle = wantF; brake = wantB;
      // hold S at (nearly) standstill to engage reverse, as in SA
      if (wantB > 0 && wantF === 0 && vF < 0.6) { this.reverseHold += dt; if (this.reverseHold > 0.25) { this.gear = -1; this.reverseHold = 0; } }
      else this.reverseHold = 0;
    } else {
      throttle = wantB; brake = wantF;
      if (wantF > 0 && wantB === 0 && vF > -0.6) { this.forwardHold += dt; if (this.forwardHold > 0.1) { this.gear = 1; this.forwardHold = 0; } }
      else this.forwardHold = 0;
    }
    if (Math.abs(vF) * 3.6 > (this.gear > 0 ? h.maxVelocity : h.maxReverseVelocity ?? 30)) throttle = 0;
    throttle *= this.enginePower;

    // ---- steering: lock shrinks with speed, input smoothed ----
    // r15: asymmetric smoothing -- turn in briskly, self-centre faster
    // still when the key is released (or crossed to the other side), so
    // the car goes where you point it and then straightens itself (SA)
    const lock = h.steeringLock * Math.PI / 180;
    const target = clamp(input.steer, -1, 1) * lock * (1 - Math.abs(vF) / (Math.abs(vF) + h.steerSpeedScale));
    const returning = Math.abs(target) < Math.abs(this.steerAngle)
      || (target !== 0 && Math.sign(target) !== Math.sign(this.steerAngle));
    const tau = returning ? (h.steerReturn ?? h.steerSmoothing) : h.steerSmoothing;
    this.steerAngle += (target - this.steerAngle) * Math.min(1, dt / tau);

    // ---- engine rpm and automatic gearbox ----
    const ratio = this.gear > 0 ? h.gearRatios[this.gear - 1] : h.reverseRatio;
    const total = ratio * this.finalDrive;
    let wd = 0; for (const w of this.wheels) if (w.drive) wd += w.omega; wd /= this.nDriven;
    const wheelRpm = Math.abs(wd) * total * 60 / (2 * Math.PI);
    // below idle the clutch slips: engine sits at idle (more with throttle)
    const launch = h.idleRpm + throttle * 1700;
    this.rpm = Math.max(wheelRpm, Math.min(launch, h.redlineRpm * 0.6));
    this.engineRpm += (this.rpm - this.engineRpm) * Math.min(1, dt / Math.max(0.01, h.engineInertia));
    // shift on road speed (gearbox output), so wheelspin does not trigger upshifts
    const roadRpm = Math.abs(vF) / r * total * 60 / (2 * Math.PI);
    if (this.shiftTimer > 0) this.shiftTimer -= dt;
    else if (this.gear > 0) {
      if (Math.min(wheelRpm, roadRpm * 1.1) > h.redlineRpm * h.shiftUpAt && this.gear < h.numberOfGears && throttle > 0) { this.gear++; this.shiftTimer = h.shiftTime; }
      else if (roadRpm < h.redlineRpm * h.shiftDownAt && this.gear > 1) {
        const lower = h.gearRatios[this.gear - 2] * this.finalDrive;
        // only if the lower gear would not be thrown straight back up
        if (Math.abs(vF) / r * lower * 60 / (2 * Math.PI) < h.redlineRpm * h.shiftUpAt * 0.92) { this.gear--; this.shiftTimer = h.shiftTime; }
      }
    }
    let engineT = 0;
    if (this.shiftTimer <= 0 && throttle > 0 && this.rpm < h.redlineRpm)
      engineT = this.peakTorque * torqueShare(h.torqueCurve, this.rpm) * throttle;
    const driveT = engineT * total * h.drivetrainEfficiency * (this.gear > 0 ? 1 : -1) / this.nDriven;

    // ---- suspension rays ----
    const maxToi = this.travel + r;
    for (const w of this.wheels) {
      const origin = add(pos, rotate(q, w.hard));
      const ray = new this.RAPIER.Ray(origin, mul(up, -1));
      const hit = this.world.castRayAndGetNormal(ray, maxToi, true, undefined, undefined, this.collider, body);
      w.origin = origin;
      if (!hit) { w.contact = false; w.x = 0; w.Fz = 0; w.spring = 0; continue; }
      w.contact = true;
      w.x = maxToi - hit.timeOfImpact;
      w.point = add(origin, mul(up, -hit.timeOfImpact));
      w.normal = v3(hit.normal.x, hit.normal.y, hit.normal.z);
      w.vPoint = add(vel, cross(ang, sub(w.point, comW)));
      const vComp = -dot(w.vPoint, up);
      let F = w.preload + w.k * w.x + w.c * vComp;
      if (w.x > this.travel) F += w.k * 8 * (w.x - this.travel) + w.c * 2 * Math.max(0, vComp);  // bump stop
      w.spring = F;
    }
    // anti-roll bars: a compression difference across an axle pushes back
    for (const [a, b] of [[0, 1], [2, 3]]) {
      const A = this.wheels[a], B = this.wheels[b];
      if (!A.contact && !B.contact) continue;
      const d = (A.x - B.x) * h.antiRollBar;
      if (A.contact) A.spring += d;
      if (B.contact) B.spring -= d;
    }

    // ---- tyres ----
    const brakeTotal = h.mass * h.brakeDeceleration * r;
    for (const w of this.wheels) {
      const I = h.wheelInertia;
      let Tb = brake * brakeTotal * (w.front ? h.brakeBias : 1 - h.brakeBias) / 2;
      const hand = input.handbrake && !w.front;
      if (hand) Tb = Math.max(Tb, brakeTotal);
      const Td = w.drive ? driveT : 0;
      if (!w.contact) {   // free wheel in the air: engine and brakes only
        w.omega += Td * dt / I;
        w.omega -= Math.sign(w.omega) * Math.min(Math.abs(w.omega), Tb * dt / I);
        w.Fz = 0; w.Fx = 0; w.Fy = 0; w.kappa = 0; w.alpha = 0;
        w.spin += w.omega * dt; continue;
      }
      const Fz = Math.max(0, w.spring);
      w.Fz = Fz;
      // wheel heading on the ground plane
      const sa = w.front ? this.steerAngle : 0;
      const hd = add(mul(fwd, Math.cos(sa)), mul(left, Math.sin(sa)));
      const n = w.normal;
      const fG = norm(sub(hd, mul(n, dot(hd, n))));
      const sG = norm(cross(n, fG));   // wheel's left on the ground
      const vx = dot(w.vPoint, fG), vy = dot(w.vPoint, sG);
      const mu = surf.mu * h.tractionMultiplier * (w.front ? 2 * h.tractionBias : 2 * (1 - h.tractionBias));
      const D = mu * Fz;
      const den = Math.max(Math.abs(vx), 2.5);
      const mEff = Fz / G;                                   // mass this wheel carries
      // wheel spin, implicit in the tyre's stiffness so it stays stable
      const kappaOf = om => (om * r - vx) / den;
      const fx = om => D * pacejka(kappaOf(om), h.tyreLong);
      const dFdw = D * (pacejka(kappaOf(w.omega) + 1e-3, h.tyreLong) - pacejka(kappaOf(w.omega), h.tyreLong)) / 1e-3 * r / den;
      const Ieff = I + dt * Math.abs(dFdw) * r;
      const om0 = vx / r;                                    // free-rolling spin
      let om = w.omega + dt * (Td - fx(w.omega) * r) / Ieff;
      // the tyre pulls the spin toward free rolling but never past it in one step
      if ((w.omega - om0) * (om - om0) < 0 && (om - om0) * Td <= 0) om = om0;
      // brakes: pull the spin toward zero, stop at zero (locked wheel)
      const dB = Tb * dt / Ieff;
      if (Math.abs(om) <= dB) om = 0; else om -= Math.sign(om) * dB;
      // ABS: keep the braked wheel's slip at the tyre's peak instead of locking
      if (h.abs && !hand && Tb > 0 && Math.abs(vx) > 1.5) {
        const lim = vx * (1 - this.kappaPeak) / r;
        if (vx > 0 && om < lim) om = lim;
        if (vx < 0 && om > lim) om = lim;
      }
      // TCS: a driven wheel spinning past the tyre's peak slip loses grip
      // (tractionLoss); hold it at the peak instead, like ABS does for brakes
      if (h.tcs && Td !== 0 && Tb === 0) {
        const s = Math.sign(Td), k = kappaOf(om) * s;
        if (k > this.kappaPeak) om = (vx + s * this.kappaPeak * den) / r;
      }
      w.omega = om;
      w.spin += om * dt;
      let kappa = kappaOf(om);
      const alpha = Math.atan2(vy, den);
      w.kappa = kappa; w.alpha = alpha;
      let Fx = D * pacejka(kappa, h.tyreLong);
      let Fy = -D * pacejka(alpha, h.tyreLat) * (hand ? h.handbrakeRearGrip : 1);
      // friction circle; past the peak the grip fades by tractionLoss, so a
      // slide builds up instead of snapping
      const over = Math.max(Math.abs(kappa) / this.kappaPeak, Math.abs(alpha) / this.alphaPeak);
      const lim = D * (1 - (1 - h.tractionLoss) * clamp((over - 1) / 2, 0, 1)) * (hand ? Math.max(h.handbrakeRearGrip, 0.6) : 1);
      const tot = Math.hypot(Fx, Fy);
      if (tot > lim && tot > 0) { Fx *= lim / tot; Fy *= lim / tot; }
      // rolling resistance
      Fx -= Math.sign(vx) * Math.min(surf.crr * Fz, Math.abs(vx) * mEff / dt);
      // at very low speed never push past zero slip in one step (no jitter at rest)
      const slipV = om * r - vx;
      if (Math.abs(vx) < 2.5 && Math.abs(Fx) > Math.abs(slipV) * mEff / dt && Td === 0) Fx = Math.sign(Fx) * Math.abs(slipV) * mEff / dt;
      Fy = Math.sign(Fy) * Math.min(Math.abs(Fy), Math.abs(vy) * mEff / dt);
      w.Fx = Fx; w.Fy = Fy;
      // apply: spring along the car's up at the contact, tyre forces on the
      // ground plane; lateral force raised toward the centre of mass
      body.addForceAtPoint(mul(up, w.spring > 0 ? w.spring : 0), w.point, true);
      const lift = dot(sub(comW, w.point), up);
      body.addForceAtPoint(mul(fG, Fx), add(w.point, mul(up, lift * h.antiDive * (brake > 0 ? 1 : 0))), true);
      body.addForceAtPoint(mul(sG, Fy), add(w.point, mul(up, lift * h.rollInfluence)), true);
    }
    // ---- yaw stability (r15): damp yaw rate at speed so a lane change
    // settles instead of fishtailing; the handbrake is exempt (that is
    // how you drift), and parking-speed agility is untouched
    if (this.grounded && !input.handbrake && h.yawDamp) {
      const k = h.yawDamp * clamp(Math.abs(vF) / 9, 0, 1);
      if (k > 0) body.addTorque(mul(up, -dot(ang, up) * h.turnMass * k), true);
    }
    // ---- air drag at the centre of mass ----
    const sp = len(vel);
    if (sp > 0.01) body.addForce(mul(vel, -0.5 * RHO * h.dragCoeff * sp), true);
    // ---- slight air control when no wheel touches ----
    if (!this.grounded) {
      const a = h.airControl, ix = h.mass * 1.2, iy = h.turnMass;
      const t = add(add(mul(left, -(input.throttle - input.brake) * a * ix), mul(fwd, -input.steer * a * ix * 0.6)), mul(up, input.steer * a * iy * 0.3));
      body.addTorque(t, true);
    }
  }
  // numbers for the F3 panel
  debugLines() {
    const names = ['左前', '右前', '左後', '右後'];
    return [
      `轉速=${Math.round(this.engineRpm)} rpm 檔位=${this.gear < 0 ? 'R' : this.gear}${this.shiftTimer > 0 ? '（換檔中）' : ''} 轉向=${(this.steerAngle * 180 / Math.PI).toFixed(1)}° 地表=${this.surface}`,
      ...this.wheels.map((w, i) => `${names[i]} κ=${w.kappa.toFixed(3)} α=${(w.alpha * 180 / Math.PI).toFixed(1)}° 負載=${Math.round(w.Fz)} N 壓縮=${w.x.toFixed(3)} m${w.contact ? '' : ' 離地'}`),
    ];
  }
}
