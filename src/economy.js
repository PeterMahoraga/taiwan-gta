import * as THREE from 'three';
import { ECONOMY, SPRAY_SHOPS, clamp, taxiFare, missionReward, sprayCost, legTimer } from './config/economy.js';
import { buildCharacter, NPC_STYLES } from './character.js';
import { trafficCar } from './traffic.js';
import { signMesh } from './airport.js';   // canvas sign, as in poiInteriors

// Gameplay economy + SA-style side activities. Money used to only ever be
// spent (the repair button); this module is how it is earned and how
// wanted stars are cleared without outrunning the police:
//
//   taxi        get in a taxi -> passenger marker -> stop to board ->
//               destination marker -> fare (distance + tip + streak)
//   ambulance   mission key in an ambulance: patient -> hospital leg
//   fire        mission key in a fire truck: stop by the burning car and
//               hold position while it is put out
//   vigilante   mission key in a police car: ram the fleeing suspect car
//               until it stops
//   spray shop  drive into a Pay 'n' Spray bay (Taipei/Taichung/Kaohsiung):
//               pay, stars cleared, car repaired, per-shop cooldown
//   pickups     money / health / armour / police bribe (one star) / weapon
//               ammo, kept in a ring round the player wherever they go
//
// Ownership: main holds money/wanted/health/armour. update() only RETURNS
// events ({type:'money',delta}, {type:'wanted',set:0}, {type:'toast',...},
// see applyEconomyEvents below for the reference applier); it never writes
// into the snapshot it is handed. All visuals are procedural (boxes,
// cylinders, sprites, the code-built character) - no external assets.
//
//   const economy = new Economy(scene, {
//     groundAt: (x, z) => y,                 // terrain height
//     roadPoint: (x, z) => ({x, z, yaw}|null), // snap a point onto a road
//     random: Math.random,                    // injectable for tests
//     onEvent: ev => {},                      // optional, same events as returned
//   });
//   const events = economy.update(dt, {
//     x, z, speed,                 // player focus + |speed| m/s
//     inVehicle, vehicleType,      // 'taxi'|'ambulance'|'fire'|'police'|...
//     money, wanted, health, armor, carHealth,
//     missionKey,                  // held state; economy edge-detects
//     busy,                        // flying / on a train: missions+pickups pause
//   });
//   economy.hudText()    mission line for the HUD ('' when idle)
//   economy.toastText()  transient message ('' when none)
//   economy.mapPoints()  [{x,z,kind,label,color}] for the M map / minimap
//   economy.objective()  current mission target {x,z,label,kind} or null

const KIND_LABEL = { taxi: '計程車任務', ambulance: '救護任務', fire: '消防任務', vigilante: '警車任務' };
const MARKER_COLOR = { pickup: 0xffd83d, dest: 0x51e07a, fire: 0xff7a2a, suspect: 0xff4040 };
const PICKUP_STYLE = {
  money:  { color: 0x51e07a, label: '現金' },
  health: { color: 0xff5a5a, label: '醫療包' },
  armor:  { color: 0x5ab0ff, label: '防彈衣' },
  bribe:  { color: 0xffd83d, label: '警察賄賂' },
  weapon: { color: 0xffa03a, label: '彈藥' },
};
const dist2 = (ax, az, bx, bz) => { const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const fmtTime = s => { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

// ---- procedural visuals ---------------------------------------------------
function markerMesh(color){
  const g = new THREE.Group(); g.name = 'economy-marker';
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 26, 20, 1, true),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }));
  beam.position.y = 13; g.add(beam);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.12, 8, 36),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 }));
  ring.rotation.x = Math.PI / 2; ring.position.y = 0.25; g.add(ring);
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.3, 4),
    new THREE.MeshBasicMaterial({ color }));
  cone.rotation.x = Math.PI; cone.position.y = 4.2; cone.name = 'bob'; g.add(cone);
  return g;
}
function pickupMesh(kind){
  const { color } = PICKUP_STYLE[kind];
  const g = new THREE.Group(); g.name = 'pickup-' + kind;
  const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 2.6, 16, 1, true),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false }));
  glow.position.y = 1.3; g.add(glow);
  const core = new THREE.Group(); core.name = 'core'; core.position.y = 0.95; g.add(core);
  const mat = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, emissive: c, emissiveIntensity: 0.35 });
  const box = (w, h, d, c, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(c));
    m.position.set(x, y, z); m.castShadow = true; core.add(m); return m;
  };
  if (kind === 'money') { box(0.62, 0.16, 0.34, 0x2e8a4a); box(0.66, 0.05, 0.1, 0xd8e8c8, 0, 0.02, 0); }
  else if (kind === 'health') { box(0.55, 0.55, 0.18, 0xf2f2f2); box(0.4, 0.13, 0.2, 0xd82828); box(0.13, 0.4, 0.2, 0xd82828); }
  else if (kind === 'armor') { box(0.52, 0.62, 0.3, 0x2a4a6a); box(0.56, 0.2, 0.34, 0x3a6a9a, 0, 0.16, 0); box(0.3, 0.3, 0.34, 0x1c3248, 0, -0.1, 0); }
  else if (kind === 'bribe') {
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.42), mat(0xffd83d));
    star.scale.set(1, 1.25, 0.35); star.castShadow = true; core.add(star);
  } else { // weapon ammo crate
    box(0.6, 0.34, 0.4, 0x4a5a34); box(0.64, 0.08, 0.44, 0x384428, 0, 0.2, 0);
    for (const sx of [-0.16, 0, 0.16]) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.3, 6), mat(0xd8a83a));
      b.position.set(sx, 0.36, 0); core.add(b);
    }
  }
  return g;
}
// a Pay 'n' Spray bay: slab, two side walls, roof, sign boards, spray arch.
// No collider (main owns physics); the trigger is distance-based, and the
// open front/back lets the player drive through like SA. The boards carry
// readable text (r15: they were blank trim): main sign on both open faces,
// price/star board on both side walls, emissive so they read at night —
// same canvas-sign approach as poiInteriors (airport.js signMesh).
export function sprayShopMesh(shop){
  const g = new THREE.Group(); g.name = 'spray-' + shop.id;
  const wall = new THREE.MeshStandardMaterial({ color: 0xb8bcc0, roughness: 0.85 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x2a7ab8, roughness: 0.6, emissive: 0x1a4a72, emissiveIntensity: 0.5 });
  const box = (w, h, d, m, x, y, z) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, y, z); b.castShadow = true; b.receiveShadow = true; g.add(b); return b;
  };
  box(11, 0.18, 15, new THREE.MeshStandardMaterial({ color: 0x3c4046, roughness: 0.95 }), 0, 0.09, 0); // slab
  box(0.4, 4.6, 15, wall, -5.3, 2.3, 0); box(0.4, 4.6, 15, wall, 5.3, 2.3, 0);                        // walls
  box(11.4, 0.4, 15.4, trim, 0, 4.8, 0);                                                              // roof
  box(11.4, 1.1, 0.35, trim, 0, 5.5, 7.6); box(11.4, 1.1, 0.35, trim, 0, 5.5, -7.6);                  // sign boards
  const c = ECONOMY.spray;
  const sign = (text, w, h, x, y, z, ry, bg) => {
    const m = signMesh(text, w, h, { bg });
    m.position.set(x, y, z); m.rotation.y = ry; m.name = 'spray-sign';
    if (m.material) m.material.emissiveIntensity = 0.85;   // neon: readable at night
    g.add(m); return m;
  };
  // main sign both open faces (drive-through: readable from either street side)
  for (const s of [1, -1])
    sign('噴漆廠 PAINT & SPRAY', 10.8, 1.0, 0, 5.5, s * 7.79, s > 0 ? 0 : Math.PI, '#12456e');
  // price / wanted-clearing board on both side walls, facing along the street
  for (const s of [1, -1])
    sign(`噴漆 $${c.baseCost} 起 · 每星 +$${c.perStar} · 消星修車`, 9.6, 0.95,
      s * 5.52, 3.55, 0, s * Math.PI / 2, '#0e3a5c');
  for (const sx of [-4.6, 4.6]) for (const sz of [-4, 0, 4])
    box(0.22, 3.6, 0.22, trim, sx, 1.8, sz);                                                          // spray posts
  box(9.4, 0.22, 0.22, trim, 0, 3.7, 0);                                                              // spray arch bar
  // painted bay ring on the slab
  const ring = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.14, 8, 40),
    new THREE.MeshBasicMaterial({ color: 0x51c8ff, transparent: true, opacity: 0.85 }));
  ring.rotation.x = Math.PI / 2; ring.position.y = 0.22; g.add(ring);
  return g;
}
function flameMesh(){
  const g = new THREE.Group(); g.name = 'economy-fire';
  for (let i = 0; i < 5; i++){
    const h = 1.6 + (i % 3) * 0.7;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.55, h, 7),
      new THREE.MeshBasicMaterial({ color: i % 2 ? 0xff8a2a : 0xffc83a, transparent: true, opacity: 0.82 }));
    cone.position.set((i - 2) * 0.55, 0.7 + h / 2, (i % 2 ? 0.4 : -0.35));
    cone.userData.h = h; g.add(cone);
  }
  const light = new THREE.PointLight(0xff8a3a, 30, 26, 1.8); light.position.y = 2; g.add(light);
  return g;
}

export class Economy {
  constructor(scene, opts = {}){
    this.scene = scene || null;
    this.opts = opts;
    this.cfg = ECONOMY;
    this.rand = opts.random || Math.random;
    this.t = 0;
    this.mission = null;          // see startMission()
    this.pickups = [];            // {kind,x,z,active,respawnT,mesh,seed}
    this.shops = SPRAY_SHOPS.map(s => ({ ...s, cooldownUntil: 0, snapped: false, mesh: null, inside: false }));
    this.marker = null;           // current objective marker mesh
    this.toast = null;            // {text, until}
    this.keyWas = false;
    this.suppressed = false;      // taxi auto-start suppressed until exit
    this.wasInVehicle = false;
    this.last = null;             // last snapshot (hudText/mapPoints)
    this.stats = { earned: 0, spent: 0, fares: 0, missionsDone: 0, missionsFailed: 0, pickups: 0, sprays: 0, bribes: 0 };
    this._hintT = 0;
    for (const [kind, n] of Object.entries(this.cfg.pickups.counts))
      for (let i = 0; i < n; i++)
        this.pickups.push({ kind, x: 0, z: 0, active: false, respawnT: 0, placed: false, mesh: null, seed: this.rand() * 9 });
  }
  ground(x, z){ return this.opts.groundAt ? this.opts.groundAt(x, z) : 0; }
  // snap (x,z) onto a road when main can; fall back to the raw point
  roadSnap(x, z){
    if (this.opts.roadPoint){
      const p = this.opts.roadPoint(x, z);
      if (p && isFinite(p.x) && isFinite(p.z)) return { x: p.x, z: p.z, yaw: p.yaw || 0, w: p.w, snapped: true };
    }
    return { x, z, yaw: 0 };
  }
  ringPoint(cx, cz, dMin, dMax){
    const a = this.rand() * Math.PI * 2, d = dMin + this.rand() * (dMax - dMin);
    return this.roadSnap(cx + Math.sin(a) * d, cz + Math.cos(a) * d);
  }
  say(events, text, seconds = 3.5){
    this.toast = { text, until: this.t + seconds };
    events.push({ type: 'toast', text, seconds });
  }
  emit(events, ev){
    events.push(ev);
    if (ev.type === 'money') { if (ev.delta > 0) this.stats.earned += ev.delta; else this.stats.spent -= ev.delta; }
  }

  // ---- missions -----------------------------------------------------------
  missionKindFor(s){
    return s.inVehicle ? (this.cfg.missionVehicles[s.vehicleType] || null) : null;
  }
  startMission(kind, s, events){
    this.clearMissionVisuals();
    this.mission = {
      kind, vehicleType: s.vehicleType, level: 1, streak: 0,
      phase: 'seek', target: null, timer: 0, timerMax: 1, legDist: 0,
      person: null, suspect: null, fire: null, progress: 0,
      exitT: 0, carHealth0: s.carHealth ?? 100, ramT: 0,
    };
    this.nextObjective(s, events, true);
    events.push({ type: 'mission', phase: 'started', kind, level: 1 });
    const how = { taxi: '去接乘客（黃色標記），停穩讓他上車',
      ambulance: '去接傷患（黃色標記），停穩讓他上車',
      fire: '前往火場（橘色標記），停在起火車旁滅火',
      vigilante: '追上嫌犯車輛，衝撞把它逼停' }[kind];
    this.say(events, KIND_LABEL[kind] + '開始：' + how + '（再按任務鍵取消）', 4.5);
  }
  // place the next objective for the current phase/level
  nextObjective(s, events, first = false){
    const m = this.mission, c = this.cfg;
    // boarding -> destination leg keeps the same passenger (hidden in car)
    const keepPerson = m.phase === 'boarding' ? m.person : null;
    this.clearObjectiveVisuals();
    if (keepPerson) m.person = keepPerson;
    m.progress = 0; m.exitT = 0;
    if (m.kind === 'taxi' || m.kind === 'ambulance'){
      if (m.phase === 'seek' || first){
        m.phase = 'toPickup';
        m.target = this.ringPoint(s.x, s.z, c.pickupDist[0], c.pickupDist[1]);
        m.person = this.makePerson(m.target.x, m.target.z, m.kind === 'ambulance');
      } else {
        m.phase = 'toDest';
        m.target = this.ringPoint(s.x, s.z, c.destDist[0], c.destDist[1]);
        m.legDist = Math.hypot(m.target.x - s.x, m.target.z - s.z);
        m.carHealth0 = s.carHealth ?? 100;
        if (m.person) m.person.state = 'riding';
      }
    } else if (m.kind === 'fire'){
      m.phase = 'toFire';
      m.target = this.ringPoint(s.x, s.z, c.pickupDist[0], c.pickupDist[1] + 160);
      m.fire = this.makeFire(m.target.x, m.target.z);
    } else { // vigilante
      m.phase = 'chase';
      const p = this.ringPoint(s.x, s.z, c.pickupDist[0], c.pickupDist[1]);
      m.suspect = { x: p.x, z: p.z, yaw: this.rand() * Math.PI * 2, speed: 0,
        hp: c.vigilante.suspectHp, steerT: 0, mesh: null };
      if (this.scene){
        const v = trafficCar(0x8a1f2d, 'sedan', 7);
        m.suspect.mesh = v.group; this.scene.add(v.group);
      }
      m.target = { x: p.x, z: p.z };
    }
    const d = Math.hypot(m.target.x - s.x, m.target.z - s.z);
    m.timerMax = m.timer = legTimer(d) * (m.kind === 'vigilante' ? 1.6 : 1);
    this.placeMarker(m);
  }
  makePerson(x, z, hurt){
    const p = { x, z, state: 'wait', t: 0, tx: x, tz: z, c: null, hurt };
    if (this.scene){
      p.c = buildCharacter(NPC_STYLES[Math.floor(this.rand() * NPC_STYLES.length)]);
      p.c.group.position.set(x, this.ground(x, z), z);
      if (hurt) p.c.setState('fall');
      this.scene.add(p.c.group);
    }
    return p;
  }
  makeFire(x, z){
    const f = { x, z, car: null, flames: null };
    if (this.scene){
      const v = trafficCar(0x3a3f46, 'sedan', 11);
      f.car = v.group; f.car.position.set(x, this.ground(x, z), z);
      f.car.rotation.y = this.rand() * Math.PI * 2;
      this.scene.add(f.car);
      f.flames = flameMesh();
      f.flames.position.set(x, this.ground(x, z), z);
      this.scene.add(f.flames);
    }
    return f;
  }
  placeMarker(m){
    if (!this.scene) return;
    const color = m.phase === 'toDest' ? MARKER_COLOR.dest
      : m.phase === 'toFire' ? MARKER_COLOR.fire
      : m.phase === 'chase' ? MARKER_COLOR.suspect : MARKER_COLOR.pickup;
    if (!this.marker){ this.marker = markerMesh(color); this.scene.add(this.marker); }
    this.marker.traverse(o => { if (o.material && o.material.color) o.material.color.setHex(color); });
    this.marker.visible = true;
    this.marker.position.set(m.target.x, this.ground(m.target.x, m.target.z), m.target.z);
  }
  clearObjectiveVisuals(){
    const m = this.mission; if (!m) return;
    if (m.person && m.person.c && this.scene) this.scene.remove(m.person.c.group);
    if (m.fire && this.scene){
      if (m.fire.car) this.scene.remove(m.fire.car);
      if (m.fire.flames) this.scene.remove(m.fire.flames);
    }
    if (m.suspect && m.suspect.mesh && this.scene) this.scene.remove(m.suspect.mesh);
    m.person = null; m.fire = null; m.suspect = null;
  }
  clearMissionVisuals(){
    this.clearObjectiveVisuals();
    if (this.marker) this.marker.visible = false;
  }
  endMission(events, phase, text){
    const m = this.mission; if (!m) return;
    events.push({ type: 'mission', phase, kind: m.kind, level: m.level });
    if (phase === 'failed') this.stats.missionsFailed++;
    this.clearMissionVisuals();
    this.mission = null;
    if (text) this.say(events, text, 4);
  }
  // one leg finished: pay, level up, and chain the next objective SA-style
  completeLeg(s, events, reward, text){
    const m = this.mission;
    this.emit(events, { type: 'money', delta: reward, reason: m.kind });
    events.push({ type: 'mission', phase: 'complete', kind: m.kind, level: m.level, reward });
    this.stats.missionsDone++;
    if (m.kind === 'taxi'){ this.stats.fares++; m.streak++; }
    this.say(events, text + ' +$' + reward, 3.5);
    m.level++;
    m.phase = 'seek';
    this.nextObjective(s, events);
  }
  updateMission(dt, s, events){
    const m = this.mission, c = this.cfg;
    // out of the mission vehicle: grace timer, then fail
    const inRightVehicle = s.inVehicle && s.vehicleType === m.vehicleType;
    if (!inRightVehicle){
      m.exitT += dt;
      if (m.exitT > c.exitGrace){
        this.suppressed = true;
        this.endMission(events, 'failed', KIND_LABEL[m.kind] + '失敗：離開車輛太久');
        return;
      }
    } else m.exitT = 0;
    if ((s.carHealth ?? 100) <= 0){
      this.suppressed = true;
      this.endMission(events, 'failed', KIND_LABEL[m.kind] + '失敗：車輛損毀');
      return;
    }
    m.timer -= dt;
    if (m.timer <= 0){
      const why = { taxi: '乘客等太久，取消叫車', ambulance: '傷患等太久，任務失敗',
        fire: '火勢失控，任務失敗', vigilante: '嫌犯逃走了，任務失敗' }[m.kind];
      this.suppressed = m.kind === 'taxi';
      this.endMission(events, 'failed', why);
      return;
    }
    const dTarget = Math.hypot(m.target.x - s.x, m.target.z - s.z);
    const stopped = Math.abs(s.speed || 0) < c.boardSpeed;
    // person animation / boarding walk
    if (m.person) this.updatePerson(dt, s, m);
    if (m.phase === 'boarding' || m.phase === 'alighting'){
      m.phaseT = (m.phaseT || 0) - dt;
      if (m.phaseT <= 0){
        if (m.phase === 'boarding'){
          if (m.person && m.person.c) m.person.c.group.visible = false;
          this.nextObjective(s, events);           // -> toDest
          this.say(events, m.kind === 'taxi' ? '乘客上車，送他到綠色標記' : '傷患上車，送往醫院（綠色標記）', 3);
        } else {
          const reward = m.kind === 'taxi'
            ? taxiFare(m.legDist, { streak: m.streak, damage: Math.max(0, m.carHealth0 - (s.carHealth ?? 100)), timeFrac: m.timer / m.timerMax })
            : missionReward('ambulance', m.level, m.legDist);
          this.completeLeg(s, events, reward, m.kind === 'taxi' ? '乘客下車，車資入袋' : '傷患送達醫院');
        }
      }
      return;
    }
    if ((m.phase === 'toPickup' || m.phase === 'toDest') && dTarget < c.boardRadius && stopped){
      m.phase = m.phase === 'toPickup' ? 'boarding' : 'alighting';
      m.phaseT = 1.4;
      if (m.person){
        m.person.state = m.phase === 'boarding' ? 'boarding' : 'leaving';
        if (m.person.c) m.person.c.group.visible = true;
        if (m.phase === 'alighting'){ m.person.x = s.x + 2; m.person.z = s.z; }
      }
      if (this.marker) this.marker.visible = false;
      return;
    }
    if (m.phase === 'toFire' || m.phase === 'extinguishing'){
      const inRange = dTarget < c.fire.radius;
      if (inRange && Math.abs(s.speed || 0) < 3){
        m.phase = 'extinguishing';
        m.progress += dt / c.fire.extinguishTime;
        if (m.fire && m.fire.flames) m.fire.flames.scale.setScalar(Math.max(0.05, 1 - m.progress));
        if (m.progress >= 1){
          this.completeLeg(s, events, missionReward('fire', m.level), '火勢撲滅');
          return;
        }
      } else if (m.phase === 'extinguishing' && !inRange) m.phase = 'toFire';
      if (m.fire && m.fire.flames) this.animateFlames(dt, m.fire.flames);
    }
    if (m.phase === 'chase' && m.suspect) this.updateSuspect(dt, s, events);
    if (this.marker && this.marker.visible){
      const bob = this.marker.getObjectByName('bob');
      if (bob) bob.position.y = 4.2 + Math.sin(this.t * 3) * 0.45;
      if (m.phase === 'chase' && m.suspect)
        this.marker.position.set(m.suspect.x, this.ground(m.suspect.x, m.suspect.z), m.suspect.z);
    }
  }
  updatePerson(dt, s, m){
    const p = m.person;
    if (!p.c || p.state === 'riding') return;
    let speed = 0;
    if (p.state === 'boarding' || p.state === 'leaving'){
      const tx = p.state === 'boarding' ? s.x : p.x + 7, tz = p.state === 'boarding' ? s.z : p.z + 3;
      const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
      if (d > 0.4){ const v = Math.min(2.6, d / Math.max(dt, 0.01)); p.x += dx / d * v * dt; p.z += dz / d * v * dt; speed = v;
        p.c.group.rotation.y = Math.atan2(dx, dz); }
    } else if (p.state === 'wait' && !p.hurt){
      // face the road / wave at the taxi when it is near
      const d = Math.hypot(s.x - p.x, s.z - p.z);
      if (d < 60) p.c.group.rotation.y = Math.atan2(s.x - p.x, s.z - p.z);
    }
    p.c.group.position.set(p.x, this.ground(p.x, p.z), p.z);
    p.c.animate(dt, speed, true, false, p.hurt && p.state === 'wait' ? { state: 'fall' } : {});
  }
  animateFlames(dt, flames){
    flames.children.forEach((cone, i) => {
      if (!cone.userData.h) return;
      const k = 1 + Math.sin(this.t * 11 + i * 1.7) * 0.22;
      cone.scale.set(k, 1 + Math.sin(this.t * 13 + i) * 0.3, k);
      cone.rotation.y += dt * (2 + i);
    });
  }
  updateSuspect(dt, s, events){
    const m = this.mission, u = m.suspect, c = this.cfg.vigilante;
    // flee the player, biased back onto roads via roadPoint ahead
    u.steerT -= dt;
    const away = Math.atan2(u.x - s.x, u.z - s.z);
    let wantYaw = away + Math.sin(this.t * 0.7) * 0.5;
    if (u.steerT <= 0){
      u.steerT = 0.8;
      const ahead = this.roadSnap(u.x + Math.sin(away) * 70, u.z + Math.cos(away) * 70);
      u.roadYaw = Math.atan2(ahead.x - u.x, ahead.z - u.z);
    }
    if (u.roadYaw !== undefined && Math.abs(wrap(u.roadYaw - away)) < 1.6) wantYaw = u.roadYaw;
    const turn = clamp(wrap(wantYaw - u.yaw), -1.5 * dt, 1.5 * dt);
    u.yaw += turn;
    const dPlayer = Math.hypot(u.x - s.x, u.z - s.z);
    const vmax = 17 + Math.min(6, m.level) ;            // faster each level
    const want = dPlayer > 26 ? vmax * 0.72 : vmax;
    u.speed += clamp(want - u.speed, -9 * dt, 6.5 * dt);
    u.x += Math.sin(u.yaw) * u.speed * dt;
    u.z += Math.cos(u.yaw) * u.speed * dt;
    m.target.x = u.x; m.target.z = u.z;
    if (u.mesh){
      u.mesh.position.set(u.x, this.ground(u.x, u.z), u.z);
      u.mesh.rotation.y = u.yaw;
    }
    // ram damage: contact at speed, with a cooldown so one touch != instant win
    m.ramT -= dt;
    if (dPlayer < 4.6 && Math.abs(s.speed || 0) > 5 && m.ramT <= 0){
      m.ramT = c.ramCooldown;
      u.hp -= c.ramDamage + Math.abs(s.speed) * 0.8;
      u.speed *= 0.45;
      events.push({ type: 'mission', phase: 'ram', kind: 'vigilante', suspectHp: Math.max(0, Math.round(u.hp)) });
      if (u.hp <= 0){
        this.completeLeg(s, events, missionReward('vigilante', m.level), '嫌犯車輛被逼停');
      } else this.say(events, '撞擊有效！嫌犯車況 ' + Math.max(0, Math.round(u.hp)) + '%', 1.6);
    }
  }

  // ---- pickups --------------------------------------------------------------
  placePickup(p, s){
    const c = this.cfg.pickups;
    const pt = this.ringPoint(s.x, s.z, c.ring[0], c.ring[1]);
    p.x = pt.x; p.z = pt.z; p.active = true; p.placed = true;
    if (this.scene){
      if (!p.mesh){ p.mesh = pickupMesh(p.kind); this.scene.add(p.mesh); }
      p.mesh.visible = true;
      p.mesh.position.set(p.x, this.ground(p.x, p.z), p.z);
    }
  }
  pickupUsable(p, s){
    if (p.kind === 'health') return (s.health ?? 100) < 100;
    if (p.kind === 'armor') return (s.armor ?? 0) < 100;
    if (p.kind === 'bribe') return (s.wanted ?? 0) > 0;
    return true;
  }
  takePickup(p, s, events){
    const c = this.cfg.pickups;
    p.active = false;
    p.respawnT = c.respawn[0] + this.rand() * (c.respawn[1] - c.respawn[0]);
    if (p.mesh) p.mesh.visible = false;
    this.stats.pickups++;
    if (p.kind === 'money'){
      const amount = Math.round(c.money[0] + this.rand() * (c.money[1] - c.money[0]));
      this.emit(events, { type: 'money', delta: amount, reason: 'pickup' });
      events.push({ type: 'pickup', kind: 'money', amount });
      this.say(events, '撿到現金 +$' + amount, 2.2);
    } else if (p.kind === 'health'){
      this.emit(events, { type: 'health', delta: c.health, reason: 'pickup' });
      events.push({ type: 'pickup', kind: 'health', amount: c.health });
      this.say(events, '醫療包：血量 +' + c.health, 2.2);
    } else if (p.kind === 'armor'){
      this.emit(events, { type: 'armor', delta: c.armor, reason: 'pickup' });
      events.push({ type: 'pickup', kind: 'armor', amount: c.armor });
      this.say(events, '防彈衣 +' + c.armor, 2.2);
    } else if (p.kind === 'bribe'){
      this.stats.bribes++;
      this.emit(events, { type: 'wanted', delta: -1, reason: 'bribe' });
      events.push({ type: 'pickup', kind: 'bribe', amount: 1 });
      this.say(events, '警察賄賂：通緝 -1 星', 2.5);
    } else { // weapon ammo: alternate pistol / smg
      const weaponId = this.rand() < 0.5 ? 'pistol' : 'smg';
      const amount = c.weaponAmmo[weaponId];
      this.emit(events, { type: 'weapon', weaponId, ammo: amount, reason: 'pickup' });
      events.push({ type: 'pickup', kind: 'weapon', amount, weaponId });
      this.say(events, '彈藥：' + (weaponId === 'pistol' ? '手槍' : '衝鋒槍') + ' +' + amount + ' 發', 2.2);
    }
  }
  updatePickups(dt, s, events){
    const c = this.cfg.pickups;
    const radius = s.inVehicle ? c.radiusVehicle : c.radiusFoot;
    for (const p of this.pickups){
      if (!p.placed){ this.placePickup(p, s); continue; }
      if (!p.active){
        p.respawnT -= dt;
        if (p.respawnT <= 0) this.placePickup(p, s);
        continue;
      }
      const d = Math.hypot(p.x - s.x, p.z - s.z);
      if (d > c.recycleDist){ this.placePickup(p, s); continue; }   // follow the player
      if (p.mesh){
        const core = p.mesh.getObjectByName('core');
        if (core){ core.rotation.y += dt * 2.2; core.position.y = 0.95 + Math.sin(this.t * 2.6 + p.seed) * 0.14; }
        p.mesh.visible = d < 220;
      }
      if (d < radius){
        if (this.pickupUsable(p, s)) this.takePickup(p, s, events);
        else if (this._hintT <= 0){
          this._hintT = 6;
          const why = { health: '血量已滿', armor: '防彈衣已滿', bribe: '目前沒有通緝，賄賂星留著' }[p.kind];
          if (why) this.say(events, PICKUP_STYLE[p.kind].label + '：' + why, 1.8);
        }
      }
    }
  }

  // ---- Pay 'n' Spray ----------------------------------------------------------
  updateShops(dt, s, events){
    const c = this.cfg.spray;
    for (const shop of this.shops){
      const d = Math.hypot(shop.x - s.x, shop.z - s.z);
      if (d > c.buildDist){ if (shop.mesh) shop.mesh.visible = false; shop.inside = false; continue; }
      if (!shop.snapped){
        const p = this.roadSnap(shop.x, shop.z);
        // The bay must sit BESIDE the road, not on the carriageway (first
        // playtest put the Taipei shop in the middle of Renai Rd). Keep a
        // roadside anchor as-is; a far anchor moves to the snapped road
        // point offset perpendicular by 11 m, on the anchor's side.
        const snapD = Math.hypot(p.x - shop.x, p.z - shop.z);
        if (snapD < 260){
          shop.yaw = p.yaw || 0;
          const px = Math.cos(shop.yaw), pz = -Math.sin(shop.yaw);
          const lat = (shop.x - p.x) * px + (shop.z - p.z) * pz;
          const off = (p.w ? p.w / 2 : 7) + 7.5;   // clear of carriageway + bay depth
          if (p.snapped && snapD < 60){ const side = Math.sign(lat) || 1;
            shop.x = p.x + px * off * side; shop.z = p.z + pz * off * side; }
        }
        shop.snapped = true;
      }
      if (this.scene && !shop.mesh){
        shop.mesh = sprayShopMesh(shop);
        shop.mesh.position.set(shop.x, this.ground(shop.x, shop.z), shop.z);
        shop.mesh.rotation.y = shop.yaw || 0;
        this.scene.add(shop.mesh);
      }
      if (shop.mesh) shop.mesh.visible = true;
      const inside = d < c.radius && s.inVehicle && Math.abs(s.speed || 0) < c.maxSpeed;
      if (inside && !shop.inside) this.trySpray(shop, s, events);
      shop.inside = inside;
    }
  }
  trySpray(shop, s, events){
    const wanted = s.wanted ?? 0, carHealth = s.carHealth ?? 100;
    if (this.t < shop.cooldownUntil){
      this.say(events, shop.name + '冷卻中，還要 ' + Math.ceil(shop.cooldownUntil - this.t) + ' 秒', 2.5);
      return;
    }
    if (wanted <= 0 && carHealth >= 99){
      this.say(events, shop.name + '：沒通緝、車也沒壞，不用噴漆', 2.5);
      return;
    }
    const cost = sprayCost(wanted, carHealth);
    if ((s.money ?? 0) < cost){
      this.say(events, shop.name + '需要 $' + cost + '，錢不夠', 2.5);
      events.push({ type: 'spray', phase: 'denied', shopId: shop.id, cost });
      return;
    }
    shop.cooldownUntil = this.t + this.cfg.spray.cooldown;
    this.stats.sprays++;
    this.emit(events, { type: 'money', delta: -cost, reason: 'spray' });
    if (wanted > 0) this.emit(events, { type: 'wanted', set: 0, reason: 'spray' });
    this.emit(events, { type: 'repairVehicle', reason: 'spray' });
    events.push({ type: 'spray', phase: 'done', shopId: shop.id, cost });
    this.say(events, shop.name + '：噴漆完成 -$' + cost + (wanted > 0 ? '，通緝解除' : '') + '，車輛修復', 4);
  }

  // ---- per frame ---------------------------------------------------------------
  update(dt, s){
    const events = [];
    if (!s || !(dt > 0)) return events;
    if (s.x === undefined && s.pos){ s = { ...s, x: s.pos.x, z: s.pos.z }; }
    this.t += dt;
    this._hintT = Math.max(0, this._hintT - dt);
    this.last = s;
    const busy = !!(s.busy || s.flying || s.onTrain || s.onMrt);
    // mission key (edge) toggles start/cancel
    const key = !!s.missionKey;
    if (key && !this.keyWas && !busy){
      if (this.mission){
        this.suppressed = true;
        this.endMission(events, 'cancelled', KIND_LABEL[this.mission.kind] + '取消');
      } else {
        const kind = this.missionKindFor(s);
        if (kind) this.startMission(kind, s, events);
        else if (s.inVehicle) this.say(events, '這台車沒有任務（計程車/救護車/消防車/警車才有）', 2.5);
      }
    }
    this.keyWas = key;
    if (!s.inVehicle) this.suppressed = false;
    // taxi auto-start on entry (unless the player just cancelled it)
    if (!this.mission && !busy && this.cfg.taxiAutoStart && !this.suppressed
        && s.inVehicle && s.vehicleType === 'taxi' && !this.wasInVehicle)
      this.startMission('taxi', s, events);
    this.wasInVehicle = !!s.inVehicle;
    if (this.mission && !busy) this.updateMission(dt, s, events);
    if (!busy){
      this.updatePickups(dt, s, events);
      this.updateShops(dt, s, events);
    }
    if (this.opts.onEvent) for (const ev of events) this.opts.onEvent(ev);
    return events;
  }

  // ---- HUD / map -----------------------------------------------------------------
  toastText(){ return this.toast && this.t < this.toast.until ? this.toast.text : ''; }
  hudText(){
    const m = this.mission, s = this.last;
    if (!m){
      if (s && s.inVehicle && this.missionKindFor(s) && s.vehicleType !== 'taxi')
        return '按任務鍵開始' + KIND_LABEL[this.missionKindFor(s)];
      return '';
    }
    const d = s ? Math.round(Math.hypot(m.target.x - s.x, m.target.z - s.z)) : 0;
    const time = '⏱' + fmtTime(m.timer);
    if (m.exitT > 0) return '⚠ 回到車上！' + Math.ceil(this.cfg.exitGrace - m.exitT) + ' 秒後任務失敗';
    switch (m.phase){
      case 'toPickup': return (m.kind === 'taxi' ? '🚕 接乘客' : '🚑 接傷患') + ' ' + d + ' m・' + time;
      case 'boarding': return m.kind === 'taxi' ? '🚕 乘客上車中…' : '🚑 傷患上車中…';
      case 'toDest': return (m.kind === 'taxi' ? '🚕 送乘客' : '🚑 送醫院') + ' ' + d + ' m・' + time
        + (m.kind === 'taxi' && m.streak ? '・連續 ' + m.streak + ' 趟' : '');
      case 'alighting': return m.kind === 'taxi' ? '🚕 乘客下車中…' : '🚑 傷患下車中…';
      case 'toFire': return '🚒 前往火場 ' + d + ' m・' + time + '・第 ' + m.level + ' 級';
      case 'extinguishing': return '🚒 滅火中 ' + Math.round(m.progress * 100) + '%・' + time;
      case 'chase': return '🚓 追嫌犯 ' + d + ' m・車況 ' + Math.max(0, Math.round(m.suspect ? m.suspect.hp : 0)) + '%・' + time;
      default: return KIND_LABEL[m.kind] + '・' + time;
    }
  }
  objective(){
    const m = this.mission;
    if (!m || m.phase === 'boarding' || m.phase === 'alighting') return null;
    const label = { toPickup: m.kind === 'taxi' ? '乘客' : '傷患', toDest: m.kind === 'taxi' ? '目的地' : '醫院',
      toFire: '火場', extinguishing: '火場', chase: '嫌犯' }[m.phase] || '目標';
    return { x: m.target.x, z: m.target.z, label, kind: m.kind };
  }
  mapPoints(){
    const pts = this.shops.map(sh => ({ x: sh.x, z: sh.z, kind: 'spray', label: sh.name, color: '#51c8ff', icon: '噴' }));
    const o = this.objective();
    if (o) pts.push({ x: o.x, z: o.z, kind: 'objective', label: o.label, color: '#ffd83d', icon: '★' });
    if (this.last) for (const p of this.pickups)
      if (p.active && Math.hypot(p.x - this.last.x, p.z - this.last.z) < 400)
        pts.push({ x: p.x, z: p.z, kind: 'pickup-' + p.kind, label: PICKUP_STYLE[p.kind].label,
          color: '#' + PICKUP_STYLE[p.kind].color.toString(16).padStart(6, '0'), icon: '・' });
    return pts;
  }
  debugState(){
    return { t: Math.round(this.t), mission: this.mission ? { kind: this.mission.kind, phase: this.mission.phase,
      level: this.mission.level, timer: Math.round(this.mission.timer) } : null,
      pickupsActive: this.pickups.filter(p => p.active).length, stats: { ...this.stats } };
  }
  dispose(){
    this.clearMissionVisuals();
    if (!this.scene) return;
    if (this.marker) this.scene.remove(this.marker);
    for (const p of this.pickups) if (p.mesh) this.scene.remove(p.mesh);
    for (const sh of this.shops) if (sh.mesh) this.scene.remove(sh.mesh);
  }
}

// Reference applier for main: folds economy events into main-owned state.
// hooks: { toast(text,seconds), repairVehicle(), addAmmo(weaponId,n),
//          onMission(ev) } - all optional. Returns the events it applied.
export function applyEconomyEvents(state, events, hooks = {}){
  for (const ev of events){
    switch (ev.type){
      case 'money': state.money = Math.max(0, (state.money || 0) + ev.delta); break;
      // bank deposit/withdrawal (poiInteriors): cash moves via the paired
      // 'money' event, this only records the savings balance
      case 'bank': state.bankBalance = Math.max(0,
        ev.balance !== undefined ? ev.balance : (state.bankBalance || 0) + (ev.delta || 0)); break;
      case 'health': state.health = clamp((state.health ?? 100) + ev.delta, 0, 100); break;
      case 'armor': state.armor = clamp((state.armor || 0) + ev.delta, 0, 100); break;
      case 'wanted':
        state.wanted = ev.set !== undefined ? ev.set : clamp((state.wanted || 0) + (ev.delta || 0), 0, 5);
        if (state.wanted === 0) state.escapeT = 0;
        break;
      case 'repairVehicle': if (hooks.repairVehicle) hooks.repairVehicle(); break;
      case 'weapon': if (hooks.addAmmo) hooks.addAmmo(ev.weaponId, ev.ammo); break;
      case 'toast': if (hooks.toast) hooks.toast(ev.text, ev.seconds); break;
      case 'mission': if (hooks.onMission) hooks.onMission(ev); break;
    }
  }
  return events;
}
