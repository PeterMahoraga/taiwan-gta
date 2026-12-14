import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
// Drivable player car from the Kenney Car Kit (CC0). Wheel positions,
// wheel radius and chassis size are read from the model's own nodes
// (wheel-front-left / -right, wheel-back-left / -right, body), so the
// Rapier vehicle matches what is drawn. Kenney cars face +z (front wheels
// at +z), the same as the procedural cars.
export const KENNEY_SCALE = 1.55;   // Kenney units -> metres (sedan ≈ 3.95 m long)
// Kenney's toy cars are wide for their length: at 1.55 the sedan would be
// 2.33 m wide and scrape both walls of a 3 m Taipei alley. Narrow it to a
// real compact car (≈1.86 m) so it fits the lanes and 巷弄.
export const KENNEY_WIDTH = 0.8;
const DIR = 'models/kenney-car-kit/Models/GLB format/';
let loader = null;
export function kenneyLoader(){
  if(loader) return loader;
  loader = new GLTFLoader();
  const draco = new DRACOLoader(); draco.setDecoderPath('draco/');
  loader.setDRACOLoader(draco);
  return loader;
}
const WHEELS = ['wheel-front-left','wheel-front-right','wheel-back-left','wheel-back-right'];
export async function loadDrivableCar(file = 'sedan.glb'){
  const gltf = await kenneyLoader().loadAsync(DIR + file);
  const model = gltf.scene;
  model.scale.set(KENNEY_SCALE * KENNEY_WIDTH, KENNEY_SCALE, KENNEY_SCALE);
  const group = new THREE.Group();
  group.add(model);
  model.updateMatrixWorld(true);
  const wheels = WHEELS.map(n => model.getObjectByName(n));
  if(wheels.some(w => !w)) throw new Error('wheel nodes missing in ' + file);
  const body = model.getObjectByName('body');
  // wheel centres and radius in car space (metres)
  const wheelPos = wheels.map(w => w.getWorldPosition(new THREE.Vector3()));
  const wb = new THREE.Box3().setFromObject(wheels[0]);
  const wheelRadius = (wb.max.y - wb.min.y) / 2;
  const bb = new THREE.Box3().setFromObject(body || model);
  for(const w of wheels) w.rotation.order = 'YXZ';   // steer (y) then spin (x)
  group.traverse(o => { if(o.isMesh){ o.castShadow = true; o.receiveShadow = true; } });
  const size = bb.getSize(new THREE.Vector3());
  return {
    group, wheels, wheelPos, wheelRadius, body: null,   // body:null = no box-dent rebuild
    doors: [], bumpers: [], steering: new THREE.Object3D(),
    length: size.z, width: size.x, height: bb.max.y,
    // chassis box (car space): bottom 0.3 m above the wheel bottoms
    chassis: { hx: size.x / 2 * 0.92, hz: size.z / 2 * 0.95, y0: Math.max(0.3, wheelRadius * 0.7), y1: bb.max.y * 0.8 },
    kenney: file,
  };
}
