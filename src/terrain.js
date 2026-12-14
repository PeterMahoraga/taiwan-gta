import * as THREE from 'three';
import { pbrMaps } from './pbr.js';
import { hillForest, disposeForest } from './trees.js';
import { HAZE_GLSL } from './haze.js';
import { canopyTexture } from './textures.js';
import { PEAKS, TERRAIN } from './config/terrain.js';
// Hills: heightAt(x,z) in metres (0 = city level). Near the player a 2 km
// mesh and a Rapier heightfield built from the same samples (so wheels and
// feet touch exactly what is drawn); far away a scaled-down backdrop drawn
// behind everything (like the sky) so the mountains show past the fog.
const LON0 = 121.53535, LAT0 = 25.04216, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KZ = 110574;
const peaks = PEAKS.map(p => ({ ...p, x: (p.lon - LON0) * KX, z: -(p.lat - LAT0) * KZ }));
let flatRect = { minX: -900, maxX: 1130, minZ: -1040, maxZ: 630 };
export function setFlatArea(b){ if(b) flatRect = { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ }; }
export const peakList = () => peaks;

// value noise, deterministic
const hash2 = (i, j) => { let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
function vnoise(x, z){
  const i = Math.floor(x), j = Math.floor(z), fx = x - i, fz = z - j;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(i, j), b = hash2(i + 1, j), c = hash2(i, j + 1), d = hash2(i + 1, j + 1);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}
const fbm = (x, z) => 0.65 * vnoise(x / 900, z / 900) + 0.35 * vnoise(x / 410 + 17, z / 410 - 9);
const smooth = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
export function flatMask(x, z){
  const dx = Math.max(flatRect.minX - x, 0, x - flatRect.maxX), dz = Math.max(flatRect.minZ - z, 0, z - flatRect.maxZ);
  return smooth((Math.hypot(dx, dz) - TERRAIN.flatMargin) / TERRAIN.flatBlend);
}
// Real heights: grid from tools/fetch-dem.mjs (Copernicus GLO-30, buildings
// removed), sampled with Catmull-Rom so the 8 m mesh has no 40 m creases.
let dem = null;
export function setDem(buf){
  const h = new Int32Array(buf, 0, 6);
  if (h[0] !== 0x314d4454) throw new Error('dem.bin: bad header');
  dem = { minX: h[1], minZ: h[2], cell: h[3], nx: h[4], nz: h[5], h: new Int16Array(buf, 24, h[4] * h[5]) };
  return dem;
}
export async function loadDem(url = 'data/terrain/dem.bin'){
  try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return setDem(await r.arrayBuffer()); }
  catch (e) { console.warn('terrain: no DEM, hills fall back to the typed-in peaks', e); return null; }
}
export const hasDem = () => !!dem;
const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
function demAt(x, z){
  const fx = (x - dem.minX) / dem.cell, fz = (z - dem.minZ) / dem.cell;
  if (fx < 0 || fz < 0 || fx > dem.nx - 1 || fz > dem.nz - 1) return 0;
  const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
  const g = (a, b) => dem.h[Math.min(dem.nz - 1, Math.max(0, b)) * dem.nx + Math.min(dem.nx - 1, Math.max(0, a))] * 0.25;
  const row = b => cr(g(i - 1, b), g(i, b), g(i + 1, b), g(i + 2, b), tx);
  return Math.max(0, cr(row(j - 1), row(j), row(j + 1), row(j + 2), tz));
}
function peaksAt(x, z){
  let best = 0;
  for (const p of peaks) {
    const d2 = ((x - p.x) ** 2 + (z - p.z) ** 2) / (p.r * p.r);
    if (d2 > 12) continue;
    const c = p.h * Math.exp(-d2); if (c > best) best = c;
  }
  if (best < 0.01) return 0;
  return Math.max(0, best + Math.min(TERRAIN.noise * best, TERRAIN.noiseMax) * fbm(x, z));
}
export function heightAt(x, z){
  const m = flatMask(x, z); if (m <= 0) return 0;
  const v = (dem ? demAt(x, z) : peaksAt(x, z)) * m;
  return v < 0.05 ? 0 : v;
}

// Forest green, darker higher up, grassland near the 1000 m summits, rock
// only on cliffs; patchy brightness so the canopy is not one flat colour.
const C_TOWN = new THREE.Color(0x587632), C_LOW = new THREE.Color(0x3c5a2a), C_MID = new THREE.Color(0x304a22), C_ROCK = new THREE.Color(0x77736a), C_TOP = new THREE.Color(0x7f8a4c);
function patch(x, z){ // smooth value noise, about 0..1, period ~ 300 m
  const f = (a, b) => Math.sin(a * 0.021 + Math.sin(b * 0.013) * 2.1) * Math.sin(b * 0.019 + Math.sin(a * 0.017) * 1.7);
  return 0.5 + 0.35 * f(x, z) + 0.15 * f(z * 2.3 + 91, x * 2.3 - 37);
}
function colorFor(h, slope, out, x = 0, z = 0){
  out.copy(C_LOW).lerp(C_MID, Math.min(1, h / 350));
  if (h > 750) out.lerp(C_TOP, Math.min(1, (h - 750) / 300));
  out.multiplyScalar(0.84 + 0.32 * patch(x, z));
  out.lerp(C_ROCK, Math.min(1, Math.max(0, (slope - 0.75) / 0.45)));
  // the lowest metres (the basin floor past the street data) match the field
  // colour of the base ground there (config OUTSKIRTS)
  if (h < 14) out.lerp(C_TOWN, 1 - Math.max(0, h - 2) / 12);
  return out;
}
// Square grid of n+1 by n+1 samples, row i along z, column j along x.
export function sampleGrid(cx, cz, size, n){
  const h = new Float32Array((n + 1) * (n + 1)); let max = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    const v = heightAt(cx - size / 2 + j * size / n, cz - size / 2 + i * size / n);
    h[i * (n + 1) + j] = v; if (v > max) max = v;
  }
  return { h, max };
}
// Drawn mesh from samples (row-major i*(n+1)+j); flat samples hidden under the city.
export function gridGeometry(cx, cz, size, n, h, yOf = v => v > 0.05 ? v : TERRAIN.hiddenY){
  const g = new THREE.PlaneGeometry(size, size, n, n); g.rotateX(-Math.PI / 2);
  // PlaneGeometry after rotateX(-PI/2): vertex k = i*(n+1)+j with x = -size/2 + j*size/n, z = -size/2 + i*size/n
  const p = g.attributes.position, col = new Float32Array(p.count * 3), c = new THREE.Color(), step = size / n;
  const uv = g.attributes.uv, U = TERRAIN.detail.uvScale;
  for (let k = 0; k < p.count; k++) {
    const i = Math.round((p.getZ(k) + size / 2) / step), j = Math.round((p.getX(k) + size / 2) / step);
    const v = h[i * (n + 1) + j];
    uv.setXY(k, (cx + p.getX(k)) / U, (cz + p.getZ(k)) / U); // world-space UV: no seams between rebuilds
    p.setXYZ(k, cx + p.getX(k), yOf(v), cz + p.getZ(k));
    // slope for colour over +-5 cells (about the DEM's 40 m), as the backdrop sees it
    const j0 = Math.max(0, j - 5), j1 = Math.min(n, j + 5), i0 = Math.max(0, i - 5), i1 = Math.min(n, i + 5);
    const hx = (h[i * (n + 1) + j1] - h[i * (n + 1) + j0]) / ((j1 - j0) * step);
    const hz = (h[i1 * (n + 1) + j] - h[i0 * (n + 1) + j]) / ((i1 - i0) * step);
    colorFor(v, Math.hypot(hx, hz), c, p.getX(k), p.getZ(k)); col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals(); g.computeBoundingSphere();
  return g;
}
// Rapier heightfield: heights column-major, index i + j*(n+1) (i along z, j along x)
export function heightfieldHeights(h, n){
  const out = new Float32Array((n + 1) * (n + 1));
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) { const v = h[i * (n + 1) + j]; out[i + j * (n + 1)] = v > 0.05 ? v : TERRAIN.hiddenY; }
  return out;
}

// Near hills: vertex colour (same as the far backdrop) times CC0 photo
// detail. Grass on gentle ground, mossy rock on steep ground; the photo is
// used for brightness and a little hue only, so the hills keep the backdrop
// green and the seam at the edge of the near mesh does not show. Detail and
// normal map fade out with distance (TERRAIN.detail.fade).
function terrainMaterial(){
  const D = TERRAIN.detail;
  const G = pbrMaps('grass'), R = pbrMaps('rock'), CA = canopyTexture();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  if (G && R) { mat.normalMap = G.normalMap; mat.normalScale.set(D.normal, D.normal); }
  mat.onBeforeCompile = sh => {
    const tex = !!(G && R && CA);
    if (tex) Object.assign(sh.uniforms, { tDetG: { value: G.map }, tDetR: { value: R.map }, tNorR: { value: R.normalMap }, tCanopy: { value: CA } });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vTerrH; varying vec3 vTerrW; varying float vTerrNy;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTerrH = position.y; vTerrW = position; vTerrNy = normal.y;');
    let f = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vTerrH; varying vec3 vTerrW; varying float vTerrNy;\n'
      + (tex ? 'uniform sampler2D tDetG, tDetR, tNorR, tCanopy;\n' : '') + HAZE_GLSL + `
float terrRock(){ return smoothstep(${D.rockFrom.toFixed(3)}, ${D.rockTo.toFixed(3)}, vTerrNy); }
float terrFade(){ return 1.0 - smoothstep(${D.fade[0].toFixed(1)}, ${D.fade[1].toFixed(1)}, distance(vTerrW, cameraPosition)); }
float canopyW(){ float d = distance(vTerrW, cameraPosition);
  return smoothstep(${D.canopy.from[0].toFixed(1)}, ${D.canopy.from[1].toFixed(1)}, d) * smoothstep(${D.canopy.minH[0].toFixed(1)}, ${D.canopy.minH[1].toFixed(1)}, vTerrH); }`)
      .replace('#include <fog_fragment>', '#ifdef USE_FOG\n gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, hazeFactor(vFogDepth, vTerrH, fogNear, fogFar));\n#endif');
    if (tex) {
      f = f.replace('#include <color_fragment>', `#include <color_fragment>
{
  vec2 w = vNormalMapUv;
  const vec3 L = vec3(0.2126, 0.7152, 0.0722);
  vec3 g = 0.5 * (texture2D(tDetG, w).rgb + texture2D(tDetG, w * 0.137 + 0.31).rgb);
  vec3 r = 0.5 * (texture2D(tDetR, w * 0.8).rgb + texture2D(tDetR, w * 0.111 + 0.57).rgb);
  vec3 dg = mix(vec3(dot(g, L)), g, ${D.hue.toFixed(2)}) / ${D.avgG.toFixed(4)};
  vec3 dr = mix(vec3(dot(r, L)), r, ${D.hue.toFixed(2)}) / ${D.avgR.toFixed(4)};
  vec3 d = mix(dg, dr, terrRock());
  // past the trees: tree crowns painted on, so far hills read as forest
  float ca = texture2D(tCanopy, vTerrW.xz / ${D.canopy.uvScale.toFixed(1)}).r / ${(CA ? CA.userData.mean : 1).toFixed(4)};
  float cw = canopyW() * (1.0 - terrRock());
  diffuseColor.rgb *= mix(vec3(1.0), d, terrFade() * (1.0 - cw) * smoothstep(2.0, 12.0, vTerrH)) * mix(1.0, ca, cw * ${D.canopy.strength.toFixed(2)});
}`).replace('#include <normal_fragment_maps>', `
  vec3 mapN = mix(texture2D(normalMap, vNormalMapUv).xyz, texture2D(tNorR, vNormalMapUv * 0.8).xyz, terrRock()) * 2.0 - 1.0;
  mapN.xy *= normalScale * terrFade();
  normal = normalize(tbn * mapN);`);
    }
    sh.fragmentShader = f;
  };
  mat.customProgramCacheKey = () => 'terrain-detail-v3';
  return mat;
}

export class Terrain {
  constructor(scene, RAPIER, world){
    this.scene = scene; this.RAPIER = RAPIER; this.world = world;
    this.mat = terrainMaterial();
    this.quality = 'high'; this.forest = null; this.trunks = [];
    this.forestOn = typeof window !== 'undefined'; // headless tests switch it on when they need it
    this.near = null; this.cx = NaN; this.cz = NaN; this.body = null; this.collider = null;
    this.backdrop = this.buildBackdrop(); scene.add(this.backdrop);
  }
  // place the near mesh + collider around (x,z); cheap when nothing changes
  update(x, z, camera){
    const N = TERRAIN.near, s = N.recenter;
    const cx = Math.round(x / s) * s, cz = Math.round(z / s) * s;
    if (cx !== this.cx || cz !== this.cz) this.rebuild(cx, cz);
    if (camera) { const k = TERRAIN.far.scale; this.backdrop.position.set(camera.position.x * (1 - k), camera.position.y * (1 - k), camera.position.z * (1 - k)); }
  }
  rebuild(cx, cz){
    this.cx = cx; this.cz = cz;
    const N = TERRAIN.near, n = N.size / N.cell;
    if (this.near) { this.scene.remove(this.near); this.near.geometry.dispose(); this.near = null; }
    if (this.forest) { this.scene.remove(this.forest); disposeForest(this.forest); this.forest = null; }
    if (this.collider) { this.world.removeCollider(this.collider, false); this.collider = null; }
    for (const c of this.trunks) this.world.removeCollider(c, false);
    this.trunks = [];
    const { h, max } = sampleGrid(cx, cz, N.size, n);
    this.maxNear = max;
    if (max < 0.3) return; // all flat here: the city ground already covers it
    this.near = new THREE.Mesh(gridGeometry(cx, cz, N.size, n, h), this.mat);
    this.near.receiveShadow = true; this.scene.add(this.near);
    if (this.forestOn) { this.forest = hillForest(cx, cz, heightAt, this.quality); if (this.forest) this.scene.add(this.forest); }
    if (!this.body) this.body = this.world.createRigidBody(this.RAPIER.RigidBodyDesc.fixed());
    const desc = this.RAPIER.ColliderDesc.heightfield(n, n, heightfieldHeights(h, n), { x: N.size, y: 1, z: N.size }).setFriction(1);
    desc.setTranslation(cx, 0, cz);
    this.collider = this.world.createCollider(desc, this.body);
    // trunks of the full-detail trees are solid (cars and people stop at them)
    const near = this.forest && this.forest.children.find(c => c.userData.kind === 'hill');
    if (near) {
      const m = new THREE.Matrix4();
      for (let i = 0; i < near.count; i++) {
        near.getMatrixAt(i, m); const e = m.elements, sc = Math.hypot(e[0], e[1], e[2]);
        const d = this.RAPIER.ColliderDesc.cylinder(2.5, 0.32 * sc).setTranslation(e[12], e[13] + 2.5, e[14]);
        this.trunks.push(this.world.createCollider(d, this.body));
      }
    }
  }
  // Mountains past the draw distance: the whole hill area at 200 m cells,
  // scaled by 0.1 around the camera so it fits inside the camera's far plane.
  // Drawn right after the sky with no depth writes, so anything real in
  // front covers it. Its own light haze replaces the scene fog.
  buildBackdrop(){
    const F = TERRAIN.far, nx = Math.round((F.maxX - F.minX) / F.cell), nz = Math.round((F.maxZ - F.minZ) / F.cell);
    const g = new THREE.PlaneGeometry(F.maxX - F.minX, F.maxZ - F.minZ, nx, nz); g.rotateX(-Math.PI / 2);
    const p = g.attributes.position, col = new Float32Array(p.count * 3), c = new THREE.Color();
    const ox = (F.minX + F.maxX) / 2, oz = (F.minZ + F.maxZ) / 2;
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k) + ox, z = p.getZ(k) + oz, v = heightAt(x, z);
      const sl = Math.hypot(heightAt(x + F.cell, z) - v, heightAt(x, z + F.cell) - v) / F.cell;
      p.setXYZ(k, x, v > 1 ? v : -40, z);
      if (v > 1) colorFor(v, sl, c, x, z); else c.set(0x8d8a82); // basin floor: grey city
      col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeVertexNormals();
    const k = F.scale;
    // Same lit material as the near mesh (sun, sky light, environment), so
    // the two meet without a brightness step. The mesh is scaled by k, so the
    // fog depth is divided by k to get the real distance.
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, depthWrite: false });
    mat.onBeforeCompile = sh => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vTerrH;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTerrH = position.y;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vTerrH;\n' + HAZE_GLSL)
        .replace('#include <fog_fragment>', `#ifdef USE_FOG
 gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, hazeFactor(vFogDepth / ${k.toFixed(3)}, vTerrH, fogNear, fogFar));
#endif`);
    };
    mat.customProgramCacheKey = () => 'terrain-backdrop-v2';
    const m = new THREE.Mesh(g, mat);
    m.scale.setScalar(k); m.renderOrder = -1; m.frustumCulled = false;
    return m;
  }
  setQuality(q){ if (q === this.quality) return; this.quality = q; if (!isNaN(this.cx)) this.rebuild(this.cx, this.cz); }
  // kept for main.js: lighting and fog now come from the scene itself
  setLight(){}
}
