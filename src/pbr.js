import * as THREE from 'three';
// CC0 photo PBR textures already in the repo (Poly Haven, see docs/ASSETS.md):
// colour + OpenGL normal + roughness, 1k JPG, repeat-wrapped. Paths stay
// relative (base: './'). In Node (tests) there is no image loader: null.
const SETS = {
  asphalt:  ['textures/polyhaven/asphalt_02/asphalt_02_', 'diff', 'nor_gl', 'rough'],
  concrete: ['textures/polyhaven/concrete_pavement/concrete_pavement_', 'diff', 'nor_gl', 'rough'],
  grass:    ['textures/polyhaven/grass_ground/grass_ground_', 'diff', 'nor_gl', 'rough'],
  brick:    ['textures/polyhaven/brick_wall_001/brick_wall_001_', 'diffuse', 'nor_gl', 'rough'],
  rock:     ['textures/polyhaven/mossy_rock/mossy_rock_', 'diff', 'nor_gl', 'rough'],
};
const cache = new Map();
let loader = null;
export function pbrMaps(name){
  if(typeof window === 'undefined') return null;
  if(cache.has(name)) return cache.get(name);
  loader = loader || new THREE.TextureLoader();
  const [base, d, n, r] = SETS[name];
  const load = (suffix, srgb) => {
    const t = loader.load(base + suffix + '_1k.jpg', undefined, undefined,
      e => console.warn('texture missing', base + suffix, e));
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 16;
    if(srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const maps = { map: load(d, true), normalMap: load(n, false), roughnessMap: load(r, false) };
  cache.set(name, maps);
  return maps;
}
// MeshStandardMaterial options for a PBR set (falls back to the given
// procedural map when images cannot load, e.g. headless tests).
export function pbrOptions(name, fallbackMap, extra = {}){
  const m = pbrMaps(name);
  if(!m) return { map: fallbackMap, ...extra };
  return { map: m.map, normalMap: m.normalMap, roughnessMap: m.roughnessMap, roughness: 1,
    normalScale: new THREE.Vector2(0.8, 0.8), ...extra };
}
