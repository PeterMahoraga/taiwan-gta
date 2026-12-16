import * as THREE from 'three';
import { trafficCar } from './traffic.js';
// Police pursuit + the SA-style wanted system (r15, Peter: 「撞到車就一顆
// 星星然後直接被抓回去，遊戲太不自由了，學一下 SA 裡面的方法，過幾分鐘
// 星星就消失的，除非是五顆星星」).
//
// WantedSystem (below) owns the stars: minor scrapes only raise "attention"
// (no star), serious crimes add stars, and 1-4 stars always decay with time
// -- faster once no police can see the player, with the HUD stars flashing
// SA-style while they are being lost. 5 stars never decay on their own:
// spray shop / bribe / busted / wasted are the only ways out.
//
// Police units spawn on a road near the player (main supplies spawnPoint),
// chase the player's predicted position and box him in. 1-2 stars they
// follow, warn and try to stop him -- no ramming a slow car, and no instant
// bust for touching one: the bust meter only fills while the player is
// (nearly) stopped with a unit close by, for several seconds, and driving
// or running off drains it again. Ramming is a 3+ star tactic (2 stars only
// against a fast-fleeing car). Driving is kinematic (steering +
// acceleration on the ground height), the same simplification as ambient
// traffic; buildings are avoided with a short obstacle ray main supplies.

export const POLICE = {
  maxUnits: 5,
  spawnDist: [45, 90],      // m from the player, on a road (r14: 70-130 m
                            // plus a far nearest-road hit meant units
                            // spawned out of sight or not at all)
  spawnDist1: [58, 105],    // 1 star arrives from a bit further: time to leave
  spawnAccept: [26, 118],   // a spawnPoint answer outside this is rejected
  despawnDist: 520,
  bustRadius: 8,            // m: a stopped unit this close can start the bust
  // seconds boxed-in (player nearly stopped) to be busted, by stars 1..5;
  // in a vehicle it takes bustVehicleMult times longer (drive off to escape)
  bustTime: [0, 7, 6, 5, 4.5, 4],
  bustVehicleMult: 1.35,
  bustPlayerSpeed: 2.2,     // m/s: faster than this and no bust can build
  ramCooldown: 2.2,
  seenDist: 75,             // m: a unit this close can see the player
};
export const unitsForWanted = w => w <= 0 ? 0 : Math.min(POLICE.maxUnits, Math.round(w));
// top speed by stars: 1 star is a follow/warn, not a demolition derby
export const policeVmax = w => [0, 19, 22, 25.5, 28, 31][clamp(Math.round(w) || 1, 1, 5)];
// may a unit ram? never at 1 star, at 2 only a fast fleeing car, 3+ yes --
// and never into a nearly stopped player (that is what boxing-in is for)
export const policeMayRam = (wanted, playerSpeed) =>
  playerSpeed > 3 && (wanted >= 3 || (wanted === 2 && playerSpeed > 16));
// light penalties (r15: 被捕/陣亡不要太重): busted $100/star capped $500,
// wasted $100 + 5% capped $300; never more than the player carries
export const bustedFine = (stars, money) => Math.min(money, Math.min(500, 100 * Math.max(1, stars)));
export const wastedFine = money => Math.min(money, Math.min(300, 100 + Math.round(money * 0.05)));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

// one pursuit step, pure numbers so tools/test-police.mjs can run it:
// u {x,z,yaw,speed}, target {x,z,vx,vz},
// opts {wanted,onFoot,obstacle,slot} -- slot is this unit's angle round the
// player when boxing in, so several units surround instead of stacking
export function stepUnit(u, dt, target, opts = {}){
  const lead = opts.onFoot ? 0.25 : 0.7;
  let tx = target.x + (target.vx || 0) * lead, tz = target.z + (target.vz || 0) * lead;
  const rawDist = Math.hypot(target.x - u.x, target.z - u.z);
  const playerSpeed = Math.hypot(target.vx || 0, target.vz || 0);
  // close in on a slow/stopped player: take up a slot round him (box-in)
  // instead of driving into his door; a fleeing player is chased directly
  const slot = opts.slot !== undefined ? opts.slot
    : opts.onFoot ? Math.atan2(u.x - target.x, u.z - target.z) : undefined;
  if (slot !== undefined && rawDist < 34 && playerSpeed < 7){
    const r = opts.onFoot ? 6.5 : 7.0;
    tx = target.x + Math.sin(slot) * r;
    tz = target.z + Math.cos(slot) * r;
  }
  const dx = tx - u.x, dz = tz - u.z, dist = Math.hypot(dx, dz);
  const ring = 0;
  const wantYaw = Math.atan2(dx, dz);
  let steer = wrap(wantYaw - u.yaw);
  if (opts.obstacle) steer += opts.obstacle * 0.9;         // veer round what is ahead
  const turnRate = clamp(2.4 - Math.abs(u.speed) * 0.045, 0.55, 2.4);
  u.yaw += clamp(steer, -turnRate * dt, turnRate * dt);
  const vmax = policeVmax(opts.wanted || 1);               // 68-112 km/h by stars
  let want = dist > 30 ? vmax
    : dist > 10 ? Math.max(vmax * 0.72, playerSpeed + 2.5)
    : dist > 1.2 ? Math.max(2.2, playerSpeed + 0.8) : 0;
  // 1 star: follow at a respectful distance, do not crowd a moving player
  if ((opts.wanted || 1) <= 1 && rawDist < 16 && playerSpeed > 3) want = Math.min(want, playerSpeed + 1);
  if (Math.abs(steer) > 1.9 && dist < 22) want = -4.5;     // target behind: reverse round
  if (opts.obstacle && u.speed > 6) want = Math.min(want, 9);
  const accel = want > u.speed ? 7.5 : 11;
  u.speed += clamp(want - u.speed, -accel * dt, accel * dt);
  u.x += Math.sin(u.yaw) * u.speed * dt;
  u.z += Math.cos(u.yaw) * u.speed * dt;
  // dist is to the PLAYER (not the box-in slot): callers use it for
  // nearest-unit, ram and bust decisions
  return { dist: Math.hypot(target.x - u.x, target.z - u.z), steer };
}

// ---- SA-style wanted stars -------------------------------------------------
// r16 (Peter: 「星星還是太容易得到了」): everyday driving is FREE. Scrapes,
// kerbs, lamp posts, wrong-way, red lights and speeding never give a star
// (there is no traffic-law offence at all). Attention is sub-star heat that
// only serious, witnessed behaviour builds, and it fades in ~18 s, so it
// takes sustained deliberate mayhem -- not a bad drive across town -- to
// reach 1 star. Real stars come from attacking/killing people, shooting,
// carjacking in view of police, stealing a police car, blowing cars up and
// trespassing on the military base. decay: seconds per star lost at 1..4
// stars while police can see you; unseen it runs hiddenMult times faster.
// 5 stars: no decay at all (Peter's rule, kept).
export const WANTED = {
  decaySeen: [0, 40, 52, 70, 95, Infinity],
  hiddenMult: 3.2,
  attentionDecay: 1 / 22,   // attention points per second (fast fade)
  collisionCooldown: 4,     // s: one crash is one offence, however many frames
  shootCooldown: 0.9,       // s: a burst of fire is one offence, not 11/s
  punchCooldown: 0.8,
  // collision heat by impact delta-v (m/s): below 8 (a 29 km/h shunt into
  // a car, wall or lamp post) is NEVER an offence, witnessed or not
  collisionHeat: dv => dv < 8 ? 0 : dv < 11 ? 0.12 : dv < 15 ? 0.3
    : dv < 20 ? 0.45 : 0.7,
};
export class WantedSystem {
  constructor(){
    this.stars = 0; this.attention = 0; this.t = 0;
    this.decayT = 0; this.seen = false; this.lastCollisionT = -99;
    this.lastShootT = -99; this.lastPunchT = -99;
    this.lastCrime = '';
  }
  get interval(){ return WANTED.decaySeen[clamp(this.stars, 0, 5)]; }
  // SA flashing: stars blink while they are being lost (unseen, or the
  // current star is more than half decayed); solid while police watch you
  get flashing(){
    return this.stars >= 1 && this.stars <= 4 &&
      (!this.seen || this.decayT < this.interval * 0.45);
  }
  setStars(n){
    this.stars = clamp(Math.round(n) || 0, 0, 5);
    this.attention = 0; this.decayT = this.interval;
    return this.stars;
  }
  clear(){ return this.setStars(0); }
  addStars(n){
    const before = this.stars;
    this.stars = clamp(this.stars + Math.round(n), 0, 5);
    this.decayT = this.interval;
    return this.stars - before;
  }
  // report an offence; returns {attention, gained} (gained = new stars).
  // kind: 'collision' (opts.dv = impact delta-v m/s, opts.witnessed),
  // 'shoot' | 'punch' | 'kill' | 'explodeCar' | 'explosion' |
  // 'hitPed' (opts.speed) | 'minor' | 'major'
  report(kind, opts = {}){
    let heat = 0;
    const wit = opts.witnessed !== false;
    if (kind === 'shoot'){
      if (this.t - this.lastShootT < WANTED.shootCooldown)
        return { attention: 0, gained: 0, ignored: 'cooldown' };
      this.lastShootT = this.t;
    }
    if (kind === 'punch'){
      if (this.t - this.lastPunchT < WANTED.punchCooldown)
        return { attention: 0, gained: 0, ignored: 'cooldown' };
      this.lastPunchT = this.t;
    }
    switch (kind){
      case 'collision': {
        if (this.t - this.lastCollisionT < WANTED.collisionCooldown)
          return { attention: 0, gained: 0, ignored: 'cooldown' };
        const dv = Math.abs(opts.dv || 0);
        // r16: only a genuinely violent crash, seen by police, counts at
        // all -- and even then slowly (four witnessed 54-72 km/h shunts
        // inside ~18 s for one star). Unwitnessed counts a fifth: nobody
        // called it in. Hitting street furniture is the same table, so a
        // lamp post at city speed is free.
        heat = WANTED.collisionHeat(dv) * (wit ? 1 : 0.2);
        if (heat > 0) this.lastCollisionT = this.t;
        break;
      }
      // r16 heat table (1.0 attention = 1 star; attention fades 1/22 s):
      // firing a gun nobody police-side saw is nearly free, sustained
      // witnessed shooting stars you; hurting people is what counts.
      case 'shoot': heat = wit ? 0.3 : 0.05; break;
      case 'punch': heat = wit ? 0.4 : 0.12; break;
      case 'kill': heat = 1.15; break;
      case 'explodeCar': heat = 1.0; break;
      case 'explosion': heat = wit ? 0.55 : 0.2; break;
      case 'hitPed': heat = (opts.speed || 0) < 6 ? 0.45 : 1.1; break;
      case 'carjack': heat = wit ? 0.55 : 0.15; break;   // taking an occupied car
      case 'stealPolice': heat = 1.2; break;
      case 'base': heat = 2.0; break;                    // military-base trespass
      case 'minor': heat = 0.2; break;
      case 'major': heat = 1.0; break;
      default: heat = 0;
    }
    if (heat <= 0) return { attention: 0, gained: 0 };
    this.lastCrime = kind;
    this.attention += heat;
    let gained = 0;
    while (this.attention >= 1 && this.stars < 5){
      this.attention -= 1; this.stars++; gained++;
    }
    if (this.stars >= 5) this.attention = 0;
    // a fresh offence restarts the current star's decay clock (SA: the
    // flashing stops); a mere scrape only pushes it back a little
    if (gained > 0 || heat >= 0.5) this.decayT = this.interval;
    else this.decayT = Math.min(this.interval, this.decayT + 6);
    return { attention: heat, gained };
  }
  // dt seconds; opts.seen = a police unit can see the player now.
  // Returns events: {type:'starDown',stars} | {type:'cleared'}
  update(dt, opts = {}){
    const events = [];
    this.t += dt;
    this.seen = !!opts.seen;
    if (this.attention > 0)
      this.attention = Math.max(0, this.attention - WANTED.attentionDecay * dt);
    if (this.stars >= 1 && this.stars <= 4){
      this.decayT -= dt * (this.seen ? 1 : WANTED.hiddenMult);
      if (this.decayT <= 0){
        this.stars--;
        this.decayT = this.interval;
        events.push(this.stars === 0 ? { type: 'cleared' }
          : { type: 'starDown', stars: this.stars });
      }
    }
    return events;
  }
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
    const [lo, hi] = close ? [38, 68]
      : (this._wanted || 1) <= 1 ? POLICE.spawnDist1 : POLICE.spawnDist;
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
      slotAngle: i * 2.4 + 0.6,   // its place in the box-in ring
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
  // p: {focus, pos, vel:{x,z}, speed, wanted, onFoot, inVehicle, flying}
  // returns events: {type:'ram',speed} | {type:'busted'} | {type:'warn'}
  update(dt, p){
    const events = [];
    this.t += dt;
    this._wanted = p.wanted;
    if (p.heading) this._heading = p.heading;
    const playerSpeed = p.speed !== undefined ? Math.abs(p.speed)
      : Math.hypot(p.vel?.x || 0, p.vel?.z || 0);
    const want = (p.flying && p.pos.y > 60) ? 0 : unitsForWanted(p.wanted);
    this.spawnT -= dt;
    // fill every missing unit now (2 stars = 2 cars in sight within
    // seconds, not one car every 2.5 s); spawnSeq spreads their angles
    if (this.units.filter(u => !u.dead).length < want && this.spawnT <= 0) {
      while (this.units.filter(u => !u.dead).length < want)
        this.spawn(p.focus, this.units.length);
      this.spawnT = 0.8;
    }
    let nearest = Infinity, nearSlow = 0, nearestSlow = Infinity;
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
      // close road spawn, so 2 stars always means visible police by ~10 s.
      // 1 star gets longer (11 s / 80 m): it is a warning, not an ambush.
      const arrT = p.wanted <= 1 ? 11 : 7, arrD = p.wanted <= 1 ? 80 : 62;
      if (want > 0 && u.age > arrT && dFocus > arrD) { this.reposition(u, p.focus); continue; }
      const obstacle = this.opts.obstacle ? this.opts.obstacle(u) : 0;
      const { dist } = stepUnit(u, dt, { x: p.pos.x, z: p.pos.z, vx: p.vel?.x || 0, vz: p.vel?.z || 0 },
        { wanted: p.wanted, onFoot: p.onFoot, obstacle, slot: u.slotAngle });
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
      // ramming is gated by stars and the player's speed (policeMayRam):
      // 1-2 stars they follow/warn/box in, they do not shunt you to a stop
      if (p.inVehicle && dist < 4.6 && Math.abs(u.speed) > 5 && u.ramT <= 0
          && policeMayRam(p.wanted, playerSpeed)){
        u.ramT = POLICE.ramCooldown;
        events.push({ type: 'ram', speed: Math.abs(u.speed), x: u.x, z: u.z });
        u.speed *= 0.45;
      }
      if (dist < 11 && Math.abs(u.speed) < 7){
        nearSlow++; nearestSlow = Math.min(nearestSlow, dist);
      }
    }
    // Bust (r15): only a (nearly) stopped player with a slow unit close by
    // can be arrested, and it takes seconds of being boxed in -- touching a
    // police car, or one driving past, never teleports you to the station.
    // Moving off (on foot or driving away) drains the meter fast.
    const bustRange = p.wanted <= 1 ? 8 : p.wanted === 2 ? 8.5 : 9.5;
    const busting = p.wanted > 0 && !p.flying
      && playerSpeed < POLICE.bustPlayerSpeed
      && nearSlow >= 1 && nearestSlow < bustRange;
    if (busting){
      const was = this.bust;
      const secs = POLICE.bustTime[clamp(Math.round(p.wanted), 1, 5)]
        * (p.inVehicle ? POLICE.bustVehicleMult : 1);
      this.bust += dt / secs;
      if (was <= 0.02 && this.bust > 0.02) events.push({ type: 'warn' });
      if (this.bust >= 1){ events.push({ type: 'busted' }); this.bust = 0; }
    } else {
      this.bust = Math.max(0, this.bust - dt * (playerSpeed > 4 ? 1.1 : 0.55));
    }
    this.stats = { units: this.units.length, bust: this.bust, nearest,
      seen: nearest < POLICE.seenDist, busting, nearSlow };
    return events;
  }
}
