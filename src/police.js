import * as THREE from 'three';
import { trafficCar } from './traffic.js';
// Police pursuit (the wanted stars used to rise with nobody coming).
// Units spawn on a road near the player (main supplies spawnPoint), chase
// the player's predicted position, ram a fleeing car, and box in a walker:
// stay close to a stopped police car on foot and the bust meter fills.
// Driving is kinematic (steering + acceleration on the ground height), the
// same simplification as ambient traffic; buildings are avoided with a
// short obstacle ray main supplies, not full pathfinding.

export const POLICE = {
  maxUnits: 4,
  spawnDist: [45, 90],      // m from the player, on a road (r14: 70-130 m
                            // plus a far nearest-road hit meant units
                            // spawned out of sight or not at all)
  spawnAccept: [26, 110],   // a spawnPoint answer outside this is rejected
  despawnDist: 520,
  bustRadius: 8,            // m: a stopped unit this close starts the bust
  bustTime: 2.6,            // s of standing in the ring to be busted
  ramCooldown: 1.2,
};
export const unitsForWanted = w => w <= 0 ? 0 : Math.min(POLICE.maxUnits, w + (w >= 3 ? 1 : 0));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

// one pursuit step, pure numbers so tools/test-police.mjs can run it:
// u {x,z,yaw,speed}, target {x,z,vx,vz}, opts {wanted,onFoot,obstacle}
export function stepUnit(u, dt, target, opts = {}){
  const lead = opts.onFoot ? 0.25 : 0.7;
  let tx = target.x + (target.vx || 0) * lead, tz = target.z + (target.vz || 0) * lead;
  const dx = tx - u.x, dz = tz - u.z, dist = Math.hypot(dx, dz);
  // on foot the unit stops in a ring round the player instead of running him over
  const ring = opts.onFoot ? 6.5 : 0;
  const wantYaw = Math.atan2(dx, dz);
  let steer = wrap(wantYaw - u.yaw);
  if (opts.obstacle) steer += opts.obstacle * 0.9;         // veer round what is ahead
  const turnRate = clamp(2.4 - Math.abs(u.speed) * 0.045, 0.55, 2.4);
  u.yaw += clamp(steer, -turnRate * dt, turnRate * dt);
  const vmax = 21 + (opts.wanted || 1) * 2.2;              // ~84-115 km/h by stars
  let want = dist > ring + 26 ? vmax : dist > ring + 7 ? vmax * 0.55 : dist > ring + 1.5 ? 5 : 0;
  if (Math.abs(steer) > 1.9 && dist < 22) want = -4.5;     // target behind: reverse round
  if (opts.obstacle && u.speed > 6) want = Math.min(want, 9);
  const accel = want > u.speed ? 7.5 : 11;
  u.speed += clamp(want - u.speed, -accel * dt, accel * dt);
  u.x += Math.sin(u.yaw) * u.speed * dt;
  u.z += Math.cos(u.yaw) * u.speed * dt;
  return { dist, steer };
}

export class Police {
  // opts: groundAt(x,z)->y, spawnPoint(focus, angle, dist)->{x,z,yaw}|null,
  //       obstacle(u)->-1|0|1 (veer side when something is just ahead)
  constructor(scene, opts = {}){
    this.scene = scene; this.opts = opts;
    this.units = []; this.bust = 0; this.t = 0; this.spawnT = 0;
    this.spawnSeq = 0; this.nextSpawnClose = false;
    this.stats = { units: 0, bust: 0 };
  }
  clear(){
    for (const u of this.units) this.scene.remove(u.v.group);
    this.units = []; this.bust = 0;
  }
  // Find a spawn position: try several angles/distances through main's
  // spawnPoint and ACCEPT only answers actually near the player. Root cause
  // of "2 stars, units=0" (r14): main's spawnPoint searches the nearest
  // road up to 420 m from the requested point, so a unit could spawn
  // 300-550 m away and be deleted by the despawnDist check on the next
  // frame, looping spawn->despawn with long empty gaps. If every road
  // answer is too far (or null), fall back to a ring point at spawnDist in
  // the best direction found -- a unit slightly off-road that drives in
  // beats no unit at all.
  spawnPos(focus, close = false){
    // prefer the camera's front hemisphere: a unit 48 m behind the player
    // is "arrived" by counter but invisible in the screenshot (r14)
    const h = this._heading;
    const baseAng = h
      ? Math.atan2(h.x, h.z) + (Math.random() * 1.7 - 0.85) + (this.spawnSeq++) * 0.9
      : Math.random() * Math.PI * 2 + (this.spawnSeq++) * 2.4;
    const [lo, hi] = close ? [38, 68] : POLICE.spawnDist;
    let best = null, bestErr = Infinity;
    for (let attempt = 0; attempt < 8; attempt++){
      const ang = baseAng + attempt * 0.85;
      const dist = lo + Math.random() * (hi - lo);
      const p = this.opts.spawnPoint ? this.opts.spawnPoint(focus, ang, dist) : null;
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
      const d = Math.hypot(p.x - focus.x, p.z - focus.z);
      const err = Math.abs(d - (lo + hi) / 2);
      if (err < bestErr){ bestErr = err; best = { x: p.x, z: p.z, yaw: p.yaw, d, ang }; }
      if (d >= POLICE.spawnAccept[0] && d <= POLICE.spawnAccept[1])
        return { x: p.x, z: p.z, yaw: p.yaw, d };
    }
    if (best && best.d <= 130) return best;
    const ang = best ? Math.atan2(best.x - focus.x, best.z - focus.z) : baseAng;
    const dist = (lo + hi) / 2;
    const x = focus.x + Math.sin(ang) * dist, z = focus.z + Math.cos(ang) * dist;
    return { x, z, yaw: Math.atan2(focus.x - x, focus.z - z), d: dist, fallback: true };
  }
  spawn(focus, i){
    const close = this.nextSpawnClose; this.nextSpawnClose = false;
    const p = this.spawnPos(focus, close);
    const x = p.x, z = p.z;
    const v = trafficCar(0x22262e, 'police', 40 + i);
    // light bar: red / blue halves flashing alternately
    const bar = new THREE.Group();
    const mk = (color, sx) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.16, 0.34),
        new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.2, roughness: 0.3 }));
      m.position.set(sx, 1.62, -0.15); bar.add(m); return m;
    };
    const red = mk(0xff2a2a, -0.34), blue = mk(0x2a5aff, 0.34);
    v.group.add(bar);
    v.group.position.set(x, this.ground(x, z), z);
    this.scene.add(v.group);
    const u = { v, x, z, yaw: p.yaw !== undefined ? p.yaw : Math.atan2(focus.x - x, focus.z - z),
      speed: 7, red, blue, ramT: 0, stuckT: 0, lastX: x, lastZ: z, age: 0,
      bestDist: Infinity, noProgressT: 0,
      type: 'police', dead: false, gone: false, hp: 160, deadT: 0, panic: 0 };
    v.group.userData.owner = { kind: 'traffic', ref: u };
    this.units.push(u);
    return u;
  }
  // move an existing unit to a fresh close spawn (arrival guarantee)
  reposition(u, focus){
    const p = this.spawnPos(focus, true);
    u.x = p.x; u.z = p.z; u.lastX = p.x; u.lastZ = p.z;
    u.yaw = p.yaw !== undefined ? p.yaw : Math.atan2(focus.x - p.x, focus.z - p.z);
    u.speed = 7; u.age = 0; u.stuckT = 0; u.noProgressT = 0; u.bestDist = Infinity;
    u.v.group.position.set(u.x, this.ground(u.x, u.z), u.z);
  }
  // the player took this unit's car (vigilante): drop it without removing
  // the visual, main wears it as the player car skin
  removeUnit(u){ const i=this.units.indexOf(u); if(i>=0) this.units.splice(i,1); u.gone=true; }
  ground(x, z){ return this.opts.groundAt ? this.opts.groundAt(x, z) : 0; }
  // p: {focus, pos, vel:{x,z}, wanted, onFoot, inVehicle, flying}
  // returns events: {type:'ram',speed} | {type:'busted'} | {type:'escaped'}
  update(dt, p){
    const events = [];
    this.t += dt;
    if (p.heading) this._heading = p.heading;
    const want = (p.flying && p.pos.y > 60) ? 0 : unitsForWanted(p.wanted);
    this.spawnT -= dt;
    // fill every missing unit now (2 stars = 2 cars in sight within
    // seconds, not one car every 2.5 s); spawnSeq spreads their angles
    if (this.units.filter(u => !u.dead).length < want && this.spawnT <= 0) {
      while (this.units.filter(u => !u.dead).length < want)
        this.spawn(p.focus, this.units.length);
      this.spawnT = 0.8;
    }
    let busting = false, nearest = Infinity;
    for (let i = this.units.length - 1; i >= 0; i--){
      const u = this.units[i];
      if (u.dead){ u.deadT += dt; u.speed = 0;
        if (u.deadT > 25){ this.scene.remove(u.v.group); this.units.splice(i, 1); } continue; }
      u.age = (u.age || 0) + dt;
      const dFocus = Math.hypot(u.x - p.focus.x, u.z - p.focus.z);
      if (want === 0 || dFocus > POLICE.despawnDist){
        // wanted cleared or left far behind: drive off / despawn out of sight.
        // A young unit far away is a bad spawn, not an escape: reposition it
        // close instead of deleting it (the old delete looped to units=0).
        if (want === 0 && dFocus < 70 && p.wanted > 0) { /* keep chasing */ }
        else if (want > 0 && u.age < 20) { this.reposition(u, p.focus); continue; }
        else { this.scene.remove(u.v.group); this.units.splice(i, 1);
          if (want > 0) { this.spawnT = 0; this.nextSpawnClose = true; } continue; }
      }
      // arrival guarantee: a unit that has not got within 60 m of the player
      // after 7 s (blocked streets, circling a block) is repositioned to a
      // close road spawn, so 2 stars always means visible police by ~10 s
      if (want > 0 && u.age > 7 && dFocus > 62) { this.reposition(u, p.focus); continue; }
      const obstacle = this.opts.obstacle ? this.opts.obstacle(u) : 0;
      const { dist } = stepUnit(u, dt, { x: p.pos.x, z: p.pos.z, vx: p.vel?.x || 0, vz: p.vel?.z || 0 },
        { wanted: p.wanted, onFoot: p.onFoot, obstacle });
      nearest = Math.min(nearest, dist);
      // stuck against a building: back up and try again, then respawn
      u.stuckT = (Math.abs(u.speed) > 3 && Math.hypot(u.x - u.lastX, u.z - u.lastZ) < dt * 0.4) ? u.stuckT + dt : 0;
      u.lastX = u.x; u.lastZ = u.z;
      // no-progress respawn: circling a block forever (seen in playtest:
      // a unit held 80.5 m from a stationary player indefinitely) counts
      // as stuck even though it keeps moving
      if (dist < (u.bestDist ?? Infinity) - 2){ u.bestDist = dist; u.noProgressT = 0; }
      else if (dist > 25) u.noProgressT = (u.noProgressT || 0) + dt;
      // stuck / no-progress: reposition the same unit closer (38-68 m)
      // instead of deleting it and waiting out a respawn timer
      if (u.stuckT > 2.5 || (u.noProgressT || 0) > (dist > 60 ? 4 : 6)) {
        this.reposition(u, p.focus); continue;
      }
      const y = this.ground(u.x, u.z);
      const yF = this.ground(u.x + Math.sin(u.yaw) * 2.2, u.z + Math.cos(u.yaw) * 2.2);
      const yB = this.ground(u.x - Math.sin(u.yaw) * 2.2, u.z - Math.cos(u.yaw) * 2.2);
      u.v.group.position.set(u.x, y + 0.02, u.z);
      u.v.group.rotation.order = 'YXZ';
      u.v.group.rotation.y = u.yaw;
      u.v.group.rotation.x = -Math.atan2(yF - yB, 4.4);
      const flash = Math.floor(this.t * 5 + i) % 2 === 0;
      u.red.material.emissiveIntensity = flash ? 2.6 : 0.15;
      u.blue.material.emissiveIntensity = flash ? 0.15 : 2.6;
      u.ramT -= dt;
      if (p.inVehicle && dist < 4.6 && Math.abs(u.speed) > 5 && u.ramT <= 0){
        u.ramT = POLICE.ramCooldown;
        events.push({ type: 'ram', speed: Math.abs(u.speed), x: u.x, z: u.z });
        u.speed *= 0.45;
      }
      if (p.onFoot && dist < POLICE.bustRadius && Math.abs(u.speed) < 6) busting = true;
    }
    if (busting && p.wanted > 0){
      this.bust += dt / POLICE.bustTime;
      if (this.bust >= 1){ events.push({ type: 'busted' }); this.bust = 0; }
    } else this.bust = Math.max(0, this.bust - dt * 0.7);
    this.stats = { units: this.units.length, bust: this.bust, nearest };
    return events;
  }
}
