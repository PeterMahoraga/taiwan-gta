import * as THREE from 'three';
import { WEAPONS } from './config/weapons.js';
// Guns made here in code (boxes and cylinders, no external model) and the
// player's weapon state: which one is out, magazine, reload, rate of fire.
// The gun hangs in the hero's right hand: in the forearm's frame the arm
// runs along -y, so the barrel points along -y and the grip along -z; when
// the arm is raised to aim, -y is forward and -z is down.
const metal = new THREE.MeshStandardMaterial({ color: 0x34383e, roughness: 0.38, metalness: 0.6 });
const dark = new THREE.MeshStandardMaterial({ color: 0x0f1012, roughness: 0.7, metalness: 0.3 });
const grip = new THREE.MeshStandardMaterial({ color: 0x2a2420, roughness: 0.85 });
function part(geo, mat, x, y, z, rx = 0){ const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.x = rx; m.castShadow = true; return m; }
function pistol(){
  const g = new THREE.Group(); g.name = 'gun-pistol';
  g.add(part(new THREE.BoxGeometry(0.034, 0.2, 0.042), metal, 0, -0.1, 0.035));            // slide
  g.add(part(new THREE.BoxGeometry(0.03, 0.16, 0.026), dark, 0, -0.085, 0.004));            // frame
  g.add(part(new THREE.BoxGeometry(0.03, 0.045, 0.11), grip, 0, 0.0, -0.045, -0.25));       // grip
  g.add(part(new THREE.BoxGeometry(0.008, 0.05, 0.03), dark, 0, -0.03, -0.018));            // trigger guard
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, -0.215, 0.035); g.add(muzzle);
  g.userData.muzzle = muzzle; return g;
}
function smg(){
  const g = new THREE.Group(); g.name = 'gun-smg';
  g.add(part(new THREE.BoxGeometry(0.046, 0.3, 0.07), metal, 0, -0.1, 0.035));             // receiver
  const barrel = part(new THREE.CylinderGeometry(0.013, 0.013, 0.16, 8), dark, 0, -0.32, 0.045); g.add(barrel);
  g.add(part(new THREE.BoxGeometry(0.03, 0.05, 0.2), dark, 0, -0.07, -0.09, -0.12));       // magazine
  g.add(part(new THREE.BoxGeometry(0.032, 0.045, 0.1), grip, 0, 0.04, -0.04, -0.25));      // grip
  g.add(part(new THREE.BoxGeometry(0.02, 0.2, 0.02), dark, 0, 0.13, 0.03));                // folded stock
  g.add(part(new THREE.BoxGeometry(0.012, 0.03, 0.03), dark, 0, -0.22, 0.08));             // front sight
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, -0.41, 0.045); g.add(muzzle);
  g.userData.muzzle = muzzle; return g;
}
export class PlayerWeapons{
  constructor(hero){
    const el = hero.parts.armR.el;
    this.guns = [null, pistol(), smg()];
    for (const g of this.guns) if (g) { g.position.set(0, -0.31, 0.0); g.scale.setScalar(1.5); g.visible = false; el.add(g); }
    this.index = 0;
    this.ammo = WEAPONS.map(w => w.mag || 0);              // rounds in the magazine
    this.reserve = WEAPONS.map(w => (w.mag || 0) * 3);     // spare rounds carried (pickups add more)
    this.cool = 0; this.reloadT = 0; this.trigger = false; this.triggerWas = false;
  }
  get w(){ return WEAPONS[this.index]; }
  get gun(){ return this.guns[this.index]; }
  set(i){ if (i < 0 || i >= WEAPONS.length || i === this.index) return; this.index = i; this.reloadT = 0; this.cool = 0.15; this.show(true); }
  show(on){ this.guns.forEach((g, k) => { if (g) g.visible = on && k === this.index; }); }
  // weapon pickup: add spare rounds by weapon id ('pistol'/'smg') or index;
  // returns how many were added (0 for melee / unknown id)
  addAmmo(idOrIndex, n){
    const i = typeof idOrIndex === 'number' ? idOrIndex : WEAPONS.findIndex(w => w.id === idOrIndex);
    if (i < 0 || i >= WEAPONS.length || !WEAPONS[i].mag || !(n > 0)) return 0;
    this.reserve[i] += Math.round(n); return Math.round(n);
  }
  ammoState(){ return WEAPONS.map((w, i) => ({ id: w.id, mag: this.ammo[i], reserve: this.reserve[i] })); }
  reload(){
    const w = this.w;
    if (!w.mag || this.reloadT > 0 || this.ammo[this.index] >= w.mag || this.reserve[this.index] <= 0) return false;
    this.reloadT = w.reload; return true;
  }
  // move rounds reserve -> magazine (called when the reload timer ends);
  // a short reserve only partly fills the magazine, SA-style
  finishReload(){
    const w = this.w, i = this.index;
    const take = Math.min(w.mag - this.ammo[i], this.reserve[i]);
    this.ammo[i] += take; this.reserve[i] -= take;
  }
  muzzleWorld(out = new THREE.Vector3()){ const g = this.gun; return g ? g.userData.muzzle.getWorldPosition(out) : null; }
  // returns how many shots to fire this frame, and whether the trigger clicked on empty
  // latched: a click that went down and up between two frames still counts
  step(dt, latched = false){
    const w = this.w, press = latched || (this.trigger && !this.triggerWas); this.triggerWas = this.trigger;
    this.cool = Math.max(0, this.cool - dt);
    if (this.reloadT > 0) { this.reloadT -= dt; if (this.reloadT <= 0) { this.reloadT = 0; this.finishReload(); } return { shots: 0 }; }
    const want = w.auto ? (this.trigger || press) : press;
    if (!want || this.cool > 0) return { shots: 0 };
    if (w.mag && this.ammo[this.index] <= 0) {
      if (this.reserve[this.index] > 0) { this.reloadT = w.reload; return { shots: 0, empty: true, reloading: true }; }
      this.cool = 0.25;   // dry click, no reload coming: find an ammo pickup
      return { shots: 0, empty: true, noAmmo: true };
    }
    this.cool = 1 / w.rate;
    if (w.mag) { this.ammo[this.index]--; if (this.ammo[this.index] === 0 && this.reserve[this.index] > 0) this.reloadT = w.reload; }
    return { shots: 1, reloading: this.reloadT > 0 };
  }
  hudText(){
    const w = this.w;
    if (!w.mag) return w.name;
    if (this.reloadT > 0) return w.name + '　換彈中…';
    if (this.ammo[this.index] <= 0 && this.reserve[this.index] <= 0) return w.name + '　沒子彈（撿彈藥）';
    return w.name + '　' + this.ammo[this.index] + ' / ' + this.reserve[this.index];
  }
}
