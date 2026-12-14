import * as THREE from 'three';
import { inWaterBody } from './water.js';
// Water look: a tiling wave normal map (made here from sums of sines, no
// downloaded texture) scrolled in two directions, low roughness so the sky
// environment reflects. Swimming: water polygons only (OSM ditches are drawn 5 m wide and are too small).
function waveNormals(size = 128){
  const h = new Float32Array(size * size), TAU = Math.PI * 2;
  const waves = [[1, 0, 1], [0, 1, 0.8], [1, 1, 0.6], [2, -1, 0.45], [-3, 2, 0.3], [4, 3, 0.22], [5, -4, 0.15]];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let v = 0; for (const [a, b, w] of waves) v += w * Math.sin(TAU * (a * x + b * y) / size + a * 1.7 + b * 0.9);
    h[y * size + x] = v;
  }
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const hx = h[y * size + (x + 1) % size] - h[y * size + (x + size - 1) % size];
    const hy = h[((y + 1) % size) * size + x] - h[((y + size - 1) % size) * size + x];
    const nx = -hx * 0.9, ny = -hy * 0.9, l = Math.hypot(nx, ny, 1), i = (y * size + x) * 4;
    d[i] = (nx / l * 0.5 + 0.5) * 255; d[i + 1] = (ny / l * 0.5 + 0.5) * 255; d[i + 2] = (1 / l * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
let shared = null;
export function waterMaterial(){
  if (shared) return shared;
  const n = waveNormals();
  shared = new THREE.MeshStandardMaterial({ color: 0x1f5878, roughness: 0.06, metalness: 0.15,
    normalMap: n, normalScale: new THREE.Vector2(0.55, 0.55), transparent: true, opacity: 0.9, envMapIntensity: 1.2 });
  n.repeat.set(2.5, 2.5); // water UVs: 16 m per unit on ponds, 5 m wide strips on ditches
  return shared;
}
export function animateWater(t){
  if (!shared) return;
  shared.normalMap.offset.set((t * 0.021) % 1, (t * 0.013) % 1);
}
export function swimWaterAt(x, z, bodies){
  for (const b of bodies || []) {
    if (b.polyline && (b.width ?? 0) <= 5) continue; // drawn ditches are 5 m strips
    if (inWaterBody(x, z, b)) return b;
  }
  return null;
}
