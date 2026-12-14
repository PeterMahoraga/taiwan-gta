import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { tintedMaterial, paint } from './tinted.js';
// Parked 機車 (step-through scooter), made here in code. Facing +z, about
// 1.85 m long, 1.15 m to the mirrors. The body panels take the per-instance
// colour; tyres, seat, floor mat, lights and metal keep their own colours.

function clean(g){ g = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k); return g; }

// side profile of the body (z forward, y up), extruded across x
function bodyProfile(){
  const s = new THREE.Shape();
  s.moveTo(0.50, 0.30);
  s.quadraticCurveTo(0.70, 0.40, 0.70, 0.78);          // front apron, lower curve
  s.quadraticCurveTo(0.68, 1.02, 0.56, 1.10);          // up to the steering head
  s.lineTo(0.47, 1.08);
  s.quadraticCurveTo(0.42, 0.80, 0.32, 0.46);          // leg shield back
  s.lineTo(-0.18, 0.42);                               // floorboard
  s.quadraticCurveTo(-0.26, 0.66, -0.34, 0.72);        // up to the under-seat body
  s.lineTo(-0.80, 0.80);
  s.quadraticCurveTo(-0.98, 0.76, -0.96, 0.60);        // tail
  s.quadraticCurveTo(-0.86, 0.44, -0.62, 0.40);
  s.lineTo(-0.40, 0.30);
  s.lineTo(0.50, 0.30);
  return s;
}
function extrudeX(shape, width, bevel){
  const g = new THREE.ExtrudeGeometry(shape, { depth: width - 2 * bevel, bevelEnabled: true, bevelThickness: bevel,
    bevelSize: bevel, bevelSegments: 1, curveSegments: 3 });
  g.translate(0, 0, -(width - 2 * bevel) / 2);
  g.rotateY(-Math.PI / 2); // shape x -> world z
  return g;
}
function wheel(z){
  const tyre = new THREE.CylinderGeometry(0.265, 0.265, 0.11, 10); tyre.rotateZ(Math.PI / 2); tyre.translate(0, 0.265, z);
  const rim = new THREE.CylinderGeometry(0.15, 0.15, 0.115, 8, 1, true); rim.rotateZ(Math.PI / 2); rim.translate(0, 0.265, z);
  return [paint(clean(tyre), 0x1b1b1d, false), paint(clean(rim), 0x9a9da2, false)];
}

let geo = null;
export function scooterGeometry(){
  if (geo) return geo;
  const parts = [];
  parts.push(paint(clean(extrudeX(bodyProfile(), 0.34, 0.05)), 0xffffff, true));
  // floor mat between the shields (dark rubber)
  const mat = new THREE.BoxGeometry(0.3, 0.03, 0.5); mat.translate(0, 0.475, 0.07); parts.push(paint(clean(mat), 0x2a2a2c, false));
  // seat: rounded, black
  const seat = new THREE.CapsuleGeometry(0.15, 0.5, 2, 6); seat.rotateX(Math.PI / 2); seat.scale(1.05, 0.5, 1); seat.translate(0, 0.86, -0.52);
  parts.push(paint(clean(seat), 0x1e1e20, false));
  parts.push(...wheel(0.62), ...wheel(-0.68));
  // front fork, steering column, handlebar with grips, headlight, mirrors
  const fork = new THREE.CylinderGeometry(0.03, 0.03, 0.62, 4, 1, true); fork.rotateX(-0.32); fork.translate(0, 0.6, 0.63);
  parts.push(paint(clean(fork), 0x6b6e73, false));
  const bar = new THREE.CylinderGeometry(0.018, 0.018, 0.66, 4, 1, true); bar.rotateZ(Math.PI / 2); bar.translate(0, 1.16, 0.5);
  parts.push(paint(clean(bar), 0x2b2c2f, false));
  const head = new THREE.BoxGeometry(0.3, 0.12, 0.16); head.translate(0, 1.15, 0.53); parts.push(paint(clean(head), 0xffffff, true));
  const lamp = new THREE.BoxGeometry(0.18, 0.06, 0.04); lamp.translate(0, 1.15, 0.62); parts.push(paint(clean(lamp), 0xf4f1e6, false));
  for (const sx of [-1, 1]) {
    const stem = new THREE.CylinderGeometry(0.008, 0.008, 0.22, 3, 1, true); stem.rotateZ(sx * 0.35); stem.translate(sx * 0.27, 1.28, 0.48);
    const mir = new THREE.CylinderGeometry(0.05, 0.05, 0.015, 6); mir.rotateX(Math.PI / 2); mir.translate(sx * 0.31, 1.39, 0.48);
    parts.push(paint(clean(stem), 0x2b2c2f, false), paint(clean(mir), 0x2b2c2f, false));
  }
  const tail = new THREE.BoxGeometry(0.2, 0.06, 0.03); tail.translate(0, 0.72, -0.97); parts.push(paint(clean(tail), 0xb0161c, false));
  // muffler on the right
  const muf = new THREE.CylinderGeometry(0.05, 0.05, 0.42, 5); muf.rotateX(Math.PI / 2); muf.translate(0.2, 0.36, -0.55);
  parts.push(paint(clean(muf), 0x5d6065, false));
  // side stand: parked scooters lean a little to the left
  geo = mergeGeometries(parts, false);
  geo.rotateZ(0.06);
  geo.computeBoundingSphere();
  return geo;
}
let m = null;
export function scooterMaterial(){ return m || (m = tintedMaterial({ roughness: 0.42, metalness: 0.08 }, 'scooter-v1')); }
