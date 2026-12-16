import * as THREE from 'three';
import { HELI, JET, LINER } from './config/aviation.js';
// Flight physics for the player's helicopter and fighter jet (no drawing).
//
// Body frame: x = left, y = up, z = forward (like the cars). Angular velocity
// w is kept in the body frame: w.x > 0 pitches the nose down, w.y > 0 yaws to
// the left, w.z > 0 rolls to the right (right wing down).
//
// The world is asked through env (main.js and tools/test-flight.mjs build it
// on Rapier):
//   env.ray(x, y, z, len)  -> distance straight down to the first collider, or null
//   env.hit(spheres)       -> true if any [x, y, z, r] sphere touches a collider
//
// Helicopter (spec 6.6): lift = collective x rotor speed^2 x max thrust, plus
// ground effect near the ground; W/S tilt the nose down/up (fly forward/back),
// A/D turn, Space/Shift climb/descend (collective).
// Jet and airliner (kind 'liner', its own numbers in LINER) (spec 6.6): thrust, lift L = 1/2 rho v^2 S CL(alpha) with the lift
// falling off past the stall angle, induced and gear drag; W/S nose down/up
// (the stick asks for an angle of attack, like a fly-by-wire jet, and can
// still pull it past the stall), A/D roll, Space/Shift throttle, G gear.
// Touching the ground with anything but the skids or the gear, hitting a
// wall, or landing too hard wrecks it (spec: 撞到地形或建築必定墜毀).
// r15 novice-friendly (Peter: 「飛機也是很難開」): auto-trim holds level
// flight hands-off, releasing A/D rolls back to level, turns are
// coordinated (yaw into the bank), the stall is soft, rotate speeds are
// far lower (config/aviation.js), touchdown tolerance is higher, and a
// gentle gear-up arrival scrapes along the belly instead of exploding.
const RHO = 1.225, G = 9.81, D2R = Math.PI / 180;
const _v = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _q = new THREE.Quaternion();
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class Aircraft {
  constructor(kind, x, y, z, yaw){
    this.kind = kind; this.cfg = kind === 'heli' ? HELI : kind === 'liner' ? LINER : JET;
    this.p = new THREE.Vector3(x, y, z);
    this.q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.v = new THREE.Vector3(); this.w = new THREE.Vector3();
    const m = this.cfg.mass, r = kind === 'heli' ? [1.6, 2.2, 1.2] : kind === 'liner' ? [10, 12, 4] : [4.6, 5.2, 2.2];
    this.I = new THREE.Vector3(m * r[0] * r[0], m * r[1] * r[1], m * r[2] * r[2]);
    this.engine = false; this.rpm = 0; this.throttle = 0; this.gear = 1; this.gearDown = true;
    this.crashed = false; this.crashReason = ''; this.contacts = 0; this.t = 0;
    this.alpha = 0; this.stalled = false; this.agl = 0; this.collective = 0;
    this.bank = 0; this.scraping = false;
  }
  // body axes in world space
  axes(){
    const X = new THREE.Vector3(1, 0, 0).applyQuaternion(this.q), Y = new THREE.Vector3(0, 1, 0).applyQuaternion(this.q), Z = new THREE.Vector3(0, 0, 1).applyQuaternion(this.q);
    return { X, Y, Z };
  }
  toWorld(b, out = new THREE.Vector3()){ return out.set(b[0], b[1], b[2]).applyQuaternion(this.q).add(this.p); }
  get speed(){ return this.v.length(); }
  get heading(){ const Z = _a.set(0, 0, 1).applyQuaternion(this.q); return Math.atan2(Z.x, Z.z); }
  // the hull and (helicopter) rotor disc as spheres, world space
  spheres(){
    const out = [];
    for(const h of this.cfg.hull){ const P = this.toWorld(h); out.push([P.x, P.y, P.z, h[3]]); }
    if(this.kind === 'heli' && this.rpm > 0.25){
      for(let i = 0; i < 10; i++){ const a = i / 10 * Math.PI * 2; const P = this.toWorld([Math.cos(a) * HELI.rotorR * 0.95, 1.6, Math.sin(a) * HELI.rotorR * 0.95 - 0.2]); out.push([P.x, P.y, P.z, 0.25]); }
    }
    return out;
  }
  wreck(reason){ if(this.crashed) return; this.crashed = true; this.crashReason = reason; this.engine = false; }

  // ground contacts (skids / wheels): spring + damper + friction; adds to F and T (world)
  contactForces(env, F, T, dt, opt){
    const pts = this.kind === 'heli' ? HELI.skids : (this.gear > 0.95 ? this.cfg.gear : []);
    const n = this.kind === 'heli' ? 4 : 3, m = this.cfg.mass;
    const k = m * G / (n * 0.07), c = 2 * 0.8 * Math.sqrt(k * m / n);
    const { X, Z } = this.axes(), wW = _c.copy(this.w).applyQuaternion(this.q);
    let contacts = 0, hardest = 0;
    pts.forEach((b, i) => {
      const P = this.toWorld(b), d = env.ray(P.x, P.y + 1.2, P.z, 2.5);
      if(d === null) return;
      const x = 1.2 - d; if(x <= 0) return;
      contacts++;
      const r = _a.copy(P).sub(this.p), vp = _b.copy(wW).cross(r).add(this.v);
      hardest = Math.min(hardest, vp.y);
      const N = Math.max(0, k * Math.min(x, 0.4) - c * vp.y + (x > 0.4 ? k * (x - 0.4) * 4 : 0));
      const f = new THREE.Vector3(0, N, 0);
      // friction in the ground plane
      const vt = new THREE.Vector3(vp.x, 0, vp.z);
      if(this.kind === 'heli'){
        // r17: hover-taxiing on the skids (W/S or A/D held) loosens the
        // skid friction so it can creep forwards/backwards and pivot
        const grip = opt.taxi ? 0.05 : 0.5;
        const want = vt.clone().multiplyScalar(-m / n / Math.max(dt, 1e-3) * grip), cap = (opt.taxi ? 0.08 : 0.7) * N;
        if(want.length() > cap) want.setLength(cap);
        f.add(want);
      } else {
        // wheels: roll along the (steered) wheel, grip sideways, brakes
        const steer = i === 0 ? opt.steer : 0;
        const roll = new THREE.Vector3(Z.x, 0, Z.z).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), steer);
        const side = new THREE.Vector3(roll.z, 0, -roll.x);
        const vr = vt.dot(roll), vs = vt.dot(side);
        let fs = -vs * m / n / Math.max(dt, 1e-3) * 0.5; fs = clamp(fs, -0.9 * N, 0.9 * N);
        const mu = 0.015 + (i > 0 ? opt.brake * 2.1 : 0);   // r17: strong wheel brakes (Shift)
        let fr = -Math.sign(vr) * mu * N; if(Math.abs(vr) < 0.3) fr = -vr * m / n / Math.max(dt, 1e-3) * (opt.brake > 0 ? 0.5 : 0.02);
        f.addScaledVector(side, fs).addScaledVector(roll, fr);
      }
      F.add(f); T.add(r.clone().cross(f));
    });
    this.contacts = contacts;
    return hardest;
  }

  // one step; input: heli { fwd, turn, up }, jet { pitch, roll, thr, gear (pressed), brake }
  step(dt, input, env){
    this.t += dt;
    const m = this.cfg.mass, F = new THREE.Vector3(0, -m * G, 0), T = new THREE.Vector3();
    const { X, Y, Z } = this.axes();
    const vb = new THREE.Vector3(this.v.dot(X), this.v.dot(Y), this.v.dot(Z));
    const wt = new THREE.Vector3(), auth = new THREE.Vector3(1, 1, 1);
    if(this.crashed){
      // the wreck falls, then rests on whatever is below it (ground or a roof)
      // and slides to a stop; no gear or skids needed
      this.rpm = Math.max(0, this.rpm - dt * 0.4); this.throttle = 0;
      this.v.y -= G * dt; this.p.addScaledVector(this.v, dt);
      const rest = this.kind === 'heli' ? 1.0 : 1.2, d = env.ray(this.p.x, this.p.y + 3, this.p.z, 60);
      if(d !== null && d - 3 < rest){
        this.p.y += rest - (d - 3); if(this.v.y < 0) this.v.y = 0;
        this.v.multiplyScalar(Math.exp(-dt * 2.5)); this.w.multiplyScalar(Math.exp(-dt * 3)); this.contacts = 1;
        // settle level-ish
        const { Y: Yw } = this.axes(); const tilt = new THREE.Vector3().crossVectors(Yw, new THREE.Vector3(0, 1, 0));
        this.w.addScaledVector(tilt.applyQuaternion(_q.copy(this.q).invert()), dt * 4);
      } else this.contacts = 0;
      const ang = this.w.length();
      if(ang > 1e-9){ _q.setFromAxisAngle(_a.copy(this.w).divideScalar(ang), ang * dt); this.q.multiply(_q).normalize(); }
      return this;
    }
    const down = env.ray(this.p.x, this.p.y, this.p.z, 400); this.agl = down === null ? 400 : down;
    if(this.kind === 'heli'){
      this.rpm = clamp(this.rpm + (this.engine ? 1 : -0.5) * dt / HELI.spinUp, 0, 1);
      // the collective governor: no key holds the climb rate at zero (hover),
      // Space / Shift ask for a climb / descent rate. On the skids with no key
      // it stays below hover so a landed helicopter stays down.
      if(this.contacts === 0) this.air = Math.min(1, (this.air || 0) + dt * 2);
      else if(this.contacts >= 3 && (input.up || 0) <= 0) this.air = 0;
      const ge = 1 + HELI.groundEffect * clamp(1 - (this.agl - 1.2) / HELI.groundEffectH, 0, 1);
      const lift1 = HELI.thrustMax * Math.max(0.05, this.rpm * this.rpm) * ge * Math.max(0.5, Y.y);
      const up = input.up || 0, vzT = up > 0 ? up * HELI.climb : up * HELI.sink;
      const hover = 1 / lift1;
      this.collective = !this.engine ? 0 : (this.air > 0.5 || up > 0)
        ? clamp(hover + (vzT - this.v.y) * HELI.collectiveK, 0, 1) : clamp(hover * 0.6, 0, 1);
      const thrust = this.collective * this.rpm * this.rpm * HELI.thrustMax * m * G * ge;
      F.addScaledVector(Y, thrust);
      // drag per body axis
      const cd = HELI.cdA;
      F.addScaledVector(X, -0.5 * RHO * cd[0] * Math.abs(vb.x) * vb.x);
      F.addScaledVector(Y, -0.5 * RHO * cd[1] * Math.abs(vb.y) * vb.y);
      F.addScaledVector(Z, -0.5 * RHO * cd[2] * Math.abs(vb.z) * vb.z);
      // attitude: W/S ask for a nose-down / nose-up angle, A/D turn (with a little bank when moving)
      const pitchNd = Math.asin(clamp(-Z.y, -1, 1)), rollR = Math.asin(clamp(X.y, -1, 1));
      const hs = Math.hypot(this.v.x, this.v.z);
      // S tilts the nose up to brake; once stopped it backs up, but the tilt
      // fades out by HELI.backMax so it can't fly backwards at cruise speed
      const fwd = input.fwd || 0;
      const pT = fwd * HELI.pitchMax * D2R * (fwd < 0 ? clamp((vb.z + HELI.backMax) / (HELI.backMax + 2), 0, 1) : 1);
      // bank into a turn when moving, and lean against sideways drift so the
      // helicopter flies where its nose points
      const rT = clamp((input.turn || 0) * HELI.rollMax * D2R * clamp(hs / 20, 0, 1) + vb.x * 0.035, -HELI.rollMax * D2R, HELI.rollMax * D2R);
      wt.set(clamp((pT - pitchNd) * HELI.attitudeK, -1.4, 1.4), -(input.turn || 0) * HELI.yawRate, clamp((rT - rollR) * HELI.attitudeK, -1.4, 1.4));
      const a = clamp((this.rpm - 0.3) / 0.5, 0, 1) * clamp(this.collective * this.rpm * HELI.thrustMax * 1.4, 0.2, 1);
      auth.set(a, a, a);
      // r17 ground handling: on the skids with the rotor up, A/D pivots the
      // nose (full yaw authority, no bank) and W/S creeps it forwards /
      // backwards, so a helicopter summoned on a street is never stuck
      if(this.contacts >= 2 && this.rpm > 0.5){
        wt.y = -(input.turn || 0) * 0.55; wt.z = clamp(-rollR * 2, -0.5, 0.5); auth.y = 1;
        wt.x = clamp(-pitchNd * 2, -0.4, 0.4);   // stay level on the skids, no nose-up drag
        const Zh = new THREE.Vector3(Z.x, 0, Z.z).normalize();
        F.addScaledVector(Zh, m * clamp(((input.fwd || 0) * 3.2 - vb.z) * 0.9, -1.6, 1.6) * (input.fwd ? 1 : 0));
      }
    } else {
      const C = this.cfg;
      this.throttle = this.engine ? clamp(this.throttle + (input.thr || 0) * ((input.thr || 0) < 0 ? 1.7 : 0.85) * dt, 0, 1) : 0;   // r17: Shift chops the throttle fast so the brakes bite
      if(input.gear && this.contacts === 0) this.gearDown = !this.gearDown;
      this.gear = clamp(this.gear + (this.gearDown ? 1 : -1) * dt / C.gearDown, 0, 1);
      F.addScaledVector(Z, this.throttle * C.thrust);
      // r17 reverse taxi for every fixed-wing kind (Peter, stuck on
      // Zhongxiao East Rd in a summoned fighter: 「我要怎麽退後然後左右轉頭」):
      // Shift brakes; once stopped with the throttle at idle, KEEP holding
      // Shift and it backs up slowly (push-back / reverse thrust). Holding
      // Shift through a landing roll brakes first, then reverses after a
      // 0.6 s standstill, so there is no surprise lurch backwards.
      const back = (input.thr || 0) < 0, V0 = this.v.length();
      this.stillT = V0 < 0.5 && this.contacts > 0 ? (this.stillT || 0) + dt : 0;
      if(!back) this.pushing = false;
      else if(!this.pushing && this.stillT > 0.35 && this.throttle < 0.01 && this.gear > 0.95) this.pushing = true;
      if(this.pushing && (!this.contacts || this.throttle > 0.01 || this.gear < 0.95)) this.pushing = false;
      if(this.pushing) F.addScaledVector(Z, m * clamp((-(C.pushBack || 4) - vb.z) * 1.4, -2.4, 2.4));
      const V = this.v.length(), qd = 0.5 * RHO * V * V;
      let alpha = 0, beta = 0;
      if(V > 1){
        alpha = Math.atan2(-vb.y, vb.z); beta = Math.asin(clamp(vb.x / V, -1, 1));
        const st = C.stall * D2R, aa = Math.abs(alpha);
        // r15 soft stall: lift fades gently past the stall angle instead
        // of dropping off a cliff, so the nose drops and it recovers
        const cl = (C.cl0 || 0) * Math.max(0, 1 - aa / (2 * st)) + (aa < st ? C.clAlpha * alpha : Math.sign(alpha) * C.clAlpha * st * Math.max(0.55, 1 - (aa - st) / st * 0.75));
        this.stalled = aa > st && V > 15;
        const vh = _v.copy(this.v).divideScalar(V);
        const liftDir = vh.clone().cross(X).normalize();
        F.addScaledVector(liftDir, qd * C.wing * cl);
        const cd = C.cd0 + C.k * cl * cl + C.gearCd * this.gear + (input.brake && this.contacts === 0 ? C.brakeCd : 0) + (aa > Math.PI / 2 ? 0.8 : 0)
          + C.waveK * Math.max(0, V - C.vCrit) ** 2;   // game top speed (no supersonic flight over a 2 km city)
        F.addScaledVector(vh, -qd * C.wing * cd);
        F.addScaledVector(X, -qd * C.wing * 1.1 * beta);
      }
      this.alpha = alpha;
      const a = clamp(qd / (0.5 * RHO * 85 * 85), 0.04, 1);
      const air = this.contacts === 0;
      // pitch: the stick asks for an angle of attack once flying, a pitch rate on the ground.
      // r15 auto-trim: hands off, the commanded alpha is whatever makes
      // lift = weight at this speed, so the plane holds altitude by itself
      // instead of ballooning or sinking while the player finds the keys.
      let wx;
      const clNeed = qd > 1 ? m * G / (qd * C.wing) : 0;
      const alphaTrim = clamp((clNeed - (C.cl0 || 0)) / C.clAlpha, -2 * D2R, (C.alphaMax - 3) * D2R);
      if(air && V > 35){
        const pIn = input.pitch || 0;
        const aCmd = pIn > 0 ? alphaTrim - pIn * 11 * D2R
          : alphaTrim - pIn * Math.max(4 * D2R, C.alphaMax * D2R - alphaTrim);
        wx = clamp(-(aCmd - alpha) * 2.6, -C.pitchRate, C.pitchRate);
        if(this.stalled) wx += (Math.abs(alpha) - C.stall * D2R) * 1.2 * Math.sign(alpha);
      } else {
        wx = (input.pitch || 0) * (C.groundPitchRate || 0.7);
        // on the wheels the nose stops at groundPitchMax (the airliner's tail stays off the runway)
        if(C.groundPitchMax && wx < 0 && Math.asin(clamp(Z.y, -1, 1)) > C.groundPitchMax * D2R) wx = 0;
      }
      // roll: A/D banks; releasing them rolls back to level (r15), so a
      // turn is "hold D, let go" instead of "hold D, then hold A exactly
      // as long, overshoot, correct..."
      const bank = Math.asin(clamp(X.y, -1, 1));   // >0 = right wing down
      this.bank = bank;
      // holding A/D banks up to maxBank and holds it there (no barrel
      // roll from a held key); releasing rolls back to level
      const rIn = input.roll || 0;
      const wz = rIn !== 0
        ? rIn * C.rollRate * clamp(1 - bank * rIn / (C.maxBank || 1.2), 0, 1)
          - bank * 0.25 * clamp(Math.abs(bank) / (C.maxBank || 1.2), 0, 1)
        : clamp(-bank * 1.5, -0.75, 0.75);
      // coordinated turn: yaw into the bank at g·tan(bank)/V, plus the
      // weathervane term; without this the nose lagged and turns wallowed.
      // r17: Q/E and Left/Right are a rudder (input.yaw, + = nose right)
      // that yaws the nose in the air on top of the coordinated turn.
      const wy = clamp(beta * 3 - 1.35 * G * Math.tan(clamp(bank, -1.1, 1.1)) / Math.max(V, 35)
        - (input.yaw || 0) * 0.4, -C.yawRate - 0.4, C.yawRate + 0.4);
      // r17 ground steering: on the wheels A/D (and the rudder keys) turn
      // the nose left/right instead of rolling -- strongest at a standstill
      // (pivot in place, ~30 deg/s, so a plane summoned across a street can
      // point itself down the road), gentler as taxi/take-off speed builds.
      // The steered nose wheel below adds the rolling part.
      const groundYaw = -(rIn + (input.yaw || 0)) * clamp(0.55 - V * 0.02, 0.05, 0.55);
      wt.set(wx, air ? wy : groundYaw, air ? wz : 0);
      auth.set(a, air ? a : 1, air ? a : 0);
    }
    // nose-wheel steering on the ground (A/D + rudder keys): generous at taxi speed
    const steer = this.kind !== 'heli' ? -((input.roll || 0) + (input.yaw || 0)) * 0.85 * clamp(1 - this.v.length() / 55, 0.15, 1) : 0;
    // Shift (thr < 0) is the brake while rolling forwards; at idle the
    // parking brake holds it still until Space spools the throttle up
    const brake = this.kind !== 'heli' && !this.pushing ? (this.throttle < 0.02 || input.brake || (input.thr || 0) < 0 ? 1 : 0) : 0;
    const taxi = this.kind === 'heli' && this.contacts >= 2 && this.rpm > 0.5 && (input.fwd || input.turn);
    const hardest = this.contactForces(env, F, T, dt, { steer, brake, taxi });
    if(hardest < -this.cfg.crashSpeed) this.wreck('落地太重');
    return this.integrate(dt, F, T, wt, auth, env);
  }
  integrate(dt, F, T, wt, auth, env){
    // rotation: torques from the ground, plus the controls/aerodynamics pulling the
    // body rates toward their targets
    const Tb = T.applyQuaternion(_q.copy(this.q).invert());
    this.w.x += Tb.x / this.I.x * dt; this.w.y += Tb.y / this.I.y * dt; this.w.z += Tb.z / this.I.z * dt;
    const kk = Math.min(1, dt * 5);
    this.w.x += (wt.x - this.w.x) * kk * auth.x; this.w.y += (wt.y - this.w.y) * kk * auth.y; this.w.z += (wt.z - this.w.z) * kk * auth.z;
    if(this.contacts) this.w.multiplyScalar(Math.exp(-dt * 2));
    this.v.addScaledVector(F, dt / this.cfg.mass);
    const before = this.v.length();
    this.p.addScaledVector(this.v, dt);
    const ang = this.w.length();
    if(ang > 1e-9){ _q.setFromAxisAngle(_a.copy(this.w).divideScalar(ang), ang * dt); this.q.multiply(_q).normalize(); }
    // anything but the skids or wheels touching the world
    this.scraping = false;
    if(!this.crashed && env.hit(this.spheres())){
      const { X, Z } = this.axes();
      const bank = Math.abs(Math.asin(clamp(X.y, -1, 1)));
      const pitch = Math.abs(Math.asin(clamp(Z.y, -1, 1)));
      // r15 forgiving arrival: near the ground, roughly level, gentle
      // sink -- a gear-up / belly landing scrapes and slows instead of
      // exploding (SA-like). Fast, steep, banked, or into a building at
      // altitude still wrecks it.
      if(this.kind !== 'heli' && this.agl < 3.4 && bank < 0.5 && pitch < 0.45
          && this.v.y > -this.cfg.crashSpeed * 0.8 && before < 140){
        this.scraping = true;
        this.v.multiplyScalar(Math.exp(-dt * 1.1));
        this.v.y = clamp(this.v.y, -0.5, 0.2);   // stay on the belly, no bounce back into flight
        const rest = this.kind === 'liner' ? 2.0 : 1.15;
        const gd = env.ray(this.p.x, this.p.y + 2, this.p.z, 12);
        const aglNow = gd === null ? 99 : gd - 2;
        if(aglNow < rest){ this.p.y += rest - aglNow; if(this.v.y < 0) this.v.y = 0; }
        this.w.multiplyScalar(Math.exp(-dt * 6));
        if(this.speed < 3) this.contacts = Math.max(this.contacts, 3); // may get out
      } else if(before > (this.agl < 3.4 ? 3.5 : 2.2)) this.wreck('撞到東西');
    }
    return this;
  }
  // on the ground and nearly still: the player may get out
  get parked(){ return this.contacts >= (this.kind === 'heli' ? 3 : 3) && this.v.length() < 2.5; }
  get vs(){ return this.v.y; }
}
