import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
// Self-made low-poly aircraft (no outside models): a twin-jet airliner of a
// made-up airline, a light utility helicopter and a single-engine fighter.
// Built from lathe (round fuselages), extruded planforms (wings, fins) and
// boxes / cylinders, vertex coloured, merged per material.
// Frame: x = left, y = up, z = forward; y = 0 is the bottom of the wheels
// or skids, so a model put at ground height stands on it.

// collects parts per material key with a colour each, then merges
class Kit {
  constructor(){ this.parts = new Map(); }
  add(key, geo, color, m){
    geo = geo.index ? geo.toNonIndexed() : geo;
    if(m) geo.applyMatrix4(m);
    geo.deleteAttribute('uv');
    const c = new THREE.Color(color), n = geo.attributes.position.count, a = new Float32Array(n * 3);
    for(let i = 0; i < n; i++){ a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
    if(!this.parts.has(key)) this.parts.set(key, []);
    this.parts.get(key).push(geo);
    return geo;
  }
  build(mats){
    const g = new THREE.Group();
    for(const [k, list] of this.parts){
      const mesh = new THREE.Mesh(mergeGeometries(list, false), mats[k]);
      mesh.castShadow = k !== 'glass'; mesh.receiveShadow = k === 'body';
      g.add(mesh);
    }
    return g;
  }
}
const M = () => new THREE.Matrix4();
const at = (x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  M().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
// round body along z from a profile [[z, radius], ...] (z increasing), lathe turned to lie along z
function fuselage(profile, seg = 16, squash = 1){
  const pts = profile.map(([z, r]) => new THREE.Vector2(Math.max(r, 0.001), z));
  const g = new THREE.LatheGeometry(pts, seg);
  g.applyMatrix4(M().makeRotationX(Math.PI / 2));   // lathe axis y -> z (points at +z map to -y, fix below)
  g.applyMatrix4(M().makeScale(1, -1, -1));          // back to z increasing forward
  g.applyMatrix4(M().makeScale(1, squash, 1));
  return g;
}
// flat planform (outline in (span x, chord z)) extruded to a thickness, lying in the x-z plane
function plate(outline, thick){
  const s = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, z)));
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false });
  g.applyMatrix4(M().makeRotationX(Math.PI / 2));   // shape xy -> xz, extrusion along -y
  g.applyMatrix4(M().makeTranslation(0, thick / 2, 0));
  return g;
}
// vertical fin: outline in (height y, chord z), extruded in x
function fin(outline, thick){
  const s = new THREE.Shape(outline.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false });
  g.applyMatrix4(M().makeRotationY(-Math.PI / 2));  // shape x -> z, extrusion -> x
  g.applyMatrix4(M().makeTranslation(thick / 2, 0, 0));
  return g;
}
const cyl = (r0, r1, h, seg = 12) => new THREE.CylinderGeometry(r0, r1, h, seg);
const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);

let shared = null;
function materials(){
  if(shared) return shared;
  shared = {
    body: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.25 }),
    dark: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.2 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x24333f, roughness: 0.18, metalness: 0.1, envMapIntensity: 0.45, transparent: true, opacity: 0.9 }),
    light: new THREE.MeshBasicMaterial({ vertexColors: true }),
  };
  return shared;
}
function textDecal(lines, w, h, opt = {}){
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = Math.round(1024 * h / w);
  const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height);
  g.textAlign = opt.align || 'left'; g.textBaseline = 'middle';
  for(const [t, size, color, y] of lines){ g.fillStyle = color; g.font = `bold ${Math.round(size * cv.height)}px "Noto Sans TC","Microsoft JhengHei",sans-serif`; g.fillText(t, opt.align === 'center' ? cv.width / 2 : 8, y * cv.height); }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.5, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
}

// ---- airliner: about 44 m long, 35 m span, made-up airline 藍鵲航空 ----------------
export const AIRLINER_NAME = '藍鵲航空';
export function airlinerModel(){
  const K = new Kit(), mt = materials();
  const W = 0xf2f3f4, B = 0x1f4f9a, Bl = 0x3d86c8, G = 0x9aa0a6, D = 0x2a2d31;
  const R = 2.0, y0 = 3.05;   // fuselage radius, centre height
  const prof = [[-21.6, 0.25], [-20, 0.7], [-17, 1.45], [-13, 1.95], [-9, R], [14, R], [17.5, 1.85], [19.6, 1.45], [21.0, 0.95], [21.9, 0.35], [22.2, 0.02]];
  K.add('body', fuselage(prof, 20), W, at(0, y0, 0));
  // belly in blue: a slightly larger lower half-shell
  const belly = fuselage(prof.map(([z, r]) => [z, r * 1.006]), 20);
  const pos = belly.attributes.position; for(let i = 0; i < pos.count; i++) if(pos.getY(i) > -0.55) pos.setY(i, -0.55);
  K.add('body', belly, B, at(0, y0, 0));
  // cheat line and windows
  K.add('body', box(R * 2.03, 0.32, 33), Bl, at(0, y0 + 0.15, 0.5));
  K.add('glass', box(R * 2.04, 0.36, 28), 0x000000, at(0, y0 + 0.7, 0.8));
  K.add('glass', fuselage([[19.0, 0.6], [20.4, 1.2], [21.0, 0.9]], 12, 0.5), 0x000000, at(0, y0 + 0.85, 0));
  // wings (swept), centre box under the fuselage
  const wing = [[0, 3], [16.5, -6.5], [17.5, -8], [16.8, -9.2], [0, -4.2]];
  for(const s of [1, -1]){
    K.add('body', plate(wing.map(([x, z]) => [x * s, z]), 0.45), W, at(s * 1.6, y0 - 1.25, 1.5, 0, 0, s * 0.09));
    K.add('body', box(0.3, 0.9, 1.0), B, at(s * 19.0, y0 + 0.1 + 0.45, -6.9));                     // winglet
    // engine under the wing
    K.add('body', fuselage([[-2.4, 0.9], [-1.8, 1.05], [1.6, 1.1], [2.2, 1.02]], 16), W, at(s * 5.8, y0 - 2.25, 3.4));
    K.add('dark', cyl(0.85, 0.85, 0.2, 16), D, at(s * 5.8, y0 - 2.25, 5.62, Math.PI / 2));
    K.add('dark', cyl(0.55, 0.3, 1.0, 12), G, at(s * 5.8, y0 - 2.25, 0.7, Math.PI / 2));
    K.add('body', box(0.35, 1.2, 3.0), W, at(s * 5.8, y0 - 1.3, 3.6));                                  // pylon
    // horizontal tail
    K.add('body', plate([[0, 0.8], [6.2, -2.4], [6.2, -3.6], [0, -2.6]].map(([x, z]) => [x * s, z]), 0.28), W, at(s * 0.5, y0 + 0.4, -17.2));
  }
  K.add('body', box(3.2, 1.1, 6.5), W, at(0, y0 - 1.6, 1.0));            // wing box fairing
  // fin in airline blue
  K.add('body', fin([[0, 0], [-5.2, 7.6], [-7.6, 7.6], [-7.2, 0]], 0.36), B, at(0, y0 + 1.4, -14.2));
  // landing gear (a group of its own so it can be raised)
  const GK = new Kit();
  for(const s of [1, -1]){
    GK.add('dark', cyl(0.12, 0.12, 2.3, 8), G, at(s * 3.6, 1.6, 0.2));
    for(const dz of [-0.55, 0.55]) GK.add('dark', cyl(0.56, 0.56, 0.4, 14), D, at(s * 3.6 + s * 0.2, 0.56, 0.2 + dz, 0, 0, Math.PI / 2));
  }
  GK.add('dark', cyl(0.1, 0.1, 2.1, 8), G, at(0, 1.4, 15.2));
  GK.add('dark', cyl(0.38, 0.38, 0.5, 12), D, at(0, 0.38, 15.2, 0, 0, Math.PI / 2));
  // nav lights (red left, green right, white tail)
  K.add('light', box(0.25, 0.25, 0.25), 0xff2020, at(19.0, y0 - 0.6, -7.8));
  K.add('light', box(0.25, 0.25, 0.25), 0x20ff40, at(-19.0, y0 - 0.6, -7.8));
  K.add('light', box(0.2, 0.2, 0.2), 0xffffff, at(0, y0, -21.8));
  const g = K.build(mt);
  const gear = GK.build(mt); g.add(gear);
  // the airline's name on both sides
  const name = textDecal([[AIRLINER_NAME, 0.55, '#1f4f9a', 0.36], ['BLUE MAGPIE AIR', 0.3, '#3d86c8', 0.8]], 12, 2.2);
  for(const s of [1, -1]){
    const q = new THREE.Mesh(new THREE.PlaneGeometry(12, 2.2), name);
    q.position.set(s * (R + 0.04), y0 + 1.2, 5); q.rotation.y = s * Math.PI / 2; g.add(q);
  }
  g.userData = { gear, wheelY: 0 };
  return g;
}

// ---- helicopter: light utility, about 12.5 m with the rotor ------------------------
export function heliModel(){
  const K = new Kit(), mt = materials();
  const W = 0xeef0f2, R = 0xc8202a, D = 0x24272b, G = 0x8d9399;
  // the physics centre (src/flight.js) is 1.32 m above the skids; the cabin sits a little above it
  const y0 = 1.5;
  K.add('body', fuselage([[-2.2, 0.55], [-1.2, 1.05], [0.4, 1.2], [1.6, 1.12], [2.4, 0.8], [2.9, 0.25]], 18, 1.05), W, at(0, y0, 0));
  K.add('body', box(2.28, 0.32, 4.0), R, at(0, y0 - 0.2, 0.3));                       // red stripe
  K.add('glass', fuselage([[1.2, 0.95], [2.1, 1.0], [2.7, 0.68], [3.0, 0.15]], 16, 1.0), 0x000000, at(0, y0 + 0.18, 0, 0, 0, 0));
  K.add('glass', box(2.32, 0.6, 1.2), 0x000000, at(0, y0 + 0.4, -0.2));               // cabin side windows
  K.add('body', cyl(0.32, 0.18, 5.2, 10), W, at(0, y0 + 0.55, -4.4, Math.PI / 2));    // tail boom
  K.add('body', fin([[0, 0], [-0.6, 1.7], [-1.3, 1.7], [-1.0, 0]], 0.14), R, at(0, y0 + 0.55, -6.3));
  K.add('body', plate([[-1.1, 0.3], [1.1, 0.3], [1.1, -0.3], [-1.1, -0.3]], 0.08), W, at(0, y0 + 0.5, -5.6));
  K.add('dark', box(1.0, 0.5, 1.7), G, at(0, y0 + 1.05, -0.4));                     // engine cowl
  K.add('dark', cyl(0.12, 0.12, 0.4, 8), D, at(0, y0 + 1.35, -0.2));                   // mast
  // skids
  for(const s of [1, -1]){
    K.add('dark', cyl(0.07, 0.07, 3.6, 8), D, at(s * 1.15, 0.07, 0.1, Math.PI / 2));
    for(const z of [1.2, -0.9]) K.add('dark', cyl(0.05, 0.05, 0.6, 6), D, at(s * 1.05, 0.33, z, 0, 0, s * 0.35));
  }
  K.add('light', box(0.15, 0.15, 0.15), 0xff2020, at(0, y0 + 2.25, -7.4));
  const g = K.build(mt);
  // rotors (spun in main.js)
  const RK = new Kit();
  for(let i = 0; i < 4; i++) RK.add('dark', box(0.32, 0.05, 5.4), D, at(Math.sin(i * Math.PI / 2) * 2.7, 0, Math.cos(i * Math.PI / 2) * 2.7, 0, i * Math.PI / 2, 0));
  RK.add('dark', cyl(0.25, 0.25, 0.2, 10), G, at(0, 0, 0));
  const rotor = RK.build(mt); rotor.position.set(0, 1.32 + 1.6, -0.2); g.add(rotor);   // flight.js rotor disc height
  const TK = new Kit();
  for(let i = 0; i < 2; i++) TK.add('dark', box(0.04, 1.3, 0.14), D, at(0, 0, 0, i * Math.PI / 2, 0, 0));
  const tail = TK.build(mt); tail.position.set(0.18, y0 + 1.4, -6.95); g.add(tail);
  // a disc that shows the spinning blades as a blur
  const blur = new THREE.Mesh(new THREE.CircleGeometry(5.4, 32), new THREE.MeshBasicMaterial({ color: 0x202326, transparent: true, opacity: 0.0, depthWrite: false, side: THREE.DoubleSide }));
  blur.rotation.x = -Math.PI / 2; blur.position.copy(rotor.position); g.add(blur);
  g.userData = { rotor, tail, blur };
  return g;
}

// ---- fighter: single engine, about 15 m long, 10 m span ----------------------------
export function jetModel(){
  const K = new Kit(), mt = materials();
  const Gr = 0x8b949b, Gd = 0x6f787f, D = 0x2a2e33;
  const y0 = 2.0;
  K.add('body', fuselage([[-7.2, 0.62], [-6.6, 0.72], [-3, 0.95], [1, 1.0], [3.6, 0.82], [6, 0.5], [7.6, 0.14], [8.1, 0.02]], 18, 0.95), Gr, at(0, y0, 0));
  K.add('dark', cyl(0.6, 0.66, 1.0, 14), D, at(0, y0, -7.6, Math.PI / 2));             // nozzle
  K.add('body', box(1.4, 0.9, 3.4), Gd, at(0, y0 - 0.85, 1.6));                         // intake
  K.add('dark', box(1.2, 0.7, 0.1), 0x111111, at(0, y0 - 0.85, 3.32));
  K.add('glass', fuselage([[1.6, 0.05], [2.6, 0.45], [4.2, 0.5], [5.4, 0.2]], 14, 1.2), 0x000000, at(0, y0 + 0.65, 0));
  for(const s of [1, -1]){
    K.add('body', plate([[0.6, 1.8], [4.8, -1.6], [4.8, -2.6], [0.6, -3.2]].map(([x, z]) => [x * s, z]), 0.18), Gr, at(0, y0 - 0.1, -0.2));
    K.add('body', plate([[0.5, -4.6], [3.0, -6.4], [3.0, -7.2], [0.5, -7.2]].map(([x, z]) => [x * s, z]), 0.12), Gd, at(0, y0 - 0.15, 0));
    K.add('dark', cyl(0.08, 0.08, 2.4, 6), D, at(s * 4.85, y0 - 0.1, -1.4, Math.PI / 2)); // wingtip rail
  }
  K.add('body', fin([[0, 0], [-2.0, 2.9], [-3.0, 2.9], [-3.4, 0]], 0.14), Gd, at(0, y0 + 0.5, -4.0));
  K.add('light', box(0.15, 0.15, 0.15), 0xff2020, at(4.9, y0 - 0.1, -2.3));
  K.add('light', box(0.15, 0.15, 0.15), 0x20ff40, at(-4.9, y0 - 0.1, -2.3));
  const g = K.build(mt);
  const GK = new Kit();
  GK.add('dark', cyl(0.07, 0.07, 1.6, 8), 0x9aa0a6, at(0, 1.2, 4.6));
  GK.add('dark', cyl(0.3, 0.3, 0.22, 12), D, at(0, 0.3, 4.6, 0, 0, Math.PI / 2));
  for(const s of [1, -1]){
    GK.add('dark', cyl(0.09, 0.09, 1.6, 8), 0x9aa0a6, at(s * 1.45, 1.2, -0.9));
    GK.add('dark', cyl(0.36, 0.36, 0.28, 12), D, at(s * 1.45, 0.36, -0.9, 0, 0, Math.PI / 2));
  }
  const gear = GK.build(mt); g.add(gear);
  // afterburner glow
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.55, 3.2, 12, 1, true), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.2, 0.5), transparent: true, opacity: 0, depthWrite: false }));
  flame.rotation.x = -Math.PI / 2; flame.position.set(0, y0, -9.6); g.add(flame);
  g.userData = { gear, flame };
  return g;
}
