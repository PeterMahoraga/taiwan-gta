import * as THREE from 'three';
import { CAMERA } from '../config/camera.js';
// Driving camera (docs/SA-STYLE-SPEC.md section 9). Modes, cycled with C:
//   near / far chase: behind and above the car, pulls back with speed
//   (6 m → 10 m), swings round late in turns; Rapier spring arm keeps it
//   out of walls (it never ends up further than the first hit).
//   roof: just above the roof, looking down the road.
//   first: driver's seat (left-hand drive, as in Taiwan).
//   cinematic: a fixed camera by the roadside ahead of the car; moves on
//   when the car is far past it or something blocks the view.
// Hold B to look back in the chase modes. Mouse drag turns the chase camera
// for a moment, then it swings back behind the car.
const MODES = ['near', 'far', 'roof', 'first', 'cinematic'];
export const MODE_NAMES = { near: '近距追車', far: '遠距追車', roof: '車頂', first: '第一人稱', cinematic: '電影鏡頭' };
const wrap = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const _fwd = new THREE.Vector3(), _v = new THREE.Vector3(), _w = new THREE.Vector3();

export class ChaseCamera {
  constructor(camera) {
    this.camera = camera; this.mode = 'near';
    this.yaw = null; this.dist = CAMERA.chase.near.min; this.dragYaw = 0; this.dragIdle = 0;
    this.cine = null; this.lookBack = false;
  }
  get modeName() { return MODE_NAMES[this.mode]; }
  cycle() { this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]; this.cine = null; return this.mode; }
  reset() { this.yaw = null; this.cine = null; this.dragYaw = 0; this.arm = undefined; }
  drag(dx) { this.dragYaw -= dx; this.dragIdle = 0; }
  // car: THREE.Object3D (the drawn car), speed m/s, ray(origin, dir, len) ->
  // Rapier hit or null (the caller excludes the car's own body).
  // Returns { target, hit } so main.js can count camera violations.
  update(dt, car, speed, ray) {
    const cam = this.camera, C = CAMERA.chase;
    car.updateMatrixWorld();   // this frame's pose, not last frame's
    _fwd.set(0, 0, 1).applyQuaternion(car.quaternion); _fwd.y = 0;
    if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, 1); _fwd.normalize();
    const carYaw = Math.atan2(_fwd.x, _fwd.z);
    const sc = this.scale || 1;   // a long vehicle (bus): further back and higher
    const target = new THREE.Vector3().copy(car.position).add(_v.set(0, C.targetHeight * sc, 0));
    if (this.mode === 'near' || this.mode === 'far') {
      const m = C[this.mode];
      const behind = carYaw + Math.PI + (this.lookBack ? Math.PI : 0);
      if (this.yaw === null) this.yaw = behind;
      // lag: slow at a crawl, quicker at speed, so turns swing the view late
      const k = C.swingRate + speed * C.swingRatePerMs;
      this.yaw += wrap(behind - this.yaw) * Math.min(1, dt * k);
      this.dragIdle += dt;
      if (this.dragIdle > C.dragHold) this.dragYaw *= Math.max(0, 1 - dt * 2.5);
      const want = (m.min + (m.max - m.min) * Math.min(1, speed / C.fullPullSpeed)) * sc;
      this.dist += (want - this.dist) * Math.min(1, dt * 1.5);
      const yaw = this.yaw + this.dragYaw;
      const dir = _w.set(Math.sin(yaw) * Math.cos(m.pitch), Math.sin(m.pitch), Math.cos(yaw) * Math.cos(m.pitch));
      const hit = ray(target, dir, this.dist);
      // spring arm: snaps in at once when something is in the way, eases
      // back out when it clears. The camera rides with the car (offset from
      // the target, not a lagging world position), so it stays 6-10 m back.
      const free = hit ? Math.max(C.minArm, hit.timeOfImpact - C.wallGap) : this.dist;
      if (this.arm === undefined || free < this.arm) this.arm = free;
      else this.arm += (free - this.arm) * Math.min(1, dt * 3);
      cam.position.copy(target).addScaledVector(dir, this.arm);
      const gy = this.groundAt ? this.groundAt(cam.position.x, cam.position.z) : 0;
      if (cam.position.y < gy + 0.55) cam.position.y = gy + 0.55;
      cam.lookAt(target);
      return { target, hit };
    }
    this.yaw = null; this.arm = undefined;
    if (this.mode === 'roof' || this.mode === 'first') {
      const p = this.mode === 'roof' ? C.roof : C.first;
      cam.position.copy(car.localToWorld(_v.set(p.eye[0], p.eye[1], p.eye[2])));
      cam.lookAt(car.localToWorld(_v.set(p.look[0], p.look[1], p.look[2])));
      return { target, hit: null };
    }
    // cinematic: fixed roadside spot ahead of the car
    const needNew = !this.cine || this.cine.distanceTo(car.position) > C.cinematic.maxDist ||
      (() => { const d = target.clone().sub(this.cine), l = d.length(); const h = ray(this.cine, d.normalize(), l); return h && h.timeOfImpact < l - 1; })();
    if (needNew) {
      const side = new THREE.Vector3(_fwd.z, 0, -_fwd.x).multiplyScalar(C.cinematic.side * (Math.random() < 0.5 ? 1 : -1));
      this.cine = car.position.clone().addScaledVector(_fwd, C.cinematic.ahead + speed * C.cinematic.aheadPerMs).add(side);
      this.cine.y = car.position.y + C.cinematic.height;
      // pull in toward the road if a building is in the way
      const d = this.cine.clone().sub(target), l = d.length(); d.normalize();
      const h = ray(target, d, l);
      if (h && h.timeOfImpact < l) this.cine = target.clone().addScaledVector(d, Math.max(2, h.timeOfImpact - 0.6));
    }
    cam.position.copy(this.cine);
    cam.lookAt(target);
    return { target, hit: null };
  }
}
