import * as THREE from 'three';
import { JET_WEAPONS as W } from './config/weapons.js';
import { sfx } from './sfx.js';
// The fighter's weapons (only while the player flies the jet).
//   Left mouse (held): the nose cannon. Each round is a ray from the nose
//   along the jet's axis, through src/combat.js (people, traffic, parked cars,
//   street props, the ground) and the aircraft (src/aviationGame.js owners).
//   Right mouse: a missile from the wing rails. It locks on to the aircraft
//   nearest the nose inside the lock cone (airliners first), else flies
//   straight; it blows up on a hit, near its target, or when it runs out.
//   Missiles are reloaded when the jet stands parked.
// g: { scene, world, RAPIER, fx, combat, aviation, camera }
const _v = new THREE.Vector3(), _w = new THREE.Vector3();

export class JetWeapons {
  constructor(g){
    this.g = g; this.cool = 0; this.rail = 0; this.missiles = W.missiles; this.reload = 0;
    this.live = []; this.lock = null; this.trigger = false; this.firePress = false;
    this.cannon = { id: 'cannon', dmg: W.cannonDmg, impulse: W.cannonImpulse, range: W.cannonRange };
    const mat = new THREE.MeshStandardMaterial({ color: 0xdcdcd6, roughness: 0.5, metalness: 0.3 });
    this.geo = new THREE.CylinderGeometry(0.11, 0.11, 2.6, 8).rotateX(Math.PI / 2); this.mat = mat;
    this.flameMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.6, 0.6) });
    this.stats = { rounds: 0, hits: 0, fired: 0, booms: 0, kills: 0 };
  }
  // the aircraft the missile would lock on to now (in front of the nose)
  findLock(a){
    const fwd = _v.set(0, 0, 1).applyQuaternion(a.q), cos = Math.cos(W.lockCone * Math.PI / 180);
    let best = null, bs = -1;
    const consider = (pos, o) => {
      const d = _w.copy(pos).sub(a.p), L = d.length(); if(L < 60 || L > W.lockRange) return;
      const c = d.dot(fwd) / L; if(c < cos) return;
      const score = c - L / W.lockRange * 0.2 + (o.kind === 'airliner' ? 0.3 : 0);
      if(score > bs){ bs = score; best = o; }
    };
    const av = this.g.aviation;
    for(const pl of av.airliners.planes) if(pl.visible && pl.phase !== 'wreck' && pl.phase !== 'falling') consider(pl.pos.clone().setY(pl.pos.y + 3), { kind: 'airliner', pl });
    for(const c of av.craft) if(c !== av.flying && !c.hidden && !c.pending && !c.a.crashed) consider(c.a.p, { kind: 'craft', c });
    return best;
  }
  targetPos(o){ return o.kind === 'airliner' ? _w.copy(o.pl.pos).setY(o.pl.pos.y + 3) : _w.copy(o.c.a.p); }
  dead(o){ return o.kind === 'airliner' ? !o.pl.visible || o.pl.phase === 'wreck' || o.pl.phase === 'falling' : o.c.a.crashed || o.c.hidden; }

  update(dt){
    const g = this.g, av = g.aviation, c = av.flying, jet = c && c.kind === 'jet' && !c.a.crashed ? c : null;
    this.cool -= dt;
    if(jet){
      const a = jet.a;
      if(a.parked && this.missiles < W.missiles){ this.reload += dt; if(this.reload > W.reloadTime){ this.missiles = W.missiles; this.reload = 0; sfx.reload(); } }
      this.lock = this.findLock(a);
      if(this.trigger) while(this.cool <= 0){ this.fireCannon(a); this.cool += 1 / W.cannonRate; }
      if(this.firePress && this.missiles > 0) this.fireMissile(a);
    } else this.lock = null;
    if(this.cool < 0) this.cool = 0;
    this.firePress = false;
    this.stepMissiles(dt);
  }
  fireCannon(a){
    const g = this.g, fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(a.q);
    const spread = W.cannonSpread;
    const dir = fwd.clone().add(new THREE.Vector3((Math.random() - 0.5) * spread, (Math.random() - 0.5) * spread, (Math.random() - 0.5) * spread)).normalize();
    const origin = a.toWorld([0.7, 0.35, 8.6]);
    const hit = g.combat.trace(origin, dir, W.cannonRange, 0);
    const end = hit ? hit.point : origin.clone().addScaledVector(dir, W.cannonRange);
    g.fx.muzzle(origin, dir, true); if(Math.random() < 0.5) g.fx.tracer(origin, end);
    sfx.shot('smg', 0.7); this.stats.rounds++;
    if(!hit) return;
    const o = g.aviation.ownerOf(hit.collider);
    if(o){ g.fx.impact(hit.point, hit.normal, 'metal'); sfx.hit('metal'); this.stats.hits++; if(g.aviation.damage(o, W.cannonDmg)) this.stats.kills++; }
    else { g.combat.apply(hit, dir, this.cannon); if(hit.owner && hit.owner.kind !== 'world') this.stats.hits++; }
  }
  fireMissile(a){
    const g = this.g, side = this.rail ? 1 : -1; this.rail ^= 1; this.missiles--; this.stats.fired++;
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(a.q);
    const m = new THREE.Mesh(this.geo, this.mat);
    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), this.flameMat); flame.position.z = -1.45; m.add(flame);
    const p = a.toWorld([side * 2.6, -0.45, -0.6]);
    m.position.copy(p); m.quaternion.copy(a.q); g.scene.add(m);
    this.live.push({ m, p: p.clone(), v: a.v.clone().addScaledVector(fwd, 12), t: 0, target: this.lock, smoke: 0 });
    sfx.shot('rifle', 0.6);
  }
  stepMissiles(dt){
    const g = this.g, R = g.RAPIER;
    for(let i = this.live.length - 1; i >= 0; i--){
      const s = this.live[i]; s.t += dt;
      // speed up along the nose; turn toward the target (pure pursuit, limited rate)
      const dir = _v.copy(s.v).normalize();
      if(s.target && this.dead(s.target)) s.target = null;
      if(s.target && s.t > 0.25){
        const want = this.targetPos(s.target).clone().sub(s.p).normalize();
        const ang = dir.angleTo(want), maxA = W.turnRate * dt;
        if(ang > 1e-4) dir.lerp(want, Math.min(1, maxA / ang)).normalize();
      }
      const sp = Math.min(W.missileSpeed, s.v.length() + W.missileAccel * dt);
      s.v.copy(dir).multiplyScalar(sp);
      const step = sp * dt, from = s.p.clone();
      // the ground, buildings, aircraft: a ray over this frame's path (not the shooter's own jet)
      const av = g.aviation, own = av.flying ? av.flying.body : undefined;
      const h = g.world.castRay(new R.Ray({ x: from.x, y: from.y, z: from.z }, { x: dir.x, y: dir.y, z: dir.z }), step, true, R.QueryFilterFlags.EXCLUDE_SENSORS, undefined, g.combat.g.playerCollider, own);
      let boom = null, owner = null;
      if(h){ boom = from.clone().addScaledVector(dir, h.timeOfImpact); owner = av.ownerOf(h.collider); }
      s.p.addScaledVector(dir, step);
      if(!boom && s.target && this.targetPos(s.target).distanceTo(s.p) < W.proximity){ boom = s.p.clone(); owner = s.target; }
      if(!boom && s.t > W.missileLife) boom = s.p.clone();
      s.m.position.copy(s.p); s.m.quaternion.setFromUnitVectors(_w.set(0, 0, 1), dir);
      // smoke trail
      s.smoke += dt * 40;
      while(s.smoke >= 1){ s.smoke -= 1; g.fx.spawn({ pos: s.p.clone().addScaledVector(dir, -1.6 - Math.random() * step), vel: new THREE.Vector3((Math.random() - 0.5), 0.3, (Math.random() - 0.5)), life: 1.6, size: [0.6, 2.6], color: [0xd8d6d2, 0x9a9894], alpha: 0.55, drag: 1.2 }); }
      if(boom){
        this.explode(boom, owner);
        g.scene.remove(s.m); s.m.children[0].geometry.dispose(); this.live.splice(i, 1);
      }
    }
  }
  explode(pos, owner){
    const g = this.g, av = g.aviation; this.stats.booms++;
    g.combat.explode(pos, W.blastScale);
    // aircraft in the blast
    if(owner && av.damage(owner, W.missileDmg)) this.stats.kills++;
    for(const pl of av.airliners.planes){
      if(!pl.visible) continue;
      const d = _v.copy(pl.pos).setY(pl.pos.y + 3).distanceTo(pos);
      if(d < W.blastRadius && av.damage({ kind: 'airliner', pl }, W.missileDmg * (1 - d / W.blastRadius))) this.stats.kills++;
    }
    for(const c of av.craft){
      if(c === av.flying || c.hidden || c.pending) continue;
      const d = c.a.p.distanceTo(pos);
      if(d < W.blastRadius && av.damage({ kind: 'craft', c }, W.missileDmg * (1 - d / W.blastRadius))) this.stats.kills++;
    }
  }
  // HUD line and the lock box position in screen pixels (or null)
  hud(){
    const t = this.lock, name = !t ? '' : t.kind === 'airliner' ? '民航機' : t.c.kind === 'heli' ? '直升機' : t.c.kind === 'liner' ? '民航機' : '戰鬥機';
    const a = this.g.aviation.flying.a, d = t ? this.targetPos(t).distanceTo(a.p) : 0;
    return '機砲 左鍵・飛彈 右鍵 ×' + this.missiles + (this.missiles < W.missiles ? '（停妥後補充）' : '')
      + (t ? '　<span style="color:#ff5a4a">鎖定 ' + name + ' ' + (d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m') + '</span>' : '');
  }
  lockScreen(camera, w, h){
    if(!this.lock) return null;
    const p = this.targetPos(this.lock).clone().project(camera);
    if(p.z > 1 || Math.abs(p.x) > 1.2 || Math.abs(p.y) > 1.2) return null;
    return { x: (p.x + 1) / 2 * w, y: (1 - p.y) / 2 * h };
  }
}
