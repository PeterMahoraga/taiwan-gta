import * as THREE from 'three';
import { Aircraft } from './flight.js';
import { Airport, buildCityPad } from './airport.js';
import { Airliners } from './airliners.js';
import { airlinerModel, heliModel, jetModel } from './aircraftModels.js';
import { AIRPORT, AIRLINER, CCK, cckJetPoses } from './config/aviation.js';
import { burnObject, unburnObject } from './combat.js';
// Airport, AI airliners and the player's aircraft in the running game:
// drawing, Rapier bodies, getting in and out, the flying camera, the crash
// fire and smoke, and the map markers. The flight physics is src/flight.js.
//
// Player aircraft: a helicopter on the NTUT campus pad near the start, a
// helicopter on a Songshan helipad and a fighter on the Songshan north apron.
// At Ching Chuan Kang air base (清泉崗) five fighters on the C apron stands and
// a helicopter on its helipad; they wait hidden until the player comes near
// and the island ground there has loaded, then sit on that ground.
// Airliners: walking up to one parked at a Songshan stand and pressing E
// takes it out of the AI cycle; the player flies it as kind 'liner' (one
// craft kept hidden for that). Left behind and far away, it goes back to the
// AI: parked again at its stand, or flown in later as a new arrival.

const OFF = { heli: 1.32, jet: 1.95, liner: 3.05 };      // physics centre above the skids / wheels (src/flight.js)
const REACH = { heli: 6.5, jet: 8.5, liner: 17 };      // how close the walker must be to get in (from the centre)
const STEP = 1 / 60;
const HP = { heli: 120, jet: 160, liner: 320 };   // damage from the fighter's weapons before it is wrecked
const _v = new THREE.Vector3(), _w = new THREE.Vector3();

export class Aviation {
  constructor(scene, RAPIER, world){
    this.scene = scene; this.R = RAPIER; this.world = world;
    this.airport = new Airport();
    scene.add(this.airport.build()); this.airport.addColliders(RAPIER, world);
    buildCityPad(scene);
    { const pd = AIRPORT.cityPad;   // the pad's top is 0.2 m up
      world.createCollider(RAPIER.ColliderDesc.cylinder(0.1, 11).setTranslation(pd.x, 0.1, pd.z)); }
    this.owners = new Map();   // collider handle -> { kind: 'craft', c } | { kind: 'airliner', pl } (for the fighter's weapons)
    this.airliners = new Airliners(this.airport, { model: airlinerModel, RAPIER, world,
      groundAt: (x, z) => this.ground ? this.ground.height(x, z) : 0 });
    for(const pl of this.airliners.planes) if(pl.body) for(let i = 0; i < pl.body.numColliders(); i++) this.owners.set(pl.body.collider(i).handle, { kind: 'airliner', pl });
    this.airliners.addTo(scene);
    const sp = this.airport.spawnPoses();
    this.craft = [];
    this.add('heli', AIRPORT.cityPad.x, AIRPORT.cityPad.z, Math.PI, 0.2);
    this.add('heli', sp.heli[1].x, sp.heli[1].z, sp.heli[1].yaw);
    this.add('jet', sp.jet[0].x, sp.jet[0].z, sp.jet[0].yaw);
    for(const p of cckJetPoses()) this.add('jet', p.x, p.z, p.yaw, 0, true).base = CCK.name;
    this.add('heli', CCK.heli.x, CCK.heli.z, CCK.heli.yaw, 0, true).base = CCK.name;
    this.liner = this.add('liner', 0, 0, 0, 0, true); this.liner.hidden = true; this.liner.pending = false;
    this.ground = null;     // { ready(x, z), height(x, z) }: the island ground, set by main.js
    this.flying = null; this.fires = []; this.booms = []; this.blasts = [];
    this.cam = { yaw: 0, off: null };
    this.mapInfo = this.airport.mapInfo();
  }
  add(kind, x, z, yaw, y0 = 0, pending = false){
    const R = this.R, w = this.world;
    const obj = kind === 'heli' ? heliModel() : kind === 'liner' ? airlinerModel() : jetModel();
    obj.traverse(o => { if(o.isMesh){ o.castShadow = true; o.receiveShadow = true; } });
    this.scene.add(obj);
    const body = w.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(x, OFF[kind] + y0, z));
    const box = (hx, hy, hz, cx, cy, cz) => w.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz), body);
    if(kind === 'heli'){ box(1.0, 0.95, 2.3, 0, 0.15, 0.4); box(0.3, 0.35, 2.4, 0, 0.6, -4.4); }
    else if(kind === 'liner'){ box(2.1, 2.1, 21.5, 0, 0, 0); box(17.5, 0.4, 3.6, 0, -1.15, -2.5); box(0.3, 3.8, 3.4, 0, 5.35, -17.8); box(6.5, 0.3, 2.2, 0, 0.35, -18.5); }
    else { box(1.0, 0.95, 7.4, 0, 0.05, 0.2); box(4.7, 0.15, 2.2, 0, -0.1, -1.4); box(0.12, 1.4, 1.5, 0, 1.9, -5.7); }
    const c = { kind, obj, body, spawn: { x, y: OFF[kind] + y0, z, yaw }, rested: true, crashT: 0, fire: null, hp: HP[kind] };
    for(let i = 0; i < body.numColliders(); i++) this.owners.set(body.collider(i).handle, { kind: 'craft', c });
    c.a = new Aircraft(kind, x, OFF[kind] + y0, z, yaw);
    c.env = this.env(body, kind === 'liner' ? () => c.ai && c.ai.body : null);
    if(pending){ c.pending = true; obj.visible = false; body.setEnabled(false); }
    this.craft.push(c); this.sync(c, 0);
    return c;
  }
  // the world as src/flight.js asks it, leaving out the aircraft's own body
  // skip(): another body to leave out (the borrowed AI airliner's, until it has moved away)
  env(body, skip = null){
    const R = this.R, w = this.world, flags = R.QueryFilterFlags.EXCLUDE_SENSORS;
    const ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }), rot = { x: 0, y: 0, z: 0, w: 1 }, balls = new Map();
    const pred = () => { const sb = skip && skip(); return sb ? (col => col.parent() !== sb) : undefined; };
    return {
      ray(x, y, z, len){ ray.origin = { x, y, z }; const h = w.castRay(ray, len, true, flags, undefined, undefined, body, pred()); return h ? h.timeOfImpact : null; },
      hit(sph){
        const p = pred();
        for(const [x, y, z, r] of sph){
          let b = balls.get(r); if(!b){ b = new R.Ball(r); balls.set(r, b); }
          if(w.intersectionWithShape({ x, y, z }, rot, b, flags, undefined, undefined, body, p)) return true;
        }
        return false;
      },
    };
  }
  reset(c){
    c.a = new Aircraft(c.kind, c.spawn.x, c.spawn.y, c.spawn.z, c.spawn.yaw);
    c.rested = true; c.crashT = 0; c.hp = HP[c.kind]; if(c.fire){ c.fire.life = 0; c.fire = null; }
    c.body.setTranslation({ x: c.spawn.x, y: c.spawn.y, z: c.spawn.z }, true);
    c.body.setRotation({ x: 0, y: Math.sin(c.spawn.yaw / 2), z: 0, w: Math.cos(c.spawn.yaw / 2) }, true);
  }
  // the nearest aircraft the walker can get into, or null
  nearest(x, y, z){
    let best = null, bd = 1e9;
    for(const c of this.craft){
      if(c.a.crashed || c.pending || c.hidden) continue;
      const d = Math.hypot(c.a.p.x - x, c.a.p.z - z);
      if(d < REACH[c.kind] && Math.abs(c.a.p.y - y) < 4 && d < bd){ bd = d; best = c; }
    }
    // an airliner parked at its stand (only while the player's own liner is free)
    if(this.liner.hidden && !this.flying) for(const pl of this.airliners.planes){
      if(pl.phase !== 'parked') continue;
      const d = Math.hypot(pl.pos.x - x, pl.pos.z - z);
      if(d < REACH.liner && Math.abs(pl.pos.y + OFF.liner - y) < 5 && d < bd){ bd = d; best = { kind: 'liner', ai: pl }; }
    }
    return best;
  }
  enter(c){
    if(c.ai) c = this.borrow(c.ai);
    this.flying = c; c.a.engine = true; c.rested = false;
    const f = _v.set(0, 0, 1).applyQuaternion(c.a.q); this.cam.yaw = Math.atan2(f.x, f.z); this.cam.off = null;
  }
  // take a parked AI airliner over: the player's liner appears in its place;
  // the AI plane waits 'away' and keeps its stand until the liner leaves it
  borrow(pl){
    const c = this.liner, yaw = pl.yaw;
    c.spawn = { x: pl.pos.x, y: pl.pos.y + OFF.liner, z: pl.pos.z, yaw };
    c.ai = pl; c.hidden = false; c.body.setEnabled(true); c.obj.visible = true;
    pl.phase = 'away'; pl.visible = false; pl.timer = 1e9; pl.borrowed = true;
    if(this.airliners.token === pl) this.airliners.token = null;
    this.reset(c); this.sync(c, 0);
    return c;
  }
  // the liner left far behind: back to the AI cycle
  giveBack(){
    const c = this.liner, pl = c.ai; if(!pl) return;
    const atStand = !c.a.crashed && Math.hypot(c.a.p.x - c.spawn.x, c.a.p.z - c.spawn.z) < 30 && pl.stand >= 0;
    pl.borrowed = false;
    if(atStand) this.airliners.park(pl, pl.stand, 30 + Math.random() * 60);
    else { pl.stand = -1; pl.phase = 'away'; pl.visible = false; pl.timer = 20 + Math.random() * 40; }
    if(c.fire){ c.fire.life = 0; c.fire = null; }
    c.ai = null; c.hidden = true; c.body.setEnabled(false); c.obj.visible = false;
    c.a = new Aircraft('liner', 0, -800, 0, 0); c.rested = true;
    c.body.setTranslation({ x: 0, y: -800, z: 0 }, true);
  }
  // may the pilot get out now?
  canExit(){ const a = this.flying && this.flying.a; return !!a && (a.parked || (a.crashed && a.contacts > 0 && a.speed < 0.8)); }
  // leave the aircraft: returns where the walker stands {x, y (feet), z}
  exit(){
    const c = this.flying; if(!c) return null;
    this.flying = null; c.a.engine = false;
    const a = c.a, side = _v.set(c.kind === 'heli' ? 2.6 : c.kind === 'liner' ? 4.5 : 3.4, 0, c.kind === 'heli' ? 0.6 : c.kind === 'liner' ? 12 : 1.5).applyQuaternion(a.q);
    const x = a.p.x + side.x, z = a.p.z + side.z, top = a.p.y + 3;
    const d = c.env.ray(x, top, z, 80);
    return { x, y: d === null ? 0 : Math.max(0, top - d), z };
  }

  // one frame: airliners, the flown aircraft (stepped at 1/60 s), wrecks
  // coming to rest, respawns far from the player, fire and smoke
  update(dt, input, focus){
    const ev = [];
    this.airliners.update(dt); this.airlinerEvents();
    for(const c of this.craft){
      if(c.pending){ this.settle(c, focus); continue; }
      if(c.hidden) continue;
      const a = c.a, flown = c === this.flying;
      // the borrowed airliner has left its stand: the stand is free for the AI again
      if(c.kind === 'liner' && c.ai && c.ai.stand >= 0 && Math.hypot(a.p.x - c.spawn.x, a.p.z - c.spawn.z) > 30) c.ai.stand = -1;
      const far = Math.hypot(a.p.x - focus.x, a.p.z - focus.z);
      const busy = flown || (!c.rested && far < 500);
      if(busy){
        const n = Math.max(1, Math.ceil(dt / STEP - 1e-6)), h = dt / n;
        for(let i = 0; i < n; i++){
          const wasCrashed = a.crashed;
          a.step(h, flown ? (i === 0 ? input : { ...input, gear: false }) : {}, c.env);
          if(a.crashed && !wasCrashed){ ev.push({ type: 'crash', craft: c, reason: a.crashReason }); this.boom(a.p); c.fire = this.fire(c); }
        }
        if(a.crashed) c.crashT += dt;
        if(!flown && (a.parked || (a.crashed && a.contacts > 0 && a.speed < 0.3))) c.rested = true;
        c.body.setNextKinematicTranslation({ x: a.p.x, y: a.p.y, z: a.p.z });
        c.body.setNextKinematicRotation({ x: a.q.x, y: a.q.y, z: a.q.z, w: a.q.w });
      }
      // GTA style: a wreck, or an aircraft left far from its spot, comes back
      // to its spot once the player is well away from both
      if(!flown){
        const spawnFar = Math.hypot(c.spawn.x - focus.x, c.spawn.z - focus.z);
        const moved = Math.hypot(a.p.x - c.spawn.x, a.p.z - c.spawn.z) > 30 || a.crashed;
        if(c.kind === 'liner'){ if(far > 450 && spawnFar > 450){ this.giveBack(); continue; } }
        else if(moved && far > 450 && spawnFar > 450) this.reset(c);
        else if(!busy && a.rpm > 0) c.a.rpm = Math.max(0, a.rpm - dt * 0.2);   // rotor running down after landing
      }
      this.sync(c, dt);
    }
    this.updateFx(dt);
    return ev;
  }
  // a waiting aircraft goes on the ground once the player is near and the
  // ground collider under it is there (ray down from above the island height)
  settle(c, focus){
    const g = this.ground, sx = c.spawn.x, sz = c.spawn.z;
    if(!g || Math.hypot(sx - focus.x, sz - focus.z) > CCK.spawnNear || !g.ready(sx, sz)) return false;
    const top = g.height(sx, sz) + 60, d = c.env.ray(sx, top, sz, 140);
    if(d === null) return false;
    c.spawn.y = OFF[c.kind] + top - d;
    c.pending = false; c.body.setEnabled(true); c.obj.visible = true;
    this.reset(c); this.sync(c, 0);
    return true;
  }
  sync(c, dt){
    const a = c.a, o = c.obj;
    o.quaternion.copy(a.q);
    o.position.copy(a.p).sub(_v.set(0, OFF[c.kind], 0).applyQuaternion(a.q));
    const u = o.userData;
    if(c.kind === 'heli'){
      u.rotor.rotation.y += a.rpm * dt * 38; u.tail.rotation.x += a.rpm * dt * 70;
      u.blur.material.opacity = THREE.MathUtils.clamp((a.rpm - 0.35) * 0.55, 0, 0.32);
      u.rotor.visible = a.rpm < 0.85;
    } else if(c.kind === 'liner'){
      if(u.gear) u.gear.visible = a.gear > 0.5;
    } else {
      u.gear.visible = a.gear > 0.5;
      const ab = THREE.MathUtils.clamp((a.throttle - 0.7) / 0.3, 0, 1) * (a.crashed ? 0 : 1);
      u.flame.material.opacity = ab * (0.65 + 0.2 * Math.sin(performance.now() * 0.05));
      u.flame.scale.set(1, 0.5 + ab, 1);
    }
  }

  // ---- hits from the fighter's cannon and missiles -----------------------------------
  ownerOf(collider){ return collider ? this.owners.get(collider.handle) || null : null; }
  // dmg to an aircraft (owner from ownerOf); true when that hit destroyed it
  damage(o, dmg){
    if(o.kind === 'airliner') return this.airliners.hit(o.pl, dmg);
    const c = o.c; if(c.hidden || c.pending || c.a.crashed || c === this.flying) return false;
    c.hp -= dmg; if(c.hp > 0) return false;
    c.a.wreck('被擊毀'); c.rested = false; this.boom(c.a.p); c.fire = this.fire(c);
    this.blasts.push({ pos: c.a.p.clone(), scale: c.kind === 'heli' ? 1.4 : 1.8 });
    return true;
  }
  // what happened to the AI airliners this frame (falling, blowing up, cleared away)
  airlinerEvents(){
    for(const e of this.airliners.events){
      const pl = e.pl;
      if(e.type === 'down'){ this.boom(pl.pos); pl.burner = { a: { p: pl.pos }, fire: null }; pl.burner.fire = this.fire(pl.burner, AIRLINER.wreckTime + 60); burnObject(pl.obj); }
      else if(e.type === 'boom'){
        this.boom(pl.pos); this.blasts.push({ pos: pl.pos.clone(), scale: 3 });
        if(!pl.burner){ pl.burner = { a: { p: pl.pos }, fire: null }; pl.burner.fire = this.fire(pl.burner, AIRLINER.wreckTime); }
        if(pl.obj) burnObject(pl.obj);
      } else if(e.type === 'cleared'){
        if(pl.burner){ if(pl.burner.fire) pl.burner.fire.life = 0; pl.burner.fire = null; pl.burner = null; }
        if(pl.obj) unburnObject(pl.obj);
      }
    }
    this.airliners.events.length = 0;
  }
  // ---- crash fire and smoke ----------------------------------------------------
  boom(p){
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.4, 0.4), transparent: true, opacity: 1, depthWrite: false }));
    m.position.copy(p); this.scene.add(m); this.booms.push({ m, t: 0 });
  }
  fire(c, life = 40){
    const g = new THREE.Group(); this.scene.add(g);
    const flame = new THREE.Mesh(new THREE.ConeGeometry(1.1, 3, 10, 1, true), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 1.1, 0.3), transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }));
    g.add(flame);
    const smokeMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 1, transparent: true, opacity: 0.5, depthWrite: false });
    const puffs = [];
    for(let i = 0; i < 14; i++){ const s = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), smokeMat.clone()); s.userData.t = i / 14 * 4; g.add(s); puffs.push(s); }
    const f = { c, g, flame, puffs, life }; this.fires.push(f); return f;
  }
  updateFx(dt){
    for(let i = this.booms.length - 1; i >= 0; i--){
      const b = this.booms[i]; b.t += dt; const k = b.t / 0.9;
      b.m.scale.setScalar(1 + 15 * Math.sqrt(Math.min(1, k))); b.m.material.opacity = Math.max(0, 1 - k);
      if(k >= 1){ this.scene.remove(b.m); b.m.geometry.dispose(); b.m.material.dispose(); this.booms.splice(i, 1); }
    }
    for(let i = this.fires.length - 1; i >= 0; i--){
      const f = this.fires[i]; f.life -= dt;
      if(f.life <= 0 || f.c.fire !== f){
        this.scene.remove(f.g); f.g.traverse(o => { if(o.isMesh){ o.geometry.dispose(); o.material.dispose(); } });
        this.fires.splice(i, 1); continue;
      }
      const p = f.c.a.p; f.g.position.set(p.x, p.y - 0.4, p.z);
      const fl = 0.85 + 0.25 * Math.sin(performance.now() * 0.03 + i);
      f.flame.scale.set(fl, fl * (f.life > 8 ? 1 : f.life / 8), fl); f.flame.position.y = 1.2;
      for(const s of f.puffs){
        s.userData.t = (s.userData.t + dt) % 4; const t = s.userData.t;
        s.position.set(Math.sin(t * 1.7 + s.id) * t * 0.6, 1.5 + t * 3.2, Math.cos(t * 1.3 + s.id) * t * 0.6);
        s.scale.setScalar(0.8 + t * 1.1); s.material.opacity = 0.55 * (1 - t / 4) * Math.min(1, f.life / 8);
      }
    }
  }

  // ---- chase camera for the flown aircraft ----------------------------------------
  // look: { yaw, pitch } offsets from the mouse; cast(o, d, len) -> distance or null
  camera(camera, dt, look, cast){
    const c = this.flying, a = c.a;
    const f = _v.set(0, 0, 1).applyQuaternion(a.q);
    const hdg = Math.atan2(f.x, f.z);
    let d = hdg - this.cam.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
    const liner = c.kind === 'liner', jet = c.kind !== 'heli';
    this.cam.yaw += d * Math.min(1, dt * (liner ? 2 : jet ? 4 : 2.5));
    const sp = a.speed;
    const dist = liner ? 58 + Math.min(20, sp * 0.08) : jet ? 22 + Math.min(14, sp * 0.06) : 14 + Math.min(8, sp * 0.08);
    const climb = jet ? Math.asin(THREE.MathUtils.clamp(f.y, -1, 1)) : 0;
    const el = THREE.MathUtils.clamp(0.2 - climb * 0.75 + look.pitch, -0.5, 1.3);
    const yaw = this.cam.yaw + Math.PI + look.yaw;
    const target = new THREE.Vector3(a.p.x, a.p.y + (liner ? 5 : jet ? 2.2 : 1.6), a.p.z);
    const want = _w.set(Math.sin(yaw) * Math.cos(el), Math.sin(el), Math.cos(yaw) * Math.cos(el)).multiplyScalar(dist);
    if(!this.cam.off) this.cam.off = want.clone(); else this.cam.off.lerp(want, Math.min(1, dt * 6));
    const off = this.cam.off.clone(), len = off.length(), dir = off.clone().divideScalar(len);
    const hit = cast(target, dir, len);
    const L = hit !== null && hit < len - 0.4 ? Math.max(2.5, hit - 0.4) : len;
    camera.position.copy(target).addScaledVector(dir, L);
    camera.lookAt(target);
    return target;
  }

  // ---- HUD and maps -------------------------------------------------------------
  hud(){
    const c = this.flying; if(!c) return '';
    const a = c.a, kmh = Math.round(a.speed * 3.6), alt = Math.round(a.agl >= 399 ? a.p.y : a.agl);
    const small = s => '<br><span style="font-size:14px">' + s + '</span>';
    if(a.crashed) return '墜毀！' + small(a.crashReason || '');
    if(c.kind === 'heli')
      return kmh + ' km/h' + small('高度 ' + alt + ' m・爬升 ' + a.v.y.toFixed(1) + ' m/s・旋翼 ' + Math.round(a.rpm * 100) + '%')
        + small((a.contacts >= 3 ? '地面：W/S 前進/倒退　A/D 左右轉頭　空白鍵 起飛' : 'W/S 前進後退　A/D 轉向　空白鍵 上升　Shift 下降') + (a.parked ? '　E 下機' : ''));
    // r17: the hint line follows where the plane is -- ground taxi keys
    // (steer / brake / reverse) on the wheels, flight keys in the air
    const ground = a.contacts > 0;
    return kmh + ' km/h' + small('高度 ' + alt + ' m・油門 ' + Math.round(a.throttle * 100) + '%・起落架 ' + (a.gear > 0.99 ? '放下' : a.gear < 0.01 ? '收起' : '收放中') + (a.pushing ? '・倒退中' : ''))
      + (a.stalled ? '<br><span style="font-size:18px;color:#ff5a4a">失速！機頭往下（W）加速</span>' : '')
      + (a.scraping ? '<br><span style="font-size:18px;color:#ffb03a">機腹擦地！放下起落架（G）</span>' : '')
      + small(ground
        ? '地面：空白鍵 加速前進　Shift 煞車（停住後按住不放＝倒退）　A/D 左右轉向　S 拉機頭起飛' + (a.parked ? '　E 下機' : '')
        : '空中：W/S 機頭下/上　A/D 滾轉（放開自動回正）　Q/E 方向舵轉頭　空白鍵/Shift 油門　G 起落架');
  }
  // what the maps draw: the airliners and the waiting aircraft
  live(){
    return { airliners: this.airliners.markers(),
      aircraft: this.craft.filter(c => c !== this.flying && !c.a.crashed && !c.hidden).map(c => ({ kind: c.kind, x: c.a.p.x, z: c.a.p.z })) };
  }
}
