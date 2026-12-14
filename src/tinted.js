import * as THREE from 'three';
import { useHillHaze } from './haze.js';
// MeshStandardMaterial whose per-instance colour only tints the vertices
// marked with attribute `tint` = 1 (a tree's crown, a scooter's body), so the
// other parts (trunk, tyres, seat) keep their own vertex colour. Fog is the
// hills' height haze (src/haze.js), which equals the normal fog at street level.
export function tintedMaterial(params, key){
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, ...params });
  useHillHaze(mat, key, 1, sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float tint;')
      .replace('#include <color_vertex>', `vColor = vec3(1.0);
#ifdef USE_COLOR
  vColor *= color;
#endif
#ifdef USE_INSTANCING_COLOR
  vColor *= mix(vec3(1.0), instanceColor, tint);
#endif`);
  });
  return mat;
}
// Give a geometry a flat vertex colour and tint flag (both needed by tintedMaterial).
export function paint(g, hex, tint){
  const n = g.attributes.position.count, c = new THREE.Color(hex), col = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) { col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(n).fill(tint ? 1 : 0), 1));
  return g;
}
