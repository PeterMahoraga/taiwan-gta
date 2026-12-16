import * as THREE from 'three';
import { COMBAT } from './config/weapons.js';
import { sfx } from './sfx.js';
// What a shot or a punch does to the world. A shot is a ray from the camera
// through the crosshair: Rapier finds solid things (buildings, ground,
// parked and player vehicles, knocked-over props), a Three.js raycast finds
// people, traffic and street props (which have no colliders). The nearest
// hit wins. People fall, cars take damage, stop, catch fire and explode,
// street props (bins, hydrants, boxes, poles, parked scooters) come loose
// as physics bodies and are pushed by the bullet; a broken hydrant sprays.
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
const rc = new THREE.Raycaster();
export class Combat{
  // g: { scene, world, RAPIER, fx, playerCollider, npcs:()=>[], traffic, parked:()=>[],
  //      breakables:(x,z,r)=>[InstancedMesh], player:{car:{body,visual,damage}, scooter:{body,visual}},
  //      heroPos:()=>Vector3, onWanted:(n)=>{}, onPlayerBlast:(d)=>{}, breakKey:(kind,x,z)=>{} }
  constructor(g){
    this.g = g; this.owners = new Map(); this.debris = []; this.pending = [];
    this.scooterHp = COMBAT.scooterHp; this.carBurnt = false; this.scooterBurnt = false;
  }
  register(collider, owner){ if (collider) this.owners.set(collider.handle, owner); }
  unregister(collider){ if (collider) this.owners.delete(collider.handle); }
  // ---------------------------------------------------------------- firing
  // origin/dir: the camera ray; t0: skip everything nearer (behind the hero)
  shoot(origin, dir, w, muzzle, t0 = 0){
    const g = this.g, hit = this.trace(origin, dir, w.range, t0);
    const end = hit ? hit.point : _v.copy(origin).addScaledVector(dir, w.range).clone();
    if (muzzle) { g.fx.muzzle(muzzle, _w.copy(end).sub(muzzle).normalize(), w.id === 'smg'); g.fx.tracer(muzzle, end); }
    sfx.shot(w.id);
    // anyone near the shooter runs, and the police take note
    const hp = g.heroPos(); let scared = false;
    for (const n of g.npcs()) if (!n.dead && n.c.group.position.distanceToSquared(hp) < 35 * 35) { this.scare(n, hp); scared = true; }
    g.onWanted('shoot', scared ? { witnessed: true } : {});   // r16: main decides if police saw it
    if (hit) this.apply(hit, dir, w);
    return hit;
  }
  punch(from, fwd, w){
    const g = this.g; sfx.swing();
    // people in reach in front first (a cone, more forgiving than a ray)
    let best = null, bd = w.range;
    for (const n of g.npcs()) {
      if (n.dead) continue; const p = n.c.group.position;
      const dx = p.x - from.x, dz = p.z - from.z, d = Math.hypot(dx, dz);
      if (d < bd && (dx * fwd.x + dz * fwd.z) / (d || 1) > 0.55 && Math.abs(p.y - (from.y - 1.2)) < 1.2) { best = n; bd = d; }
    }
    if (best) {
      const pt = best.c.group.position.clone().add(new THREE.Vector3(0, 1.45, 0));
      g.fx.impact(pt, fwd.clone().negate(), 'blood'); sfx.punch();
      g.onWanted('punch');
      this.damageNPC(best, w.dmg, fwd); return true;
    }
    const hit = this.trace(from, fwd, w.range, 0);
    if (hit) { sfx.punch(0.7); this.apply(hit, fwd, w, true); return true; }
    return false;
  }
  trace(origin, dir, far, t0){
    const g = this.g, R = g.RAPIER;
    const o = _v.copy(origin).addScaledVector(dir, t0);
    let best = null;
    const ray = new R.Ray({ x: o.x, y: o.y, z: o.z }, { x: dir.x, y: dir.y, z: dir.z });
    const h = g.world.castRayAndGetNormal(ray, far - t0, true, R.QueryFilterFlags.EXCLUDE_SENSORS, undefined, g.playerCollider);
    if (h) {
      const t = t0 + h.timeOfImpact;
      best = { t, point: origin.clone().addScaledVector(dir, t), normal: new THREE.Vector3(h.normal.x, h.normal.y, h.normal.z),
        owner: this.owners.get(h.collider.handle) || { kind: 'world' }, collider: h.collider };
    }
    // people, traffic and street props have no colliders
    const objs = [];
    for (const n of g.npcs()) if (!n.dead) objs.push(n.c.group);
    if (g.traffic) for (const c of g.traffic.cars) if (!c.gone) objs.push(c.v.group);
    const mid = origin.clone().addScaledVector(dir, Math.min(far, best ? best.t : far) * 0.5);
    for (const im of g.breakables(mid.x, mid.z, Math.min(far, best ? best.t : far) * 0.5 + 20)) objs.push(im);
    rc.set(origin, dir); rc.near = t0; rc.far = best ? best.t : far;
    const hits = rc.intersectObjects(objs, true);
    for (const x of hits) {
      if (!x.object.visible) continue;
      let o2 = x.object, owner = null;
      while (o2 && !owner) { owner = o2.userData.owner || null; o2 = o2.parent; }
      if (!owner) continue;
      if (owner.kind === 'prop' && !owner.alive(x.instanceId)) continue;
      const n = x.face ? x.face.normal.clone().transformDirection(x.object.matrixWorld) : dir.clone().negate();
      if (n.dot(dir) > 0) n.negate();
      best = { t: x.distance, point: x.point.clone(), normal: n, owner, instanceId: x.instanceId, object: x.object };
      break;
    }
    return best;
  }
  apply(hit, dir, w, melee = false){
    const g = this.g, o = hit.owner, fx = g.fx;
    switch (o.kind) {
      case 'world':
        fx.impact(hit.point, hit.normal, 'dust'); sfx.hit('dust', 0.6);
        if (!melee) fx.hole(hit.point, hit.normal, null);
        break;
      case 'npc':
        fx.impact(hit.point, hit.normal, 'blood'); sfx.hit('blood');
        this.damageNPC(o.ref, w.dmg, dir); break;
      case 'traffic':
        fx.impact(hit.point, hit.normal, 'metal'); sfx.hit('metal');
        if (!melee) fx.hole(hit.point, hit.normal, o.ref.v.group);
        this.damageTraffic(o.ref, w.dmg * (melee ? 0.15 : 1)); break;
      case 'parked':
        fx.impact(hit.point, hit.normal, 'metal'); sfx.hit('metal');
        if (!melee) fx.hole(hit.point, hit.normal, o.ref.v.group);
        this.damageParked(o.ref, w.dmg * (melee ? 0.15 : 1)); break;
      case 'playercar': {
        fx.impact(hit.point, hit.normal, 'metal'); sfx.hit('metal');
        if (!melee) fx.hole(hit.point, hit.normal, g.player.car.visual.group);
        const b = g.player.car.body; b.applyImpulseAtPoint(scaled(dir, w.impulse), hit.point, true);
        const d = g.player.car.damage; d.health = Math.max(0, d.health - w.dmg * (melee ? 0.1 : 0.55));
        if (d.health <= 0 && !this.carBurnt) this.explodePlayerCar();
        break; }
      case 'playerscooter': {
        fx.impact(hit.point, hit.normal, 'metal'); sfx.hit('metal');
        g.player.scooter.body.applyImpulseAtPoint(scaled(dir, w.impulse), hit.point, true);
        this.scooterHp -= w.dmg * (melee ? 0.1 : 0.6);
        if (this.scooterHp <= 0 && !this.scooterBurnt) this.explodeScooter();
        break; }
      case 'debris': {
        const d = o.ref; fx.impact(hit.point, hit.normal, d.kind === 'scooter' ? 'metal' : 'dust'); sfx.hit(d.kind === 'scooter' ? 'metal' : 'dust');
        d.body.applyImpulseAtPoint(scaled(dir, w.impulse * (melee ? 1.4 : 1)), hit.point, true);
        if (d.kind === 'scooter' && !d.burnt) { d.hp -= w.dmg; if (d.hp <= 0) { d.burnt = true; this.burn(d.mesh); this.explode(d.mesh.position.clone(), 0.6); } }
        break; }
      case 'prop':
        fx.impact(hit.point, hit.normal, o.type(hit.instanceId) === 'scooter' ? 'metal' : 'dust'); sfx.hit('metal', 0.7);
        this.breakProp(hit.object, hit.instanceId, hit.point, scaled(dir, w.impulse * (melee ? 1.6 : 1.2)));
        break;
    }
  }
  // ---------------------------------------------------------------- people
  scare(n, from){
    n.flee = Math.max(n.flee || 0, 8);
    // run away from the danger along the sidewalk
    const p = n.c.group.position, f = new THREE.Vector3(0, 0, 1).applyQuaternion(n.c.group.quaternion);
    if ((p.x - from.x) * f.x + (p.z - from.z) * f.z < 0) n.dir = -n.dir;
  }
  damageNPC(n, dmg, dir){
    if (n.dead) return;
    n.hp = (n.hp ?? COMBAT.npcHp) - dmg;
    n.c.setState('hit');
    if (n.hp <= 0) {
      n.dead = true; n.deadT = 0;
      // turn to face where the hit came from, then fall backwards
      n.c.group.rotation.y = Math.atan2(-dir.x, -dir.z);
      this.g.onWanted('kill');
      for (const m of this.g.npcs()) if (m !== n && !m.dead && m.c.group.position.distanceTo(n.c.group.position) < 40) this.scare(m, n.c.group.position);
    }
  }
  // ---------------------------------------------------------------- cars
  damageTraffic(car, dmg){
    if (car.dead) return;
    car.hp = (car.hp ?? COMBAT.carHp) - dmg;
    car.panic = 7;   // the driver floors it
    if (car.hp <= 0) this.pending.push({ t: 0.05, f: () => this.explodeTraffic(car) });
  }
  explodeTraffic(car){
    if (car.dead) return;
    car.dead = true; car.deadT = 0; car.speed = 0; car.pop = { y: 0, vy: 5.5, rx: (Math.random() - 0.5) * 0.5 };
    this.burn(car.v.group);
    this.explode(car.v.group.position.clone().add(new THREE.Vector3(0, 0.8, 0)), 1);
    this.g.onWanted('explodeCar');
  }
  damageParked(e, dmg){
    if (e.burnt) return;
    e.hp = (e.hp ?? (e.kind === 'scooter' ? COMBAT.scooterHp : COMBAT.carHp)) - dmg;
    if (e.hp <= 0) this.pending.push({ t: 0.05, f: () => {
      if (e.burnt) return; e.burnt = true; this.burn(e.v.group);
      this.explode(e.v.group.position.clone().add(new THREE.Vector3(0, 0.8, 0)), e.kind === 'scooter' ? 0.6 : 1);
    } });
  }
  explodePlayerCar(){
    const c = this.g.player.car; this.carBurnt = true; c.damage.health = 0;
    this.burn(c.visual.group);
    const t = c.body.translation();
    c.body.applyImpulse({ x: 0, y: c.body.mass() * 6, z: 0 }, true);
    c.body.applyTorqueImpulse({ x: c.body.mass() * 1.5 * (Math.random() - 0.5), y: 0, z: c.body.mass() * 1.5 * (Math.random() - 0.5) }, true);
    this.explode(new THREE.Vector3(t.x, t.y + 0.4, t.z), 1, c.body);
    if (this.g.onPlayerVehicleExploded) this.g.onPlayerVehicleExploded('car');
  }
  explodeScooter(){
    const s = this.g.player.scooter; this.scooterBurnt = true;
    this.burn(s.visual.group);
    const t = s.body.translation();
    s.body.applyImpulse({ x: 0, y: s.body.mass() * 5, z: 0 }, true);
    this.explode(new THREE.Vector3(t.x, t.y, t.z), 0.6, s.body);
    if (this.g.onPlayerVehicleExploded) this.g.onPlayerVehicleExploded('scooter');
  }
  repairPlayer(kind){
    const p = this.g.player;
    if (kind === 'car') { this.carBurnt = false; unburn(p.car.visual.group); }
    else { this.scooterBurnt = false; this.scooterHp = COMBAT.scooterHp; unburn(p.scooter.visual.group); }
  }
  // char everything: dark, matte, glass gone
  burn(obj){ burnObject(obj); }
  // ---------------------------------------------------------------- explosions
  explode(pos, scale = 1, skipBody = null){
    const g = this.g, R = COMBAT.explodeRadius * scale;
    g.fx.explosion(pos, scale);
    const hp = g.heroPos(), dh = hp.distanceTo(pos);
    sfx.explosion(Math.max(0.25, 1 - dh / 120));
    g.onWanted('explosion');
    const push = (b, k = 1) => {
      if (!b || b === skipBody || !b.isEnabled() || !b.isDynamic()) return;
      const t = b.translation(), d = Math.hypot(t.x - pos.x, t.y - pos.y, t.z - pos.z);
      if (d > R) return;
      const f = (1 - d / R) * 9 * k * b.mass(), dx = (t.x - pos.x) / (d || 1), dz = (t.z - pos.z) / (d || 1);
      b.applyImpulse({ x: dx * f, y: f * 0.9, z: dz * f }, true);
      b.applyTorqueImpulse({ x: (Math.random() - 0.5) * f * 0.3, y: (Math.random() - 0.5) * f * 0.2, z: (Math.random() - 0.5) * f * 0.3 }, true);
    };
    push(g.player.car.body, 0.8); push(g.player.scooter.body);
    for (const d of this.debris) push(d.body, 1.3);
    // the player's own vehicles catch it too
    const cb = g.player.car.body.translation();
    if (Math.hypot(cb.x - pos.x, cb.z - pos.z) < R * 0.7 && !this.carBurnt && g.player.car.body !== skipBody) {
      const dmg = 120 * (1 - Math.hypot(cb.x - pos.x, cb.z - pos.z) / (R * 0.7));
      g.player.car.damage.health = Math.max(0, g.player.car.damage.health - dmg);
      if (g.player.car.damage.health <= 0) this.pending.push({ t: 0.35, f: () => { if (!this.carBurnt) this.explodePlayerCar(); } });
    }
    for (const n of g.npcs()) {
      if (n.dead) continue; const p = n.c.group.position, d = p.distanceTo(pos);
      if (d < R * 0.8) this.damageNPC(n, 200, _w.copy(p).sub(pos).setY(0).normalize().clone());
      else if (d < 60) this.scare(n, pos);
    }
    if (g.traffic) for (const c of g.traffic.cars) {
      if (c.dead || c.gone) continue; const d = c.v.group.position.distanceTo(pos);
      if (d < R * 0.75) this.pending.push({ t: 0.3 + Math.random() * 0.4, f: () => this.damageTraffic(c, 150 * (1 - d / R)) });
    }
    for (const e of g.parked()) {
      if (e.burnt) continue; const d = e.v.group.position.distanceTo(pos);
      if (d < R * 0.75) this.pending.push({ t: 0.3 + Math.random() * 0.4, f: () => this.damageParked(e, 150 * (1 - d / R)) });
    }
    // street props in the blast come loose and fly
    for (const im of g.breakables(pos.x, pos.z, R)) {
      const own = im.userData.owner;
      for (let i = 0; i < im.count; i++) {
        if (!own.alive(i)) continue;
        im.getMatrixAt(i, _m); _s.setFromMatrixPosition(_m);
        const d = _s.distanceTo(pos); if (d > R * 0.8) continue;
        this.breakProp(im, i, _s.clone(), null, (1 - d / R) * 10, pos);
      }
    }
    if (dh < R * 0.6 && g.onPlayerBlast) g.onPlayerBlast(pos, 1 - dh / (R * 0.6));
  }
  // ---------------------------------------------------------------- street props
  // turn one instance of a street-prop InstancedMesh into a physics body
  breakProp(im, id, point, impulse, blastDv = 0, blastPos = null){
    const g = this.g, R = g.RAPIER, own = im.userData.owner;
    if (!own.alive(id)) return null;
    const kind = own.type(id);
    im.getMatrixAt(id, _m); _m.decompose(_s, _q, _w);
    const scale = _w.clone(), pos0 = _s.clone(), rot = _q.clone();
    // hide the instance (zero scale) and remember it so a reloaded chunk keeps it gone
    own.kill(id); im.setMatrixAt(id, _m.makeScale(0, 0, 0)); im.instanceMatrix.needsUpdate = true;
    if (kind === 'tree') return null;
    if (kind === 'hydrant') g.fx.spray(pos0.clone().add(new THREE.Vector3(0, 0.55, 0)));
    // the knocked-over prop: same geometry and material, one instance
    const geo = im.geometry; if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox, c = bb.getCenter(new THREE.Vector3()), size = bb.getSize(new THREE.Vector3());
    const mesh = new THREE.InstancedMesh(geo, im.material, 1);
    mesh.setMatrixAt(0, new THREE.Matrix4().compose(c.clone().multiply(scale).negate(), new THREE.Quaternion(), scale));
    if (im.instanceColor) { const col = new THREE.Color(); im.getColorAt(id, col); mesh.setColorAt(0, col); }
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.frustumCulled = false;
    const ctr = c.clone().multiply(scale).applyQuaternion(rot).add(pos0);
    mesh.position.copy(ctr); mesh.quaternion.copy(rot); g.scene.add(mesh);
    const he = size.clone().multiply(scale).multiplyScalar(0.5);
    const body = g.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(ctr.x, ctr.y + 0.02, ctr.z)
      .setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w }).setLinearDamping(0.15).setAngularDamping(0.4).setCcdEnabled(true));
    const dens = COMBAT.propDensity[kind] || 200;
    const col = g.world.createCollider(R.ColliderDesc.cuboid(Math.max(0.05, he.x), Math.max(0.05, he.y), Math.max(0.05, he.z)).setDensity(dens).setFriction(0.7).setRestitution(0.15), body);
    if (impulse && impulse.lengthSq() > 0) body.applyImpulseAtPoint({ x: impulse.x, y: impulse.y + impulse.length() * 0.15, z: impulse.z }, { x: point.x, y: point.y, z: point.z }, true);
    if (blastDv > 0 && blastPos) {
      const d = ctr.clone().sub(blastPos).setY(0).normalize(), m = body.mass();
      body.applyImpulse({ x: d.x * blastDv * m, y: blastDv * 0.9 * m, z: d.z * blastDv * m }, true);
      body.applyTorqueImpulse({ x: (Math.random() - 0.5) * m * 2, y: 0, z: (Math.random() - 0.5) * m * 2 }, true);
    }
    const d = { kind, mesh, body, collider: col, t: 0, hp: COMBAT.scooterHp, burnt: false };
    this.register(col, { kind: 'debris', ref: d });
    this.debris.push(d);
    while (this.debris.length > COMBAT.propMax) this.removeDebris(this.debris[0]);
    return d;
  }
  removeDebris(d){
    const i = this.debris.indexOf(d); if (i >= 0) this.debris.splice(i, 1);
    this.unregister(d.collider); this.g.world.removeRigidBody(d.body);
    this.g.scene.remove(d.mesh); d.mesh.dispose();
  }
  // ---------------------------------------------------------------- per frame
  update(dt, focus){
    for (let i = this.pending.length - 1; i >= 0; i--) { const p = this.pending[i]; p.t -= dt; if (p.t <= 0) { this.pending.splice(i, 1); p.f(); } }
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i], t = d.body.translation(), r = d.body.rotation();
      d.mesh.position.set(t.x, t.y, t.z); d.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      d.t += dt;
      if (d.burnt) this.g.fx.fire(d.mesh.position, dt, 8);
      if (t.y < -30 || Math.hypot(t.x - focus.x, t.z - focus.z) > 600) this.removeDebris(d);
    }
    // burning wrecks
    if (this.g.traffic) for (const c of this.g.traffic.cars) if (c.dead && c.deadT < 20) this.g.fx.fire(c.v.group.position, dt, 14);
    for (const e of this.g.parked()) if (e.burnt) { e.burnT = (e.burnT || 0) + dt; if (e.burnT < 20) this.g.fx.fire(e.v.group.position, dt, 12); }
    const pc = this.g.player.car;
    if (this.carBurnt) { this.carBurnT = (this.carBurnT || 0) + dt; if (this.carBurnT < 20) this.g.fx.fire(pc.visual.group.position, dt, 14); } else this.carBurnT = 0;
  }
}
function scaled(dir, k){ return new THREE.Vector3(dir.x * k, dir.y * k, dir.z * k); }
export function burnObject(obj){
  obj.traverse(o => {
    if (!o.isMesh || !o.material || o.userData.burnt || o.userData.isHole) return;
    if (o.material.map === undefined && o.material.isSpriteMaterial) return;
    o.userData.burnt = true; o.userData.unburnt = o.material;
    const glassy = o.material.transparent && (o.material.opacity ?? 1) < 0.9;
    if (glassy) { o.visible = false; o.userData.wasVisible = true; return; }
    const m = new THREE.MeshStandardMaterial({ color: 0x1b1a19, roughness: 1, metalness: 0.1, map: o.material.map || null });
    if (m.map) m.color.set(0x2a2725);
    o.material = m;
  });
}
export function unburnObject(obj){
  obj.traverse(o => {
    if (!o.userData.burnt) return;
    o.material = o.userData.unburnt; o.userData.burnt = false;
    if (o.userData.wasVisible) { o.visible = true; o.userData.wasVisible = false; }
  });
}
function unburn(obj){ unburnObject(obj); }
