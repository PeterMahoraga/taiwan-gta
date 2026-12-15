import * as THREE from 'three';
import { concreteTexture } from './textures.js';
import { CCK } from './config/aviation.js';

// A hardened aircraft shelter (the concrete arches fighters stand in at
// 清泉崗): a half barrel over the stand, closed at the back, open toward the
// taxiway, with a darker blast apron in front. Built when the fighter in it is
// set on the ground (src/aviationGame.js settle), so the ground height is
// known. Colliders: both sides and the back wall, so cars and people can't walk
// through the concrete; the open front lets the fighter roll out.

let MAT = null;
function mats(){
  if (MAT) return MAT;
  const tex = concreteTexture(); tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  MAT = {
    shell: new THREE.MeshStandardMaterial({ color: 0x9c9784, map: tex, roughness: 0.95 }),
    inner: new THREE.MeshStandardMaterial({ color: 0x5d5b55, roughness: 1, side: THREE.BackSide }),
    back: new THREE.MeshStandardMaterial({ color: 0x9c9784, map: tex, roughness: 0.95, side: THREE.DoubleSide }),
    door: new THREE.MeshStandardMaterial({ color: 0x6f7064, roughness: 0.8, metalness: 0.2 }),
    apron: new THREE.MeshStandardMaterial({ color: 0x8a877e, map: tex, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2 }),
  };
  return MAT;
}

// x, z: the fighter's position; y: the ground there; yaw: nose along +(sin, cos)
export function buildShelter(scene, R, world, x, y, z, yaw){
  const S = CCK.shelter, M = mats(), g = new THREE.Group();
  g.position.set(x, y, z); g.rotation.y = yaw;
  // the barrel runs along local +z (the nose); its centre sits back from the fighter
  const half = S.length / 2, cz = -S.back, r = S.radius;
  const arch = new THREE.CylinderGeometry(r, r, S.length, 28, 1, true, -Math.PI / 2, Math.PI);
  arch.rotateX(-Math.PI / 2); arch.scale(1, S.rise, 1);
  // texture repeats along the concrete in metres
  const uv = arch.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.PI * r / 6, uv.getY(i) * S.length / 6);
  const shell = new THREE.Mesh(arch, M.shell); shell.position.set(0, 0, cz); shell.castShadow = true; shell.receiveShadow = true;
  const inner = new THREE.Mesh(arch, M.inner); inner.position.copy(shell.position); inner.scale.set(0.985, 0.985, 0.999);
  // the back wall (a half disc) and the steel doors folded back at the front
  const back = new THREE.Mesh(new THREE.CircleGeometry(r, 28, 0, Math.PI).scale(1, S.rise, 1), M.back);
  back.position.set(0, 0, cz - half); back.rotation.y = Math.PI; back.castShadow = true;
  g.add(shell, inner, back);
  for (const s of [-1, 1]) {
    const d = new THREE.Mesh(new THREE.BoxGeometry(0.6, r * S.rise * 0.78, 5), M.door);
    d.position.set(s * (r + 0.4), r * S.rise * 0.39, cz + half - 2.2); d.castShadow = true; g.add(d);
  }
  // the blast apron in front of the opening
  const ap = new THREE.Mesh(new THREE.PlaneGeometry(r * 2.2, S.apron).rotateX(-Math.PI / 2), M.apron);
  ap.position.set(0, 0.17, cz + half + S.apron / 2); ap.receiveShadow = true; g.add(ap);
  scene.add(g);
  // colliders: the walls of the barrel (a few slabs per side following the
  // curve) and the back wall
  const q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3();
  const body = world.createRigidBody(R.RigidBodyDesc.fixed());
  const slab = (hx, hy, hz, lx, ly, lz, roll) => {
    e.set(0, yaw, roll, 'YXZ'); q.setFromEuler(e);
    p.set(lx, ly, lz).applyAxisAngle(_up, yaw);
    world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x + p.x, y + p.y, z + p.z).setRotation(q), body);
  };
  const N = 5, H = r * S.rise;
  for (let k = 0; k < N; k++) {
    // arc from the ground (angle 0) up to the top (pi/2), on both sides
    const a0 = k / N * Math.PI / 2, a1 = (k + 1) / N * Math.PI / 2;
    const x0 = r * Math.cos(a0), y0 = H * Math.sin(a0), x1 = r * Math.cos(a1), y1 = H * Math.sin(a1);
    const len = Math.hypot(x1 - x0, y1 - y0) / 2 + 0.3, ang = Math.atan2(y1 - y0, x1 - x0);
    for (const s of [-1, 1]) slab(len, 0.4, half, s * (x0 + x1) / 2, (y0 + y1) / 2, cz, s > 0 ? ang : -ang);
  }
  slab(r, H / 2, 0.4, 0, H / 2, cz - half - 0.2, 0);
  return g;
}
const _up = new THREE.Vector3(0, 1, 0);
