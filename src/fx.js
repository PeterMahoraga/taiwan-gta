import * as THREE from 'three';
// Combat effects, made here in code: muzzle flash, tracers, sparks, dust,
// blood mist, bullet holes, explosions (fireball, smoke, debris sparks, a
// flash of light) and a hydrant's water fountain. Everything comes from
// fixed pools, so firing allocates nothing.
function radialTex(inner = 'rgba(255,255,255,1)', outer = 'rgba(255,255,255,0)'){
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, inner); gr.addColorStop(0.45, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, outer);
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function holeTex(){
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  gr.addColorStop(0, 'rgba(10,10,10,1)'); gr.addColorStop(0.28, 'rgba(25,22,20,0.95)');
  gr.addColorStop(0.5, 'rgba(60,55,50,0.55)'); gr.addColorStop(1, 'rgba(60,55,50,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _n = new THREE.Vector3(0, 0, 1);
export class FX{
  constructor(scene){
    this.scene = scene;
    const soft = radialTex();
    this.parts = [];
    for (let i = 0; i < 260; i++) {
      const m = new THREE.SpriteMaterial({ map: soft, transparent: true, depthWrite: false, opacity: 0 });
      const sp = new THREE.Sprite(m); sp.visible = false; sp.frustumCulled = false; scene.add(sp);
      this.parts.push({ sp, life: 0, age: 1, vel: new THREE.Vector3(), g: 0, s0: 1, s1: 1, c0: new THREE.Color(), c1: new THREE.Color(), a0: 1, drag: 0, floor: -1e9 });
    }
    this.pi = 0;
    // tracers: thin stretched boxes, additive
    this.tracers = [];
    const tg = new THREE.BoxGeometry(0.025, 0.025, 1); tg.translate(0, 0, 0.5);
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(tg, new THREE.MeshBasicMaterial({ color: 0xffe2a0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
      m.visible = false; m.frustumCulled = false; scene.add(m); this.tracers.push({ m, age: 1 });
    }
    this.ti = 0;
    // bullet holes: small dark decals, oldest reused first
    this.holeMat = new THREE.MeshBasicMaterial({ map: holeTex(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    this.holeGeo = new THREE.PlaneGeometry(0.16, 0.16);
    this.holes = []; this.hi = 0;
    // one point light for muzzle flashes, one for explosions
    this.flash = new THREE.PointLight(0xffc070, 0, 9, 2); scene.add(this.flash); this.flashT = 0;
    this.boomLight = new THREE.PointLight(0xff8a30, 0, 40, 2); scene.add(this.boomLight); this.boomT = 0;
    this.sprays = [];
    this.shake = 0;
  }
  // one particle: o = {pos, vel, life, size:[s0,s1], color:[c0,c1], alpha, add, g, drag}
  spawn(o){
    const p = this.parts[this.pi]; this.pi = (this.pi + 1) % this.parts.length;
    p.sp.position.copy(o.pos); p.vel.copy(o.vel || _v.set(0, 0, 0));
    p.life = o.life; p.age = 0; p.g = o.g ?? 0; p.drag = o.drag ?? 0;
    p.s0 = o.size[0]; p.s1 = o.size[1]; p.c0.set(o.color[0]); p.c1.set(o.color[1] ?? o.color[0]);
    p.a0 = o.alpha ?? 1; p.floor = o.floor ?? -1e9;
    const m = p.sp.material; m.blending = o.add ? THREE.AdditiveBlending : THREE.NormalBlending;
    m.needsUpdate = true; p.sp.visible = true; m.rotation = Math.random() * 6.28;
    return p;
  }
  muzzle(pos, dir, big = false){
    this.spawn({ pos, vel: dir.clone().multiplyScalar(2), life: 0.06, size: [big ? 0.55 : 0.42, big ? 0.75 : 0.6], color: [0xfff0b0, 0xff8a20], add: true });
    this.spawn({ pos: pos.clone().addScaledVector(dir, 0.18), vel: dir.clone().multiplyScalar(3), life: 0.05, size: [0.3, 0.4], color: [0xffe6a0, 0xff7010], add: true });
    this.spawn({ pos, vel: dir.clone().multiplyScalar(1.2).add(_v.set(0, 0.5, 0)), life: 0.7, size: [0.12, 0.6], color: [0x9a9690, 0xbab6b0], alpha: 0.35, drag: 2 });
    this.flash.position.copy(pos); this.flash.intensity = 14; this.flashT = 0.05;
  }
  tracer(from, to){
    const t = this.tracers[this.ti]; this.ti = (this.ti + 1) % this.tracers.length;
    const d = _v.copy(to).sub(from), len = d.length(); if (len < 0.5) return;
    t.m.position.copy(from); t.m.scale.set(1, 1, len);
    t.m.quaternion.setFromUnitVectors(_n, d.multiplyScalar(1 / len));
    t.m.visible = true; t.m.material.opacity = 0.85; t.age = 0;
  }
  // kind: 'dust' (concrete, ground), 'metal' (cars), 'blood', 'water', 'wood'
  impact(point, normal, kind = 'dust'){
    const n = normal || _v.set(0, 1, 0);
    const rnd = s => (Math.random() - 0.5) * s;
    if (kind === 'metal') {
      for (let i = 0; i < 7; i++) this.spawn({ pos: point, vel: new THREE.Vector3(n.x * 4 + rnd(5), n.y * 4 + 2 + rnd(4), n.z * 4 + rnd(5)), life: 0.25 + Math.random() * 0.2, size: [0.07, 0.03], color: [0xfff2b0, 0xff8a20], add: true, g: 9.8 });
      this.spawn({ pos: point, life: 0.07, size: [0.35, 0.45], color: [0xffe0a0], add: true });
    } else if (kind === 'blood') {
      for (let i = 0; i < 6; i++) this.spawn({ pos: point, vel: new THREE.Vector3(n.x * 1.5 + rnd(1.6), 0.6 + rnd(1.2), n.z * 1.5 + rnd(1.6)), life: 0.45 + Math.random() * 0.3, size: [0.12, 0.32], color: [0x7a0d0d, 0x4a0808], alpha: 0.85, g: 6, drag: 1.5 });
    } else if (kind === 'water') {
      for (let i = 0; i < 6; i++) this.spawn({ pos: point, vel: new THREE.Vector3(rnd(2), 2 + Math.random() * 2, rnd(2)), life: 0.6, size: [0.12, 0.4], color: [0xdff2ff, 0xbcd8ea], alpha: 0.6, g: 9.8 });
    } else {
      for (let i = 0; i < 5; i++) this.spawn({ pos: point, vel: new THREE.Vector3(n.x * 2.5 + rnd(2.5), n.y * 2.5 + 1 + rnd(2), n.z * 2.5 + rnd(2.5)), life: 0.35 + Math.random() * 0.25, size: [0.05, 0.03], color: [0x5a5048], g: 9.8 });
      for (let i = 0; i < 3; i++) this.spawn({ pos: point.clone().addScaledVector(n, 0.05), vel: new THREE.Vector3(n.x * 0.9 + rnd(0.6), n.y * 0.9 + 0.4, n.z * 0.9 + rnd(0.6)), life: 0.9 + Math.random() * 0.5, size: [0.15, 0.75], color: [0xb3a998, 0xcfc8bc], alpha: 0.55, drag: 2.2 });
      this.spawn({ pos: point, life: 0.05, size: [0.22, 0.3], color: [0xffe6b0], add: true });
    }
  }
  // a bullet hole on whatever was hit; parent keeps it on a moving car
  hole(point, normal, parent){
    let h;
    if (this.holes.length < 90) { h = new THREE.Mesh(this.holeGeo, this.holeMat); h.renderOrder = 2; h.userData.isHole = true; this.holes.push(h); }
    else { h = this.holes[this.hi]; this.hi = (this.hi + 1) % this.holes.length; }
    if (h.parent) h.parent.remove(h);
    const p = parent || this.scene;
    _q.setFromUnitVectors(_n, normal);
    h.position.copy(point).addScaledVector(normal, 0.012); h.quaternion.copy(_q);
    h.rotateZ(Math.random() * 6.28); h.scale.setScalar(0.7 + Math.random() * 0.6);
    if (p !== this.scene) { p.updateMatrixWorld(true); const inv = p.matrixWorld.clone().invert(); h.applyMatrix4(inv); }
    p.add(h);
  }
  explosion(pos, scale = 1){
    const rnd = s => (Math.random() - 0.5) * s;
    for (let i = 0; i < 26; i++) this.spawn({ pos: pos.clone().add(new THREE.Vector3(rnd(1.6), rnd(0.8) + 0.4, rnd(1.6)).multiplyScalar(scale)), vel: new THREE.Vector3(rnd(9), 2 + Math.random() * 7, rnd(9)).multiplyScalar(scale), life: 0.5 + Math.random() * 0.5, size: [1.2 * scale, 3.4 * scale], color: [0xfff0a0, 0xff4a10], add: true, drag: 3.5 });
    for (let i = 0; i < 22; i++) this.spawn({ pos: pos.clone().add(new THREE.Vector3(rnd(2), Math.random() * 1.5, rnd(2)).multiplyScalar(scale)), vel: new THREE.Vector3(rnd(4), 3 + Math.random() * 4, rnd(4)).multiplyScalar(scale), life: 2.2 + Math.random() * 1.8, size: [1.6 * scale, 5.5 * scale], color: [0x2a2622, 0x6a6560], alpha: 0.75, drag: 1.4 });
    for (let i = 0; i < 24; i++) this.spawn({ pos, vel: new THREE.Vector3(rnd(22), 4 + Math.random() * 12, rnd(22)).multiplyScalar(scale), life: 0.8 + Math.random() * 0.8, size: [0.12, 0.05], color: [0xffe08a, 0xff5a10], add: true, g: 12, floor: pos.y - 0.6 });
    this.boomLight.position.copy(pos).add(_v.set(0, 1.5, 0)); this.boomLight.intensity = 260 * scale; this.boomT = 0.45;
    this.shake = Math.max(this.shake, 0.55 * scale);
  }
  // a burning wreck: call every frame while it burns
  fire(pos, dt, rate = 18){
    this._fa = (this._fa || 0) + dt * rate;
    while (this._fa >= 1) { this._fa -= 1;
      const r = (Math.random() - 0.5);
      this.spawn({ pos: _v.set(pos.x + r * 1.2, pos.y + Math.random() * 0.4, pos.z + (Math.random() - 0.5) * 1.6).clone(), vel: new THREE.Vector3(0, 1.8 + Math.random(), 0), life: 0.5 + Math.random() * 0.4, size: [0.7, 0.25], color: [0xffc040, 0xff3a00], add: true });
      if (Math.random() < 0.5) this.spawn({ pos: _v.set(pos.x, pos.y + 1, pos.z).clone(), vel: new THREE.Vector3(0.4, 2.2, 0), life: 2.2, size: [0.8, 3.2], color: [0x262220, 0x55504a], alpha: 0.6, drag: 0.6 });
    }
  }
  spray(pos, time = 14){ this.sprays.push({ pos: pos.clone(), t: time, acc: 0 }); }
  update(dt){
    for (const p of this.parts) {
      if (!p.sp.visible) continue;
      p.age += dt; const t = p.age / p.life;
      if (t >= 1) { p.sp.visible = false; continue; }
      p.vel.y -= p.g * dt; if (p.drag) p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.sp.position.addScaledVector(p.vel, dt);
      if (p.sp.position.y < p.floor) { p.sp.position.y = p.floor; p.vel.y *= -0.3; p.vel.x *= 0.5; p.vel.z *= 0.5; }
      const s = p.s0 + (p.s1 - p.s0) * t; p.sp.scale.set(s, s, 1);
      p.sp.material.color.copy(p.c0).lerp(p.c1, t);
      p.sp.material.opacity = p.a0 * (1 - t * t);
    }
    for (const t of this.tracers) { if (!t.m.visible) continue; t.age += dt; t.m.material.opacity = 0.85 * (1 - t.age / 0.07); if (t.age > 0.07) t.m.visible = false; }
    if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) this.flash.intensity = 0; }
    if (this.boomT > 0) { this.boomT -= dt; this.boomLight.intensity *= Math.max(0, 1 - dt * 6); if (this.boomT <= 0) this.boomLight.intensity = 0; }
    for (let i = this.sprays.length - 1; i >= 0; i--) {
      const s = this.sprays[i]; s.t -= dt; if (s.t <= 0) { this.sprays.splice(i, 1); continue; }
      s.acc += dt * 40;
      while (s.acc >= 1) { s.acc -= 1;
        this.spawn({ pos: s.pos, vel: new THREE.Vector3((Math.random() - 0.5) * 1.4, 7 + Math.random() * 2.5, (Math.random() - 0.5) * 1.4), life: 1.5, size: [0.18, 0.55], color: [0xf2fbff, 0xc8dff0], alpha: 0.75, g: 9.8, floor: s.pos.y });
      }
    }
    this.shake = Math.max(0, this.shake - dt * 1.6);
  }
}
