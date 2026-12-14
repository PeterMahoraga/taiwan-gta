import * as THREE from 'three';
import { AIRPORT, AIRLINER } from './config/aviation.js';
import { filleted } from './airport.js';
// AI airliners at Songshan (not flyable): they land on runway 10, roll out,
// taxi to a stand, park, push back, taxi to the RWY 10 end, take off, climb
// out east and turn south, and are removed far away; then they come back as
// a new arrival. One plane at a time uses the runway and the taxiways (a
// simple token), so they never meet on the ground.
//
// The paths are the airport's own (src/airport.js), so the drawn taxiways are
// exactly where the planes go. Speeds follow the curvature (lateral
// acceleration limit) and brake for corners and stops ahead.
const D2R = Math.PI / 180, G = 9.81;
const A_LAT = 1.6;            // m/s^2 lateral acceleration on the ground
const LINEUP = 150;           // s where a departing plane waits on the runway

class Track {
  // pts: [[x, y, z], ...] world; caps: max speed per point (optional)
  constructor(pts, caps = null, aLat = A_LAT){
    this.p = pts; const n = pts.length; this.cum = new Float32Array(n); this.k = new Float32Array(n); this.vmax = new Float32Array(n);
    for(let i = 1; i < n; i++) this.cum[i] = this.cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]);
    this.len = this.cum[n - 1];
    for(let i = 1; i < n - 1; i++){
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const d0 = [b[0] - a[0], b[2] - a[2]], d1 = [c[0] - b[0], c[2] - b[2]], l0 = Math.hypot(...d0) || 1, l1 = Math.hypot(...d1) || 1;
      const cr = (d0[0] * d1[1] - d0[1] * d1[0]) / (l0 * l1), ang = Math.asin(Math.max(-1, Math.min(1, cr)));
      this.k[i] = ang / ((l0 + l1) / 2);   // signed curvature, > 0 = right turn
    }
    for(let i = 0; i < n; i++){ const k = Math.abs(this.k[i]); this.vmax[i] = Math.min(caps ? caps[i] : 999, k > 1e-5 ? Math.sqrt(aLat / k) : 999); }
    this.i = 0;
  }
  // position, tangent and curvature at distance d (moves an internal cursor)
  at(d, out){
    const c = this.cum; let i = Math.min(this.i, c.length - 2);
    while(i > 0 && c[i] > d) i--;
    while(i < c.length - 2 && c[i + 1] < d) i++;
    this.i = i;
    const a = this.p[i], b = this.p[i + 1], L = c[i + 1] - c[i] || 1, f = Math.max(0, Math.min(1, (d - c[i]) / L));
    out.x = a[0] + (b[0] - a[0]) * f; out.y = a[1] + (b[1] - a[1]) * f; out.z = a[2] + (b[2] - a[2]) * f;
    out.dx = (b[0] - a[0]) / L; out.dz = (b[2] - a[2]) / L; out.dy = (b[1] - a[1]) / L;
    out.k = this.k[i] + (this.k[i + 1] - this.k[i]) * f; out.idx = i;
    return out;
  }
  // highest speed allowed now so every corner and the stop ahead can be made at `decel`
  limit(d, v, decel, stop){
    let lim = 999; const c = this.cum, reach = v * v / (2 * decel) + 40;
    for(let j = this.i; j < c.length && c[j] - d < reach; j++) lim = Math.min(lim, Math.sqrt(this.vmax[j] * this.vmax[j] + 2 * decel * Math.max(0, c[j] - d)));
    if(stop) lim = Math.min(lim, Math.sqrt(2 * decel * Math.max(0, this.len - d)));
    return lim;
  }
}

export class Airliners {
  // airport: src/airport.js Airport; opts.model(): THREE.Object3D for one plane
  // (left out in tests); opts.RAPIER/world: kinematic colliders so the player
  // can walk into, and crash into, them
  constructor(airport, opts = {}){
    this.ap = airport; this.opts = opts; this.planes = []; this.token = null; this.next = 'dep'; this.t = 0;
    this.stats = { arrivals: 0, departures: 0, maxLat: 0, downed: 0 };
    this.events = [];       // { type: 'down' (hit in the air) | 'boom' (blew up / hit the ground) | 'cleared', pl, pos }
    const tan = Math.tan(AIRLINER.glide * D2R);
    this.approachH = AIRLINER.approachFrom * tan;
    for(let i = 0; i < AIRLINER.count; i++) this.planes.push(this.makePlane(i));
    // start: one plane on final (6 km out), the others parked with staggered timers
    const st = AIRPORT.stands;
    this.startArrival(this.planes[0], 2, AIRLINER.approachFrom - 6000);
    [[1, 0, 25], [2, 3, 110], [3, 4, 200]].forEach(([pi, si, tm]) => { if(this.planes[pi]) this.park(this.planes[pi], si, tm); });
    void st;
    for(const pl of this.planes) this.place(pl);
  }
  makePlane(i){
    const pl = { i, hp: AIRLINER.hp, fall: new THREE.Vector3(), spin: 0, phase: 'away', timer: 0, stand: -1, d: 0, v: 0, track: null, reverse: false, pitch: 0, roll: 0, gear: 1,
      pos: new THREE.Vector3(), q: new THREE.Quaternion(), yaw: 0, alt: 0, visible: false, _o: {} };
    if(this.opts.model){ pl.obj = this.opts.model(); pl.obj.visible = false; }
    if(this.opts.RAPIER && this.opts.world){
      const R = this.opts.RAPIER, w = this.opts.world;
      pl.body = w.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -500 - i * 50, 0));
      w.createCollider(R.ColliderDesc.cuboid(2.1, 2.1, 21.5).setTranslation(0, 3.05, 0), pl.body);
      w.createCollider(R.ColliderDesc.cuboid(17.5, 0.4, 3.6).setTranslation(0, 1.9, -2.5), pl.body);
      w.createCollider(R.ColliderDesc.cuboid(0.3, 3.8, 3.4).setTranslation(0, 8.4, -17.8), pl.body);
      w.createCollider(R.ColliderDesc.cuboid(6.5, 0.3, 2.2).setTranslation(0, 3.4, -18.5), pl.body);
    }
    return pl;
  }
  freeStand(){
    const used = new Set(this.planes.filter(p => p.stand >= 0).map(p => p.stand));
    const free = AIRPORT.stands.map((_, i) => i).filter(i => !used.has(i));
    return free.length ? free[Math.floor(Math.random() * free.length)] : -1;
  }
  ground(pts2, caps){ return new Track(pts2.map(([s, t]) => { const [x, z] = this.ap.W(s, t); return [x, 0, z]; }), caps); }

  // ---- phases ----------------------------------------------------------------
  park(pl, stand, timer){
    const r = this.ap.routes.arrive[stand], e = r[r.length - 1], b = r[r.length - 2];
    pl.phase = 'parked'; pl.stand = stand; pl.timer = timer; pl.v = 0; pl.gear = 1; pl.visible = true;
    const [x, z] = this.ap.W(e[0], e[1]), [x0, z0] = this.ap.W(b[0], b[1]);
    pl.pos.set(x, 0, z); pl.yaw = Math.atan2(x - x0, z - z0); pl.pitch = 0; pl.roll = 0;
  }
  startArrival(pl, stand, d0 = 0){
    pl.phase = 'approach'; pl.stand = stand; pl.v = AIRLINER.vApproach; pl.d = d0; pl.gear = 1; pl.visible = true;
    this.token = pl;
    const td = AIRLINER.touchdown, [x0, z0] = this.ap.W(td - AIRLINER.approachFrom, 0), [x1, z1] = this.ap.W(td, 0);
    pl.track = new Track([[x0, this.approachH, z0], [x1, 0, z1]]);
  }
  startRollout(pl){
    // runway part: no speed cap but the corner; taxi part: vTaxi
    const r = this.ap.routes.arrive[pl.stand];
    const caps = r.map(([s, t]) => Math.abs(t) < 45 && s < AIRPORT.exitS + 5 ? 999 : AIRLINER.vTaxi);
    pl.track = this.ground(r, caps); pl.d = 0; pl.phase = 'rollout';
  }
  startPush(pl){
    pl.phase = 'push'; this.token = pl; pl.reverse = true;
    pl.track = this.ground(this.ap.routes.push[pl.stand]); pl.d = 0; pl.v = 0;
  }
  startTaxiOut(pl){
    pl.phase = 'taxiOut'; pl.reverse = false; pl.stand = -1;
    pl.track = this.ground(this.ap.routes.taxiOut[pl.standWas]); pl.d = 0; pl.v = 0;
  }
  startTakeoff(pl){
    pl.phase = 'takeoff'; pl.d = 0; pl.v = 0;
    const h = filleted([[LINEUP, 0], [8100, 0], [8100, 20000]], 2500, 12);
    const dL = AIRLINER.vRotate * AIRLINER.vRotate / (2 * AIRLINER.accel); pl.dLift = dL;
    let acc = 0; const pts = [];
    h.forEach((p, i) => {
      if(i) acc += Math.hypot(p[0] - h[i - 1][0], p[1] - h[i - 1][1]);
      const x = acc - dL, alt = x <= 0 ? 0 : x < 300 ? AIRLINER.climb * x * x / 600 : AIRLINER.climb * (x - 150);
      const [wx, wz] = this.ap.W(p[0], p[1]); pts.push([wx, Math.min(alt, 1400), wz]);
    });
    pl.track = new Track(pts, null, G * Math.tan(25 * D2R));   // in the air: banks up to 25 deg
  }

  // ---- damage -------------------------------------------------------------------
  // dmg from the fighter's cannon or a missile. At 0 it blows up: in the air it
  // falls burning, on the ground it burns where it is; the wreck is cleared
  // after AIRLINER.wreckTime and the plane comes back later as a new arrival.
  hit(pl, dmg){
    if(!pl.visible || pl.phase === 'falling' || pl.phase === 'wreck') return false;
    pl.hp -= dmg; if(pl.hp > 0) return false;
    if(this.token === pl) this.token = null;
    pl.stand = -1; this.stats.downed++;
    if(pl.alt > 3){
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(pl.q);
      pl.fall.copy(fwd).multiplyScalar(Math.max(pl.v, 60)); pl.spin = (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 0.4);
      pl.phase = 'falling'; this.events.push({ type: 'down', pl, pos: pl.pos.clone() });
    } else this.wreck(pl);
    return true;
  }
  wreck(pl){
    pl.phase = 'wreck'; pl.timer = AIRLINER.wreckTime; pl.v = 0; pl.alt = 0; pl.gear = 0; pl.pitch = 0;
    pl.roll = THREE.MathUtils.clamp(pl.roll, -0.25, 0.25);
    this.events.push({ type: 'boom', pl, pos: pl.pos.clone() });
  }
  // ---- update -----------------------------------------------------------------
  update(dt){
    this.t += dt;
    for(const pl of this.planes) this.step(pl, dt);
    // hand the runway to the next movement
    if(!this.token){
      const ready = this.planes.filter(p => p.phase === 'parked' && p.timer <= 0);
      const away = this.planes.filter(p => p.phase === 'away' && p.timer <= 0);
      const stand = this.freeStand();
      const canArr = away.length && stand >= 0, canDep = ready.length > 0;
      if(canArr && (this.next === 'arr' || !canDep)){ this.startArrival(away[0], stand); this.next = 'dep'; }
      else if(canDep){ this.startPush(ready[0]); this.next = 'arr'; }
    }
    for(const pl of this.planes) this.place(pl);
  }
  move(pl, dt, cap, decel, accel, stop){
    const lim = Math.min(cap, pl.track.limit(pl.d, pl.v, decel, stop));
    pl.v = pl.v < lim ? Math.min(lim, pl.v + accel * dt) : Math.max(lim, pl.v - decel * dt);
    if(pl.v < 0) pl.v = 0;
    pl.d = Math.min(pl.track.len, pl.d + pl.v * dt);
    const o = pl.track.at(pl.d, pl._o);
    pl.pos.set(o.x, o.y, o.z);
    pl.yaw = Math.atan2(o.dx, o.dz) + (pl.reverse ? Math.PI : 0);
    const lat = pl.v * pl.v * Math.abs(o.k);
    if(pl.alt < 1 && lat > this.stats.maxLat) this.stats.maxLat = lat;
    return o;
  }
  step(pl, dt){
    const L = AIRLINER;
    pl.timer -= dt;
    switch(pl.phase){
      case 'parked': case 'away': return;
      case 'falling': {
        pl.fall.y -= G * dt; pl.fall.multiplyScalar(Math.exp(-dt * 0.08));
        pl.pos.addScaledVector(pl.fall, dt);
        const hs = Math.hypot(pl.fall.x, pl.fall.z);
        pl.yaw = Math.atan2(pl.fall.x, pl.fall.z); pl.pitch = Math.atan2(pl.fall.y, hs); pl.roll += pl.spin * dt;
        const gy = this.opts.groundAt ? this.opts.groundAt(pl.pos.x, pl.pos.z) : 0;
        pl.alt = pl.pos.y - gy;
        if(pl.pos.y <= gy){ pl.pos.y = gy; this.wreck(pl); }
        return;
      }
      case 'wreck':
        if(pl.timer <= 0){ pl.phase = 'away'; pl.visible = false; pl.hp = AIRLINER.hp; pl.timer = 40 + Math.random() * 60; pl.gear = 1; pl.roll = 0;
          this.events.push({ type: 'cleared', pl, pos: pl.pos.clone() }); }
        return;
      case 'approach': {
        const o = this.move(pl, dt, L.vApproach, 3, 3, false);
        // flare: the last 12 m of height come off more slowly
        const rem = pl.track.len - pl.d; pl.alt = o.y;
        if(rem < 260){ const f = rem / 260; pl.pos.y = 260 * Math.tan(L.glide * D2R) * (f * f * 0.75 + f * 0.25); }
        pl.pitch = rem < 260 ? (2 + 4 * (1 - rem / 260)) * D2R : 2 * D2R; pl.roll = 0;
        if(rem <= 0.01){ this.startRollout(pl); pl.v = L.vApproach; }
        return;
      }
      case 'rollout': {
        this.move(pl, dt, 999, L.decel, 0.6, true); pl.alt = 0;
        pl.pitch = Math.max(0, pl.pitch - dt * 2 * D2R); pl.roll = 0;
        if(pl.d >= pl.track.len - 0.05 && pl.v < 0.05){ this.park(pl, pl.stand, L.park[0] + Math.random() * (L.park[1] - L.park[0])); this.token = null; this.stats.arrivals++; }
        return;
      }
      case 'push': {
        this.move(pl, dt, 1.6, 0.4, 0.3, true); pl.alt = 0;
        if(pl.d >= pl.track.len - 0.05 && pl.v < 0.05){ pl.standWas = pl.stand; this.startTaxiOut(pl); }
        return;
      }
      case 'taxiOut': {
        this.move(pl, dt, L.vTaxi, 1.0, 0.6, true); pl.alt = 0;
        if(pl.d >= pl.track.len - 0.05 && pl.v < 0.05){ pl.timer = 4; pl.phase = 'hold'; }
        return;
      }
      case 'hold': if(pl.timer <= 0) this.startTakeoff(pl); return;
      case 'takeoff': {
        const o = this.move(pl, dt, 95, 3, L.accel, false);
        pl.alt = o.y;
        const x = pl.d - pl.dLift;
        const slope = Math.atan(o.dy || 0);
        pl.pitch = x < -150 ? 0 : x < 0 ? (x + 150) / 150 * 8 * D2R : Math.max(8 * D2R, slope + 5 * D2R);
        if(pl.alt > 40) pl.gear = Math.max(0, pl.gear - dt / 8);
        pl.roll = Math.max(-25 * D2R, Math.min(25 * D2R, Math.atan(pl.v * pl.v * o.k / G)));
        if(this.token === pl && pl.alt > 50){ this.token = null; this.stats.departures++; }
        const [ax, az] = this.ap.W(1300, 0);
        if(Math.hypot(pl.pos.x - ax, pl.pos.z - az) > L.despawn || pl.d >= pl.track.len - 1){ pl.phase = 'away'; pl.visible = false; pl.timer = 20 + Math.random() * 60; pl.gear = 1; }
        return;
      }
    }
  }
  place(pl){
    pl.q.setFromEuler(new THREE.Euler(-pl.pitch, pl.yaw, pl.roll, 'YXZ'));
    if(pl.obj){
      pl.obj.visible = pl.visible; pl.obj.position.copy(pl.pos); pl.obj.quaternion.copy(pl.q);
      if(pl.obj.userData.gear) pl.obj.userData.gear.visible = pl.gear > 0.5;
    }
    if(pl.body){
      const p = pl.visible ? pl.pos : { x: 0, y: -500 - pl.i * 50, z: 0 };
      pl.body.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z });
      pl.body.setNextKinematicRotation({ x: pl.q.x, y: pl.q.y, z: pl.q.z, w: pl.q.w });
    }
  }
  addTo(scene){ for(const pl of this.planes) if(pl.obj) scene.add(pl.obj); }
  // for the maps: [{x, z, yaw, air}] of the planes that are out
  markers(){ return this.planes.filter(p => p.visible).map(p => ({ x: p.pos.x, z: p.pos.z, yaw: p.yaw, air: p.alt > 3 })); }
}
