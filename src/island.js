import { withFill } from './fill.js';
import * as THREE from 'three';
import { ISLAND, ISLAND_LOOK } from './config/island.js';
import { LC } from './islandData.js';
import { fillSteps } from './islandFill.js';
import { HIGHWAY_TYPES, BUILDING_TYPES } from './chunkbin.js';
import { FACADE } from './config/buildings.js';
import { atlasTileUV, ARCHETYPES, detailTexture } from './textures.js';
import { edgeURanges, storeys } from './facade.js';
import { HAZE_GLSL } from './haze.js';
import { pbrOptions } from './pbr.js';
import { roadTexture, concreteTexture } from './textures.js';
import { waterMaterial } from './waterSurface.js';
// The rest of Taiwan around the hand-built Taipei city: ground, roads,
// bridges, railways, airfields, lakes and buildings from the island tiles
// (src/islandData.js), streamed around the player.
//
// Every mesh is built in its tile's own frame (the tile centre is the mesh
// position), so the vertex numbers stay small 300 km from the origin and the
// GPU does not jitter them. Physics boxes are made in global coordinates and
// src/physorigin.js keeps Rapier precise.
//
// Rings around the player (config ISLAND.load / ISLAND.lod):
//   ground   tile meshes (32 m grid) where the near terrain mesh does not reach
//   detail   roads, bridges, rails, airfields, water, buildings
//   solid    building and bridge colliders
// Work is done in small steps from a queue with a time budget per frame.

const T = ISLAND.tile, NG = T / ISLAND.demCell, LN = T / ISLAND.lcCell;
const hash = (a, b) => { let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

// --- growable vertex arrays -------------------------------------------------
export class Buf {
  constructor(attrs){ this.attrs = attrs; this.d = {}; this.n = 0; for (const [k, s] of Object.entries(attrs)) this.d[k] = new Float32Array(1024 * s); this.groups = []; }
  grow(add){
    const need = this.n + add; if (need * 3 <= this.d.position.length) return;
    let cap = this.d.position.length / 3; while (cap < need) cap *= 2;
    for (const [k, s] of Object.entries(this.attrs)) { const a = new Float32Array(cap * s); a.set(this.d[k]); this.d[k] = a; }
  }
  push(p, nrm, uv, col, extra){
    this.grow(1); const n = this.n++;
    this.d.position[n * 3] = p[0]; this.d.position[n * 3 + 1] = p[1]; this.d.position[n * 3 + 2] = p[2];
    if (this.d.normal) { this.d.normal[n * 3] = nrm[0]; this.d.normal[n * 3 + 1] = nrm[1]; this.d.normal[n * 3 + 2] = nrm[2]; }
    if (this.d.uv) { this.d.uv[n * 2] = uv[0]; this.d.uv[n * 2 + 1] = uv[1]; }
    if (this.d.color) { this.d.color[n * 3] = col[0]; this.d.color[n * 3 + 1] = col[1]; this.d.color[n * 3 + 2] = col[2]; }
    if (this.d.tileRect) { const t = extra; this.d.tileRect[n * 4] = t.u0; this.d.tileRect[n * 4 + 1] = t.v0; this.d.tileRect[n * 4 + 2] = t.u1; this.d.tileRect[n * 4 + 3] = t.v1; }
  }
  geometry(){
    if (!this.n) return null;
    const g = new THREE.BufferGeometry();
    for (const [k, s] of Object.entries(this.attrs)) g.setAttribute(k, new THREE.BufferAttribute(this.d[k].slice(0, this.n * s), s));
    if (!this.d.normal) g.computeVertexNormals();
    for (const gr of this.groups) g.addGroup(gr.start, gr.count, gr.mat);
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}
// triangle with a flat normal (counter-clockwise seen from the normal side)
function tri(b, a, c, d, uva, uvc, uvd, col, extra){
  const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const L = Math.hypot(nx, ny, nz) || 1; nx /= L; ny /= L; nz /= L;
  const n = [nx, ny, nz];
  b.push(a, n, uva, col, extra); b.push(c, n, uvc, col, extra); b.push(d, n, uvd, col, extra);
}
// quad a-b-c-d (counter-clockwise seen from the front)
function quad(b, a, bb, c, d, uv, col, extra){ tri(b, a, bb, c, uv[0], uv[1], uv[2], col, extra); tri(b, a, c, d, uv[0], uv[2], uv[3], col, extra); }

// --- materials ----------------------------------------------------------------
// Island ground: vertex colour by land cover, hill haze, and nothing drawn
// inside the near terrain mesh (uNear rect, world xz) so the two never fight.
export const islandUniforms = { uNear: { value: new THREE.Vector4(1, 1, -1, -1) } };
function groundMaterial(){
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  const det = detailTexture();   // null headless: plain vertex colour then
  m.onBeforeCompile = sh => {
    sh.uniforms.uNear = islandUniforms.uNear;
    if (det) sh.uniforms.tGroundDet = { value: det };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vIW;\nattribute float aPaved;\nvarying float vPaved;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvIW = (modelMatrix * vec4(position, 1.0)).xyz;\nvPaved = aPaved;');
    let f = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vIW;\nvarying float vPaved;\nuniform vec4 uNear;\n' + (det ? 'uniform sampler2D tGroundDet;\n' : '') + HAZE_GLSL)
      .replace('void main() {', 'void main() {\n if (vIW.x > uNear.x && vIW.x < uNear.z && vIW.z > uNear.y && vIW.z < uNear.w) discard;')
      .replace('#include <fog_fragment>', '#ifdef USE_FOG\n gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, hazeFactor(vFogDepth, vIW.y, fogNear, fogFar));\n#endif');
    if (det) f = f.replace('#include <color_fragment>', `#include <color_fragment>
{
  // aggregate/stain detail at street scale + patchiness at block scale, so
  // town/airport/grass ground is not one blank sheet (r14). Mean ~1.0, so
  // the land-cover colour and the far backdrop seam are unchanged; fades
  // out with distance instead of shimmering. Paved classes (vPaved) get
  // the slab joints in the texture emphasised.
  float gFade = 1.0 - smoothstep(160.0, 620.0, distance(cameraPosition, vIW));
  float d1 = texture2D(tGroundDet, vIW.xz / 3.1).r;
  float d2 = texture2D(tGroundDet, vIW.xz / 27.0 + 0.37).r;
  float d3 = texture2D(tGroundDet, vIW.xz / 7.7 + 0.71).g;
  float det = (0.62 + 0.42 * d1) * (0.80 + 0.22 * d2);
  det *= mix(1.0, 0.90 + 0.16 * d3, vPaved);
  diffuseColor.rgb *= mix(1.0, det, gFade);
}`);
    sh.fragmentShader = f;
  };
  m.customProgramCacheKey = () => 'island-ground-v2';
  return m;
}
const off = k => ({ polygonOffset: true, polygonOffsetFactor: -k, polygonOffsetUnits: -k * 2 });

const COL = {};
function lcColors(){
  if (COL.ready) return COL;
  const L = ISLAND_LOOK.landColors;
  for (const [k, v] of Object.entries(L)) COL[k] = new THREE.Color(v);
  COL.ready = true; return COL;
}
const _c = new THREE.Color();
// colour of the ground for a land-cover class (null: leave it to the hill colours)
export function landColor(lc, x, z, out = _c){
  const C = lcColors(), name = ISLAND_LOOK.lcName[lc];
  if (!name || !C[name]) return null;
  out.copy(C[name]);
  const urban = name === 'town' || name === 'industrial' || name === 'airport';
  const p = 0.5 + 0.35 * Math.sin(x * 0.021 + Math.sin(z * 0.013) * 2.1) * Math.sin(z * 0.019 + Math.sin(x * 0.017) * 1.7);
  // lot-sized shade steps (sampled at the mesh vertices, so they read as
  // mottled blocks, not a checkerboard) + a finer ripple: paved ground
  // varies most, fields and grass less
  const cell = hash(Math.floor(x / 23), Math.floor(z / 17));
  const fine = Math.sin(x * 0.19 + Math.sin(z * 0.16) * 2.0) * Math.sin(z * 0.17 + Math.sin(x * 0.15) * 1.8);
  out.multiplyScalar((urban ? 0.82 + 0.20 * p : 0.88 + 0.24 * p) * (urban ? 0.90 + 0.19 * cell : 0.95 + 0.09 * cell) * (1 + (urban ? 0.055 : 0.03) * fine));
  if (urban) { const warm = hash(Math.floor(x / 41) + 7, Math.floor(z / 37) - 3); out.r *= 0.97 + 0.06 * warm; out.b *= 1.03 - 0.06 * warm; }
  return out;
}

// --- geometry builders ----------------------------------------------------------
// a ribbon along a polyline in tile-local metres; y(x,z,k,s) gives the height
// of a point (k = point index along the line, s = -1 left / +1 right)
function ribbon(b, pts, w, yOf, col, uvScale = 4, step = 8, ox = 0, oz = 0){
  const n = pts.length / 2; if (n < 2) return;
  // resample: at most `step` m between points, keep the original index for decks
  const P = [];
  for (let k = 0; k < n - 1; k++) {
    const ax = pts[k * 2], az = pts[k * 2 + 1], bx = pts[k * 2 + 2], bz = pts[k * 2 + 3];
    const L = Math.hypot(bx - ax, bz - az), m = Math.max(1, Math.ceil(L / step));
    for (let i = 0; i < m; i++) P.push([ax + (bx - ax) * i / m, az + (bz - az) * i / m, k + i / m]);
  }
  P.push([pts[n * 2 - 2], pts[n * 2 - 1], n - 1]);
  let s = 0, prev = null;
  const hw = w / 2;
  for (let i = 0; i < P.length; i++) {
    const p = P[i], a = P[Math.max(0, i - 1)], c = P[Math.min(P.length - 1, i + 1)];
    let dx = c[0] - a[0], dz = c[1] - a[1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    // left = (dz, -dx) in x/z with z south, seen from above
    const lx = p[0] + dz * hw, lz = p[1] - dx * hw, rx = p[0] - dz * hw, rz = p[1] + dx * hw;
    if (prev) s += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    const cur = { l: [lx, yOf(lx, lz, p[2], -1), lz], r: [rx, yOf(rx, rz, p[2], 1), rz], s };
    if (prev && prev.v) {
      const v0 = prev.v.s / uvScale, v1 = s / uvScale;
      // facing up: l0, r0, r1, l1
      quad(b, prev.v.l, prev.v.r, cur.r, cur.l, [[0, v0], [w / uvScale, v0], [w / uvScale, v1], [0, v1]], col);
    }
    prev = p; prev.v = cur;
  }
}
// boxy deck along a polyline at given heights (bridges): top, two sides, underside
function deck(b, pts, w, ys, thick, col, lip = 0.9){
  const n = pts.length / 2; const hw = w / 2;
  for (let k = 0; k < n - 1; k++) {
    const ax = pts[k * 2], az = pts[k * 2 + 1], bx = pts[k * 2 + 2], bz = pts[k * 2 + 3];
    let dx = bx - ax, dz = bz - az; const L = Math.hypot(dx, dz); if (L < 0.05) continue; dx /= L; dz /= L;
    const nx = dz, nz = -dx; // left
    const ya = ys[k], yb = ys[k + 1];
    const AL = [ax + nx * hw, ya, az + nz * hw], AR = [ax - nx * hw, ya, az - nz * hw], BL = [bx + nx * hw, yb, bz + nz * hw], BR = [bx - nx * hw, yb, bz - nz * hw];
    const d = p => [p[0], p[1] - thick, p[2]], up = (p, h) => [p[0], p[1] + h, p[2]];
    const U = [[0, 0], [w / 4, 0], [w / 4, L / 4], [0, L / 4]], S = [[0, 0], [L / 4, 0], [L / 4, (thick + lip) / 4], [0, (thick + lip) / 4]];
    quad(b, AL, AR, BR, BL, U, col);                       // top
    quad(b, d(AL), d(BL), d(BR), d(AR), U, col);           // underside
    quad(b, d(BL), d(AL), up(AL, lip), up(BL, lip), S, col); // left side + parapet
    quad(b, d(AR), d(BR), up(BR, lip), up(AR, lip), S, col); // right side
    // parapet inner faces
    const il = [nx * 0.25, 0, nz * 0.25];
    const AL2 = [AL[0] - il[0], AL[1], AL[2] - il[2]], BL2 = [BL[0] - il[0], BL[1], BL[2] - il[2]];
    const AR2 = [AR[0] + il[0], AR[1], AR[2] + il[2]], BR2 = [BR[0] + il[0], BR[1], BR[2] + il[2]];
    const P2 = [[0, 0], [L / 4, 0], [L / 4, lip / 4], [0, lip / 4]];
    quad(b, AL2, BL2, up(BL2, lip), up(AL2, lip), P2, col);
    quad(b, BR2, AR2, up(AR2, lip), up(BR2, lip), P2, col);
    quad(b, up(AL, lip), up(BL, lip), up(BL2, lip), up(AL2, lip), P2, col); // parapet tops
    quad(b, up(AR2, lip), up(BR2, lip), up(BR, lip), up(AR, lip), P2, col);
  }
}
function box(b, cx, y0, cz, hx, hy, hz, col){
  const y1 = y0 + hy * 2;
  const P = (x, y, z) => [cx + x, y, cz + z];
  const v = [P(-hx, y0, -hz), P(hx, y0, -hz), P(hx, y0, hz), P(-hx, y0, hz), P(-hx, y1, -hz), P(hx, y1, -hz), P(hx, y1, hz), P(-hx, y1, hz)];
  const U = [[0, 0], [1, 0], [1, 1], [0, 1]];
  quad(b, v[3], v[2], v[6], v[7], U, col); quad(b, v[1], v[0], v[4], v[5], U, col);
  quad(b, v[2], v[1], v[5], v[6], U, col); quad(b, v[0], v[3], v[7], v[4], U, col);
}

// polygon helpers (flat [x,z,...] arrays)
function ring(pts){
  let n = pts.length / 2;
  if (n > 3 && Math.abs(pts[0] - pts[n * 2 - 2]) < 0.05 && Math.abs(pts[1] - pts[n * 2 - 1]) < 0.05) n--;
  const out = [];
  for (let k = 0; k < n; k++) { const x = pts[k * 2], z = pts[k * 2 + 1], q = out[out.length - 1]; if (!q || Math.hypot(x - q[0], z - q[1]) > FACADE.minEdge) out.push([x, z]); }
  while (out.length > 3 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= FACADE.minEdge) out.pop();
  return out.length >= 3 ? out : null;
}
function areaOf(p){ let A = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; A += a[0] * b[1] - b[0] * a[1]; } return A / 2; }

// --- building detail helpers (vertex-colour buffer, roof/facade attrs) -----
const _col = new THREE.Color();
const colOf = (hex, mul = 1) => { _col.set(hex); return [_col.r * mul, _col.g * mul, _col.b * mul]; };
const SIGN_COLS = [0x9c3a34, 0x2e4d6e, 0x2e6e5a, 0xb06a30, 0x5c4a72, 0x74624a];
const PARAPET_COLS = [0x9a938a, 0x8d8a84, 0xa39a8c, 0x7f7d78];
const SHED_COLS = [0x7a8a94, 0x9a7a5e, 0x8a8d90, 0x6e7f7a];
function pip(x, z, p){
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const xi = p[i][0], zi = p[i][1], xj = p[j][0], zj = p[j][1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
  }
  return c;
}
function edgeDist(x, z, p){
  let d = 1e9;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2));
    d = Math.min(d, Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t));
  }
  return d;
}
// oriented box (axes u/v in plan, y0..y1), top + 4 sides, face-shaded
function detailBox(b, cx, cz, ux, uz, hu, hv, y0, y1, col, tile){
  const vx = -uz, vz = ux;
  const P = (su, sv, y) => [cx + ux * hu * su + vx * hv * sv, y, cz + uz * hu * su + vz * hv * sv];
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const sh = m => [col[0] * m, col[1] * m, col[2] * m];
  quad(b, P(-1, -1, y1), P(-1, 1, y1), P(1, 1, y1), P(1, -1, y1), uv, sh(1.12), tile);       // top
  quad(b, P(-1, 1, y0), P(1, 1, y0), P(1, 1, y1), P(-1, 1, y1), uv, sh(0.92), tile);         // +v
  quad(b, P(1, -1, y0), P(-1, -1, y0), P(-1, -1, y1), P(1, -1, y1), uv, sh(0.78), tile);     // -v
  quad(b, P(1, 1, y0), P(1, -1, y0), P(1, -1, y1), P(1, 1, y1), uv, sh(0.86), tile);         // +u
  quad(b, P(-1, -1, y0), P(-1, 1, y0), P(-1, 1, y1), P(-1, -1, y1), uv, sh(0.72), tile);     // -u
}
function detailCyl(b, cx, cz, r, y0, y1, col, tile){
  const seg = 8, uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let i = 0; i < seg; i++) {
    const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
    const x0 = cx + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r, x1 = cx + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
    const m = 0.78 + 0.3 * Math.max(0, Math.cos(a0 + 0.31) * 0.55 + Math.sin(a0 + 0.31) * 0.8);
    quad(b, [x1, y0, z1], [x0, y0, z0], [x0, y1, z0], [x1, y1, z1], uv, [col[0] * m, col[1] * m, col[2] * m], tile);
    tri(b, [cx, y1, cz], [x1, y1, z1], [x0, y1, z0], [0.5, 0.5], [1, 1], [0, 1], [col[0] * 1.15, col[1] * 1.15, col[2] * 1.15], tile);
  }
}

// One island building. bf = facade walls, br = roof, bd = vertex-colour
// detail (plinth, parapet, tank, shed, columns, signs), all merged into one
// mesh with three material groups per tile.
// o: { base, top, ground, tile, arch, levels, area, h (hash 0..1), roofOnly }
// ground = highest sampled ground on the footprint: the facade's ground
// floor (v 0..1) starts there, base is buried below the lowest ground, and
// a concrete plinth covers the wall between, so sloping ground never shows
// a smeared/clamped facade band or a floating gap (r14).
export function buildIslandBuilding(bf, br, bd, p, o){
  if (areaOf(p) > 0) p = p.slice().reverse(); // walls face out with this order (see tri())
  const n = p.length, { base, top, ground, tile } = o, H = top - ground, B = ISLAND_LOOK.building;
  const floors = storeys(H), ranges = edgeURanges(p);   // whole bays per wall run, whole storeys
  const arch = ARCHETYPES[o.arch % 20] || {};
  let mx = 0, mz = 0; for (const q of p) { mx += q[0]; mz += q[1]; } mx /= n; mz /= n;
  const edges = [];
  for (let i = 0; i < n; i++) {
    const a = p[i], c = p[(i + 1) % n], dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz) || 1;
    edges.push({ a, c, dx: dx / len, dz: dz / len, len, nx: -dz / len, nz: dx / len });
  }
  // walls: AO strip from the buried base to aoH above ground, then plain.
  // aoBase is much lighter than the old 0.55-at-base gradient, whose dark
  // band over pale ground read as a shadow gap under a floating box.
  const aoAt = y => { const t = Math.max(0, Math.min(1, (y - ground) / B.aoH)); return B.aoBase + (1 - B.aoBase) * t * (2 - t); };
  const vAt = y => (y - ground) / H * floors;
  const yMid = Math.min(top, ground + B.aoH);
  const strips = yMid > base + 0.05 && yMid < top - 0.05 ? [base, yMid, top] : [base, top];
  for (let i = 0; i < n; i++) {
    const e = edges[i], [ua, uc] = ranges[i], nrm = [e.nx, 0, e.nz];
    for (let k = 0; k + 1 < strips.length; k++) {
      const y0 = strips[k], y1 = strips[k + 1], c0 = aoAt(y0), c1 = aoAt(y1);
      const A0 = [e.a[0], y0, e.a[1]], C0 = [e.c[0], y0, e.c[1]], C1 = [e.c[0], y1, e.c[1]], A1 = [e.a[0], y1, e.a[1]];
      bf.push(A0, nrm, [ua, vAt(y0)], [c0, c0, c0], tile);
      bf.push(C0, nrm, [uc, vAt(y0)], [c0, c0, c0], tile);
      bf.push(C1, nrm, [uc, vAt(y1)], [c1, c1, c1], tile);
      bf.push(A0, nrm, [ua, vAt(y0)], [c0, c0, c0], tile);
      bf.push(C1, nrm, [uc, vAt(y1)], [c1, c1, c1], tile);
      bf.push(A1, nrm, [ua, vAt(y1)], [c1, c1, c1], tile);
    }
  }
  // roof
  const contour = p.map(q => new THREE.Vector2(q[0], q[1]));
  let tris;
  try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) { tris = []; }
  const up = [0, 1, 0], white = [1, 1, 1];
  for (const t of tris) {
    let [i0, i1, i2] = t;
    const a = p[i0], c = p[i1], d = p[i2];
    const ny = (c[1] - a[1]) * (d[0] - a[0]) - (c[0] - a[0]) * (d[1] - a[1]);
    if (ny < 0) [i1, i2] = [i2, i1];
    for (const i of [i0, i1, i2]) br.push([p[i][0], top, p[i][1]], up, [p[i][0] / 10, p[i][1] / 10], white, tile);
  }
  if (o.roofOnly) return;
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  // plinth / 台基: proud of the wall, buried base to skirtTop above the
  // highest ground, with a cap ledge that catches a shadow line
  const skirtTopY = Math.min(top - 0.4, ground + B.skirtTop);
  if (skirtTopY > base + 0.15) {
    const front = colOf(0x8a857c, 0.92), cap = colOf(0xa39c90);
    for (const e of edges) {
      const ox = e.nx * B.skirt, oz = e.nz * B.skirt;
      const A0 = [e.a[0] + ox, base, e.a[1] + oz], C0 = [e.c[0] + ox, base, e.c[1] + oz];
      const A1 = [e.a[0] + ox, skirtTopY, e.a[1] + oz], C1 = [e.c[0] + ox, skirtTopY, e.c[1] + oz];
      quad(bd, A0, C0, C1, A1, uv, front, tile);
      quad(bd, A1, C1, [e.c[0], skirtTopY, e.c[1]], [e.a[0], skirtTopY, e.a[1]], uv, cap, tile);
    }
  }
  // parapet / 女兒牆 along the real edges: breaks the plain box silhouette
  if (H >= 5 && o.area >= 50) {
    const col = colOf(PARAPET_COLS[Math.floor(o.h * PARAPET_COLS.length) % PARAPET_COLS.length], 0.95);
    const ph = B.parapet, pw = 0.28, y1 = top + ph;
    for (const e of edges) {
      if (e.len < 0.6) continue;
      const ix = -e.nx * pw, iz = -e.nz * pw;
      quad(bd, [e.a[0], top, e.a[1]], [e.c[0], top, e.c[1]], [e.c[0], y1, e.c[1]], [e.a[0], y1, e.a[1]], uv, col, tile);
      quad(bd, [e.c[0] + ix, top, e.c[1] + iz], [e.a[0] + ix, top, e.a[1] + iz], [e.a[0] + ix, y1, e.a[1] + iz], [e.c[0] + ix, y1, e.c[1] + iz], uv, colOf(0x8d8a84, 0.8), tile);
      quad(bd, [e.a[0], y1, e.a[1]], [e.c[0], y1, e.c[1]], [e.c[0] + ix, y1, e.c[1] + iz], [e.a[0] + ix, y1, e.a[1] + iz], uv, colOf(0xa8a29a), tile);
    }
  }
  // roof furniture, only where it provably fits inside the footprint
  const longest = edges.reduce((a, e) => e.len > a.len ? e : a, edges[0]);
  if (o.area >= 55) {
    const h1 = hash(Math.round(mx * 10) + 31, Math.round(mz * 10) - 17);
    if (h1 < 0.72) {  // water tank / 水塔
      for (const [fx, fz] of [[0, 0], [0.3, 0.2], [-0.3, -0.15], [0.2, -0.3], [-0.25, 0.3]]) {
        const x = mx + longest.dx * fx * longest.len * 0.5 - longest.dz * fz * 8, z = mz + longest.dz * fx * longest.len * 0.5 + longest.dx * fz * 8;
        if (pip(x, z, p) && edgeDist(x, z, p) > 1.45) { detailCyl(bd, x, z, 1.0, top, top + 1.7, colOf(0xb9c0c4), tile); break; }
      }
    }
    if (o.levels <= 8 && h1 > 0.45) {  // rooftop shed / 頂樓加蓋
      const w = Math.min(7, longest.len * 0.42), d = Math.min(5, Math.sqrt(o.area) * 0.34);
      const x = mx - longest.dx * longest.len * 0.14, z = mz - longest.dz * longest.len * 0.14;
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([su, sv]) =>
        [x + longest.dx * w / 2 * su - longest.dz * d / 2 * sv, z + longest.dz * w / 2 * su + longest.dx * d / 2 * sv]);
      if (corners.every(([cx, cz]) => pip(cx, cz, p) && edgeDist(cx, cz, p) > 0.35))
        detailBox(bd, x, z, longest.dx, longest.dz, w / 2, d / 2, top, top + 2.3, colOf(SHED_COLS[Math.floor(h1 * 97) % SHED_COLS.length]), tile);
    }
    const nAC = o.area > 160 ? 2 : 1;  // roof AC boxes
    for (let i = 0; i < nAC; i++) {
      const a = hash(Math.round(mx * 10) + i * 57, Math.round(mz * 10) - i * 23) * Math.PI * 2;
      const x = mx + Math.cos(a) * Math.sqrt(o.area) * 0.26, z = mz + Math.sin(a) * Math.sqrt(o.area) * 0.26;
      if (pip(x, z, p) && edgeDist(x, z, p) > 0.85)
        detailBox(bd, x, z, longest.dx, longest.dz, 0.48, 0.3, top, top + 0.68, colOf(0xc9ccca, 0.92), tile);
    }
  }
  // street face (longest edge as proxy): 騎樓 colonnade + restrained signs
  const e = longest, midX = (e.a[0] + e.c[0]) / 2, midZ = (e.a[1] + e.c[1]) / 2;
  const colonnade = arch.arcade && o.levels <= 8 && e.len > 8;
  if (colonnade) {
    const col = colOf(0xb8ab96), nCol = Math.max(2, Math.round(e.len / 5.0));
    for (let i = 0; i <= nCol; i++) {
      const t = 0.04 + 0.92 * i / nCol;
      const x = e.a[0] + (e.c[0] - e.a[0]) * t + e.nx * 0.3, z = e.a[1] + (e.c[1] - e.a[1]) * t + e.nz * 0.3;
      detailBox(bd, x, z, e.dx, e.dz, 0.19, 0.19, ground - 0.3, ground + 3.5, col, tile);
    }
    detailBox(bd, midX + e.nx * 0.3, midZ + e.nz * 0.3, e.dx, e.dz, e.len * 0.47, 0.24, ground + 3.15, ground + 3.9, colOf(0xa89a84), tile);
  }
  const hSign = hash(Math.round(mx * 10) - 41, Math.round(mz * 10) + 53);
  if ((arch.sign || 0) > 0.35 && hSign < arch.sign * 0.85 && e.len > 7 && o.levels >= 2 && H > 6) {
    const col = colOf(SIGN_COLS[Math.floor(hSign * 211) % SIGN_COLS.length], 0.92);
    // horizontal sign band over the shopfront (on the colonnade beam face
    // when there is one, flush on the wall otherwise)
    const so = colonnade ? 0.58 : 0.12;
    detailBox(bd, midX + e.nx * so, midZ + e.nz * so, e.dx, e.dz, Math.min(e.len * 0.42, 9), 0.1, ground + 3.05, ground + 3.95, col, tile);
    if (hSign < 0.5) {  // vertical sign sticking out at one end
      const x = e.a[0] + (e.c[0] - e.a[0]) * 0.9, z = e.a[1] + (e.c[1] - e.a[1]) * 0.9;
      detailBox(bd, x + e.nx * 0.62, z + e.nz * 0.62, e.nx, e.nz, 0.55, 0.09,
        ground + 2.4, Math.min(top - 0.4, ground + 6.4), col, tile);
    }
  }
}
// oriented box around a footprint (for the collider): longest edge sets the turn
function obb(p){
  let best = 0, ang = 0;
  for (let i = 0; i < p.length; i++) { const a = p[i], c = p[(i + 1) % p.length], L = Math.hypot(c[0] - a[0], c[1] - a[1]); if (L > best) { best = L; ang = Math.atan2(c[1] - a[1], c[0] - a[0]); } }
  const ca = Math.cos(ang), sa = Math.sin(ang);
  let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
  for (const [x, z] of p) { const u = x * ca + z * sa, v = -x * sa + z * ca; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
  return { x: cu * ca - cv * sa, z: cu * sa + cv * ca, hu: (u1 - u0) / 2, hv: (v1 - v0) / 2, ang };
}

export class Island {
  // opts: heightAt(x,z) (the game's ground, Taipei DEM blended in),
  //       exclude(x,z) -> true where the hand-built city or airport owns the ground,
  //       facadeMat, roofMat (the city's, so night windows match)
  constructor(scene, RAPIER, world, data, opts){
    this.scene = scene; this.RAPIER = RAPIER; this.world = world; this.data = data;
    this.heightAt = opts.heightAt; this.exclude = opts.exclude || (() => false);
    // cityDeck(x,z) -> true on a viaduct the city already builds from network.json
    // (建國、新生、市民高架 run on past the city data area); the island leaves out its own copy there
    this.cityDeck = opts.cityDeck || (() => false);
    this.facadeMat = opts.facadeMat; this.roofMat = opts.roofMat;
    this.groundMat = groundMaterial();
    this.roadMat = new THREE.MeshStandardMaterial(pbrOptions('asphalt', roadTexture(), { vertexColors: true, roughness: 0.95, ...off(3) }));
    // paths/aprons/ballast/sidewalk bands: vertex colour x slab detail, so
    // they are not flat colour sheets either
    this.pavedMat = new THREE.MeshStandardMaterial({ map: detailTexture(), vertexColors: true, roughness: 0.95, ...off(2) });
    // building detail (plinth/parapet/tank/signs): one extra material group
    // in the per-tile building mesh, colours baked per vertex
    this.detailMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.08 });
    this.concreteMat = withFill(new THREE.MeshStandardMaterial(pbrOptions('concrete', concreteTexture(), { color: 0xe2ded6, roughness: 0.95 })), ISLAND.bridgeFill);
    this.waterMat = waterMaterial();
    this.tiles = new Map();  // key -> { tx, tz, d (data), ground, detail, body, colliders, state }
    this.queue = []; this.busy = null;
    this.stats = { tiles: 0, ground: 0, detail: 0, buildings: 0, colliders: 0 };
    this.enabled = true; this.px = 0; this.pz = 0;
    this.ocean = this.makeOcean(); scene.add(this.ocean);
    this.R = { ...ISLAND.load };
    this.lod = { ...ISLAND.lod };
    this.fogFar = null;
  }
  makeOcean(){
    const g = new THREE.PlaneGeometry(ISLAND_LOOK.ocean.size, ISLAND_LOOK.ocean.size, 1, 1); g.rotateX(-Math.PI / 2);
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * ISLAND_LOOK.ocean.size / 16, uv.getY(i) * ISLAND_LOOK.ocean.size / 16);
    const m = new THREE.Mesh(g, this.waterMat); m.position.y = ISLAND_LOOK.ocean.y; m.renderOrder = 0; m.frustumCulled = false; m.receiveShadow = false;
    return m;
  }
  // centre of the tile key
  tileDist(tx, tz, x, z){
    const dx = Math.max(tx * T - x, 0, x - (tx + 1) * T), dz = Math.max(tz * T - z, 0, z - (tz + 1) * T);
    return Math.hypot(dx, dz);
  }
  setRadii(flying){ const k = flying ? ISLAND_LOOK.flyScale : 1; this.R = { ...ISLAND.load, detail: ISLAND.load.detail * k };
    if (this.fogFar) this.applyFogFar(flying); }
  // Optional (main.js may call with scene.fog.far): detail/buildings/minor
  // roads past the fog are solid fog colour. Solid (colliders) never
  // shrinks, and flying (fog pushed out) restores the full radii.
  setFogFar(fogFar, flying = false){ this.fogFar = fogFar; this.applyFogFar(flying); }
  applyFogFar(flying){
    const f = flying ? 1e9 : this.fogFar;
    const detail = Math.min(ISLAND.load.detail * (flying ? ISLAND_LOOK.flyScale : 1), Math.max(800, f + 250));
    const buildings = Math.min(ISLAND.lod.buildings, Math.max(700, f + 150));
    const minor = Math.min(ISLAND.lod.minor, Math.max(600, f));
    if (Math.abs(detail - this.R.detail) < 60 && Math.abs(buildings - this.lod.buildings) < 60) return;
    this.R.detail = detail; this.lod.buildings = buildings; this.lod.minor = minor;
  }
  update(x, z, camera, budgetMs = ISLAND_LOOK.budgetMs){
    if (!this.enabled || !this.data.index) return;
    this.px = x; this.pz = z;
    // ocean follows the camera in whole wave tiles (no sliding)
    if (camera) { const s = 16 * 4; this.ocean.position.x = Math.round(camera.position.x / s) * s; this.ocean.position.z = Math.round(camera.position.z / s) * s; }
    const R = this.R, D = this.data;
    const want = new Set();
    for (let tx = Math.floor((x - R.mid) / T); tx <= Math.floor((x + R.mid) / T); tx++)
      for (let tz = Math.floor((z - R.mid) / T); tz <= Math.floor((z + R.mid) / T); tz++) {
        if (!D.has(tx, tz)) continue;
        const d = this.tileDist(tx, tz, x, z); if (d > R.mid) continue;
        const k = D.key(tx, tz); want.add(k);
        let e = this.tiles.get(k);
        if (!e) { e = { tx, tz, k, d: null, ground: null, detail: null, body: null, colliders: [], solid: [], loading: false }; this.tiles.set(k, e); D.inUse.add(k); }
        e.dist = d;
        if (!e.d && !e.loading) { e.loading = true; D.loadTile(tx, tz).then(t => { e.d = t; e.loading = false; }); }
      }
    // drop what is far away
    for (const [k, e] of this.tiles) {
      const d = this.tileDist(e.tx, e.tz, x, z); e.dist = d;
      if (d > R.unload && !want.has(k)) { this.disposeTile(e); this.tiles.delete(k); D.inUse.delete(k); if (!(D.mapLRU && D.mapLRU.has(k))) D.drop(e.tx, e.tz); continue; }
      if (e.detail && d > R.detail + 300) this.dropDetail(e);
      if (e.farDone && (d > R.mid + 300 || e.detail)) this.dropFar(e);
      if (e.solid.length && d > ISLAND.lod.solid + 200) this.dropSolid(e);
    }
    // jobs: nearest tile first
    const todo = [];
    for (const e of this.tiles.values()) {
      if (!e.d) continue;
      if (!e.ground && !e.groundDone) todo.push([e.dist, 'ground', e]);
      else if (!e.detail && !e.building && e.dist <= R.detail) todo.push([e.dist + 1, 'detail', e]);
      else if (e.detail && !e.building && ((!e.nearMinor && e.dist <= this.lod.minor - 150) || (!e.nearBld && e.dist <= this.lod.buildings - 150))) todo.push([e.dist + 1, 'detail', e]);
      else if (e.detail && !e.solidDone && e.dist <= ISLAND.lod.solid) todo.push([e.dist + 2, 'solid', e]);
      else if (!e.detail && !e.building && !e.farDone && !e.farGen && e.dist <= R.mid) todo.push([e.dist + 3, 'far', e]);
    }
    todo.sort((a, b) => a[0] - b[0]);
    const t0 = performance.now();
    for (const [, kind, e] of todo) {
      if (performance.now() - t0 > budgetMs) break;
      if (kind === 'ground') this.buildGround(e);
      else if (kind === 'solid') this.buildSolid(e);
      else if (kind === 'far') { if (!e.farGen) e.farGen = this.farSteps(e); }
      else if (!e.building) { e.building = this.buildDetail(e); }
    }
    // continue generator jobs (detail tiles are built over several frames)
    for (const e of this.tiles.values()) {
      if (!e.building) continue;
      while (performance.now() - t0 < budgetMs) { const r = e.building.next(); if (r.done) { e.building = null; break; } }
      if (performance.now() - t0 >= budgetMs) break;
    }
    for (const e of this.tiles.values()) {
      if (!e.farGen) continue;
      // keep going even when the detail job overtakes it: both share the tile's fill (src/islandFill.js)
      while (performance.now() - t0 < budgetMs) { const r = e.farGen.next(); if (r.done) { e.farGen = null; break; } }
      if (performance.now() - t0 >= budgetMs) break;
    }
    this.stats.tiles = this.tiles.size;
  }
  // nearest point on a drivable surface road (no bridge, tunnel or path) of the
  // loaded tiles, with the road's heading; null when none within maxR
  nearestRoad(x, z, maxR = 800, named = false){
    let best = null, bd = maxR * maxR;
    for (const e of this.tiles.values()) {
      const t = e.d; if (!t || e.dist > maxR) continue;
      for (const r of t.roads) {
        if (r.flags & 3) continue;
        if (named && !r.name) continue;
        if ((ISLAND_LOOK.roadWidth[HIGHWAY_TYPES[r.hw]] ?? 4) < 3) continue;
        const p = r.pts;
        for (let k = 0; k + 3 < p.length; k += 2) {
          const ax = p[k] + t.cx, az = p[k + 1] + t.cz, bx = p[k + 2] + t.cx, bz = p[k + 3] + t.cz;
          const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
          const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
          const qx = ax + dx * u, qz = az + dz * u, d2 = (qx - x) ** 2 + (qz - z) ** 2;
          if (d2 < bd && !this.exclude(qx, qz)) { bd = d2; best = { x: qx, z: qz, yaw: Math.atan2(dx, dz), name: r.name }; }
        }
      }
    }
    return best;
  }
  // everything near (x,z) built now (teleport, start of the game)
  async prepare(x, z){
    await this.data.preload(x, z, ISLAND.load.mid);
    for (let i = 0; i < 400; i++) {
      this.update(x, z, null, 200);
      let left = false; for (const e of this.tiles.values()) if (e.building || (!e.ground && !e.groundDone && e.d) || e.loading || (e.d && !e.detail && e.dist <= this.R.detail) || (e.detail && !e.solidDone && e.dist <= ISLAND.lod.solid)) left = true;
      if (!left) break;
      await new Promise(r => setTimeout(r, 0));
    }
  }
  disposeTile(e){
    if (e.ground) { this.scene.remove(e.ground); e.ground.geometry.dispose(); e.ground = null; }
    this.dropDetail(e); this.dropSolid(e); this.dropFar(e);
  }
  dropFar(e){ e.farDone = false; if (e.far) { this.scene.remove(e.far); e.far.geometry.dispose(); e.far = null; } }
  dropDetail(e){
    e.building = null;
    if (e.detail) { this.scene.remove(e.detail); e.detail.traverse(o => { if (o.geometry) o.geometry.dispose(); }); e.detail = null; this.stats.detail--; }
    this.dropSolid(e);
  }
  dropSolid(e){
    for (const c of e.solid) this.world.removeCollider(c, false);
    if (e.body) { this.world.removeRigidBody(e.body); e.body = null; }
    this.stats.colliders -= e.solid.length; e.solid = []; e.solidDone = false;
  }
  // ground: 33 x 33 samples of the game's heightAt, coloured by land cover
  buildGround(e){
    const t = e.d, cx = t.cx, cz = t.cz, n = NG, step = ISLAND.demCell;
    const g = new THREE.PlaneGeometry(T, T, n, n); g.rotateX(-Math.PI / 2);
    const p = g.attributes.position, col = new Float32Array(p.count * 3), pavedA = new Float32Array(p.count), c = new THREE.Color();
    const H = new Float32Array(p.count);
    const cl = v => Math.max(-T / 2 + 0.01, Math.min(T / 2 - 0.01, v)); // stay inside this tile's own grid
    for (let k = 0; k < p.count; k++) H[k] = this.heightAt(cx + cl(p.getX(k)), cz + cl(p.getZ(k)));
    const low = ISLAND_LOOK.groundDrop;
    let anyVisible = false;
    for (let k = 0; k < p.count; k++) {
      const lx = p.getX(k), lz = p.getZ(k), x = cx + lx, z = cz + lz, h = H[k];
      const i = Math.round((lz + T / 2) / step), j = Math.round((lx + T / 2) / step);
      const hx = (H[i * (n + 1) + Math.min(n, j + 1)] - H[i * (n + 1) + Math.max(0, j - 1)]) / (2 * step);
      const hz = (H[Math.min(n, i + 1) * (n + 1) + j] - H[Math.max(0, i - 1) * (n + 1) + j]) / (2 * step);
      const slope = Math.hypot(hx, hz);
      const lcHere = this.data.landAt(x, z);
      groundColor(lcHere, h, slope, x, z, c);
      col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
      const lcName = ISLAND_LOOK.lcName[lcHere];
      pavedA[k] = slope > 0.5 ? 0 : (lcName === 'town' || lcName === 'industrial' || lcName === 'airport') ? 1 : lcName === 'farm' ? 0.25 : 0;
      const y = this.yOf(h, x, z);
      if (y === h) anyVisible = true;
      p.setY(k, y - low);
    }
    // a tile wholly under the city base plane (flat, inside the square) is
    // never seen: don't draw it at all (groundDone stops rebuild attempts)
    e.groundDone = true;
    if (!anyVisible) { g.dispose(); return; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aPaved', new THREE.BufferAttribute(pavedA, 1));
    g.computeVertexNormals(); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, this.groundMat); m.position.set(cx, 0, cz); m.receiveShadow = true;
    m.userData.islandGround = true;
    this.scene.add(m); e.ground = m; this.stats.ground++;
  }
  // flat ground inside the city base square sits under the city's own ground
  yOf(h, x, z){ return this.hidden && this.hidden(h, x, z) ? ISLAND_LOOK.hiddenY : h; }
  // far buildings (past the detail ring, out to the mid ring): plain prisms in
  // one mesh per tile, so the skyline doesn't stop where the detail ends
  * farSteps(e){ yield* fillSteps(e.d); if (!e.detail && !e.building && e.dist <= this.R.mid) this.buildFar(e); }
  buildFar(e){
    const t = e.d, cx = t.cx, cz = t.cz, H = this.heightAt, ex = this.exclude, L = ISLAND_LOOK;
    const b = new Buf({ position: 3, normal: 3, color: 3 });
    const WALLS = [[0.44, 0.42, 0.38], [0.38, 0.38, 0.37], [0.50, 0.48, 0.44], [0.36, 0.33, 0.29], [0.34, 0.37, 0.40], [0.40, 0.28, 0.23]];
    for (const bd of t.buildings.concat(t.fill || [])) {
      const p = ring(bd.pts); if (!p) continue;
      const A = Math.abs(areaOf(p)); if (A < 40) continue;
      let mx = 0, mz = 0; for (const q of p) { mx += q[0]; mz += q[1]; } mx /= p.length; mz /= p.length;
      if (ex(cx + mx, cz + mz)) continue;
      const gy = H(cx + mx, cz + mz);
      if (gy < 0.3 && this.data.landAt(cx + mx, cz + mz) === LC.sea) continue;
      const type = BUILDING_TYPES[bd.type] || 'yes';
      if (type === 'roof') continue;
      const hgt = Math.min(320, bd.height > 2 ? bd.height : bd.levels ? bd.levels * 3.2 : (L.defaultHeight[type] ?? (A > 1500 ? 9 : 7.5)));
      const y0 = gy - 1.6, y1 = gy + hgt, h = hash(Math.round(mx * 10), Math.round(mz * 10));
      const w = WALLS[Math.floor(h * WALLS.length)], lo = [w[0] * 0.86, w[1] * 0.86, w[2] * 0.86], roof = [0.27, 0.27, 0.26];
      const ccw = areaOf(p) > 0;
      for (let i = 0; i < p.length; i++) {
        const a = p[i], c = p[(i + 1) % p.length];
        let nx = c[1] - a[1], nz = -(c[0] - a[0]); const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l; if (ccw) { nx = -nx; nz = -nz; }
        const n = [nx, 0, nz], A0 = [cx + a[0], y0, cz + a[1]], C0 = [cx + c[0], y0, cz + c[1]], A1 = [cx + a[0], y1, cz + a[1]], C1 = [cx + c[0], y1, cz + c[1]];
        // outward winding either way round
        const tri = (P, Q, Rr, cp, cq, cr) => { b.push(P, n, null, cp); b.push(Q, n, null, cq); b.push(Rr, n, null, cr); };
        if (ccw) { tri(A0, A1, C0, lo, w, lo); tri(C0, A1, C1, lo, w, w); } else { tri(A0, C0, A1, lo, lo, w); tri(C0, C1, A1, lo, w, w); }
      }
      // roof: fan (outlines here are nearly all convex enough at this distance)
      const up = [0, 1, 0];
      for (let i = 1; i + 1 < p.length; i++) {
        const P0 = [cx + p[0][0], y1, cz + p[0][1]], P1 = [cx + p[i][0], y1, cz + p[i][1]], P2 = [cx + p[i + 1][0], y1, cz + p[i + 1][1]];
        if (ccw) { b.push(P0, up, null, roof); b.push(P2, up, null, roof); b.push(P1, up, null, roof); }
        else { b.push(P0, up, null, roof); b.push(P1, up, null, roof); b.push(P2, up, null, roof); }
      }
    }
    e.farDone = true; const geo = b.geometry(); if (!geo) return;
    if (!this.farMat) this.farMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide });
    const m = new THREE.Mesh(geo, this.farMat); m.userData.island = true; m.castShadow = false; m.receiveShadow = false;
    this.scene.add(m); e.far = m;
  }
  * buildDetail(e){
    const t = e.d, cx = t.cx, cz = t.cz, H = this.heightAt, ex = this.exclude;
    const grp = new THREE.Group(); grp.position.set(cx, 0, cz); grp.userData.island = true;
    const roads = new Buf({ position: 3, normal: 3, uv: 2, color: 3 });
    const paved = new Buf({ position: 3, normal: 3, uv: 2, color: 3 });
    const bridges = new Buf({ position: 3, normal: 3, uv: 2, color: 3 });
    const rails = paved;   // ballast/steel are vertex colours: same mesh as paths/aprons
    const water = new Buf({ position: 3, normal: 3, uv: 2, color: 3 });
    const walls = new Buf({ position: 3, normal: 3, uv: 2, color: 3, tileRect: 4 });
    const roofs = new Buf({ position: 3, normal: 3, uv: 2, color: 3, tileRect: 4 });
    const bdetail = new Buf({ position: 3, normal: 3, uv: 2, color: 3, tileRect: 4 });
    const g = (x, z) => H(cx + x, cz + z);
    // what this build includes depends on the distance now; update() builds
    // the tile again when the player comes closer (minor roads, road lines, buildings)
    const nearMinor = e.dist <= this.lod.minor, nearBld = e.dist <= this.lod.buildings;
    const solidList = [];
    const L = ISLAND_LOOK;
    // split a polyline (local) into the runs outside the excluded areas
    const runs = (pts, dk, deckSkip = false) => {
      const out = []; let cur = null, cd = null;
      for (let k = 0; k < pts.length / 2; k++) {
        const x = pts[k * 2], z = pts[k * 2 + 1];
        if (ex(cx + x, cz + z) || (deckSkip && this.cityDeck(cx + x, cz + z))) { if (cur && cur.length >= 4) out.push([cur, cd]); cur = null; continue; }
        if (!cur) { cur = []; cd = dk ? [] : null; }
        cur.push(x, z); if (dk) cd.push(dk[k]);
      }
      if (cur && cur.length >= 4) out.push([cur, cd]);
      return out.map(([p, d]) => [new Float32Array(p), d && new Float32Array(d)]);
    };
    // --- water (lakes, rivers, ponds) from the land-cover grid: one strip per run of cells
    {
      const lc = t.lc, cs = ISLAND.lcCell, wc = [1, 1, 1];
      for (let j = 0; j < LN; j++) {
        let i = 0;
        while (i < LN) {
          if (lc[j * LN + i] !== LC.water) { i++; continue; }
          let i1 = i; while (i1 + 1 < LN && lc[j * LN + i1 + 1] === LC.water) i1++;
          const x0 = -T / 2 + i * cs, x1 = -T / 2 + (i1 + 1) * cs, z0 = -T / 2 + j * cs, z1 = z0 + cs;
          if (!ex(cx + (x0 + x1) / 2, cz + z0 + cs / 2)) {
            // the DEM is the water surface: lowest ground along the run, a little above it
            let y = 1e9; for (let k = i; k <= i1 + 1; k++) y = Math.min(y, g(-T / 2 + k * cs, z0), g(-T / 2 + k * cs, z1));
            y += L.waterLift;
            if (y > 0.3) quad(water, [x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0], [[x0 / 16, z0 / 16], [x0 / 16, z1 / 16], [x1 / 16, z1 / 16], [x1 / 16, z0 / 16]], wc);
          }
          i = i1 + 1;
        }
      }
    }
    yield;
    // --- roads
    const roadCol = new THREE.Color(), cc = [0, 0, 0];
    let nRoad = 0;
    for (const r of t.roads) {
      if (r.flags & 2) continue; // tunnel
      const W = L.roadWidth[HIGHWAY_TYPES[r.hw]] ?? 4;
      const w = r.lanes ? Math.max(W, Math.min(30, r.lanes * 3.3)) : W;
      const minor = W < 3;
      if (minor && !nearMinor) continue;
      const rank = L.roadRank[HIGHWAY_TYPES[r.hw]] ?? 0;
      roadCol.set(minor ? L.pathColor : 0xffffff);
      if (!minor) roadCol.multiplyScalar(L.roadEdge.tint);   // asphalt photo reads pale at noon
      cc[0] = roadCol.r; cc[1] = roadCol.g; cc[2] = roadCol.b;
      for (const [pts, dk] of runs(r.pts, r.deck, !!(r.flags & 1))) {
        const lift = L.roadLift + rank * 0.012;
        if ((r.flags & 1) && dk) {
          // bridge: deck at the stored heights, ground-level where it meets the ground
          const ys = Array.from(dk, (v, k) => Math.max(v, g(pts[k * 2], pts[k * 2 + 1])) + lift);
          ribbon(roads, pts, w, (x, z, k) => { const i = Math.min(ys.length - 2, Math.floor(k)), f = k - i; return ys[i] + (ys[i + 1] - ys[i]) * f + 0.02; }, cc, 4, 8);
          deck(bridges, pts, w + 1.2, ys.map(y => y - 0.01), 1.1, [1, 1, 1]);
          this.piers(bridges, pts, ys, w, g);
          solidList.push({ kind: 'deck', pts, ys, w: w + 1.2 });
        } else {
          // sidewalk/shoulder + kerb-shadow bands under the carriageway, so
          // the ribbon meets the ground with an edge (r14: roads floated on
          // a blank pale plane). Same paved mesh: no extra draw call.
          const E = L.roadEdge;
          if (!minor) {
            ribbon(paved, pts, w + (w >= 12 ? E.walkWide : E.walk), (x, z) => g(x, z) + lift - 0.07, E.walkCol, 3.1, 8);
            ribbon(paved, pts, w + E.kerb, (x, z) => g(x, z) + lift - 0.035, E.kerbCol, 3.1, 8);
          } else {
            ribbon(paved, pts, w + 0.7, (x, z) => g(x, z) + lift - 0.03, [0.42, 0.38, 0.31], 3.1, 8);
          }
          ribbon(minor ? paved : roads, pts, w, (x, z) => g(x, z) + lift, cc, minor ? 2 : 4, 8);
          const M = L.marks;
          if (!minor && nearMinor && w >= M.minWidth && pts.length >= 4) {
            const yl = (x, z) => g(x, z) + lift + 0.015, line = (P, c) => ribbon(roads, P, M.line, yl, c, 4, 8);
            if (!(r.flags & 12)) {
              if (w >= M.dbl) for (const s of [-1, 1]) line(offsetLine(pts, s * 0.2), M.yellow);
              else for (const d of dashed(pts, M.dash[0], M.dash[1])) if (d.length >= 4) line(d, M.yellow);
            } else if (w >= M.lane) for (const d of dashed(pts, M.dash[0], M.dash[1])) if (d.length >= 4) line(d, M.white);
            if (w >= M.edge) for (const s of [-1, 1]) line(offsetLine(pts, s * (w / 2 - 0.4)), M.white);
          }
        }
        nRoad++;
      }
      if (nRoad % 40 === 0) yield;
    }
    yield;
    // --- rails: ballast, sleepers as a darker band, two rails
    for (const r of t.rails) {
      if (r.flags & 2) continue;
      for (const [pts, dk] of runs(r.pts, r.deck)) {
        const bridge = (r.flags & 1) && dk;
        const ys = bridge ? Array.from(dk, (v, k) => Math.max(v, g(pts[k * 2], pts[k * 2 + 1]))) : null;
        const yOf = (x, z, k) => { if (!ys) return g(x, z); const i = Math.min(ys.length - 2, Math.floor(k)), f = k - i; return ys[i] + (ys[i + 1] - ys[i]) * f; };
        ribbon(rails, pts, 3.4, (x, z, k) => yOf(x, z, k) + 0.18, L.ballast, 3, 6);
        for (const sgn of [-1, 1]) {
          const off2 = offsetLine(pts, sgn * 0.72);
          ribbon(rails, off2, 0.16, (x, z, k) => yOf(x, z, k) + 0.34, L.railSteel, 3, 6);
        }
        if (bridge) {
          deck(bridges, pts, 7.5, ys.map(y => y + 0.17), 1.6, [1, 1, 1], 0.6);
          this.piers(bridges, pts, ys, 7.5, g);
          solidList.push({ kind: 'deck', pts, ys: ys.map(y => y + 0.17), w: 7.5 });
        }
      }
    }
    yield;
    // --- airfields
    for (const a of t.aero) {
      const kind = ISLAND_LOOK.aeroKinds[a.kind];
      const P = a.pts; if (P.length < 4) continue;
      if (ex(cx + P[0], cz + P[1])) continue;
      if (kind === 'apron' || kind === 'helipad') {
        const p = ring(P); if (!p) continue;
        const contour = p.map(q => new THREE.Vector2(q[0], q[1]));
        let tris = []; try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (err) { /* broken outline */ }
        const col = L.apron;
        for (const tr of tris) {
          let [i0, i1, i2] = tr; const A = p[i0], B = p[i1], C = p[i2];
          if ((B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]) < 0) [i1, i2] = [i2, i1];
          tri(paved, ...[i0, i1, i2].map(i => [p[i][0], g(p[i][0], p[i][1]) + L.roadLift - 0.03, p[i][1]]), [p[i0][0] / 4, p[i0][1] / 4], [p[i1][0] / 4, p[i1][1] / 4], [p[i2][0] / 4, p[i2][1] / 4], col);
        }
      } else if (kind === 'runway' || kind === 'taxiway') {
        const w = a.width > 5 ? a.width : kind === 'runway' ? 45 : 18;
        const col = kind === 'runway' ? L.runway : L.taxiway;
        ribbon(paved, P, w + (kind === 'runway' ? 7 : 3.5), (x, z) => g(x, z) + L.roadLift - 0.05, [0.38, 0.39, 0.36], 3.1, 12);
        ribbon(roads, P, w, (x, z) => g(x, z) + L.roadLift + (kind === 'runway' ? 0.02 : 0.01), col, 6, 12);
        if (kind === 'runway') {
          // centreline dashes and edge lines
          const c2 = dashed(P, 30, 30);
          for (const d of c2) ribbon(roads, d, 0.9, (x, z) => g(x, z) + L.roadLift + 0.04, [1.6, 1.6, 1.6], 6, 12);
          for (const sgn of [-1, 1]) ribbon(roads, offsetLine(P, sgn * (w / 2 - 1.2)), 0.9, (x, z) => g(x, z) + L.roadLift + 0.04, [1.5, 1.5, 1.5], 6, 12);
        } else {
          ribbon(roads, P, 0.35, (x, z) => g(x, z) + L.roadLift + 0.03, [1.6, 1.4, 0.2], 6, 12);
        }
      }
    }
    yield;
    // --- buildings
    let nb = 0;
    if (nearBld) yield* fillSteps(t);   // blocks for town land without outlines (src/islandFill.js)
    if (nearBld) {
      for (const b of t.buildings.concat(t.fill || [])) {
        const p = ring(b.pts); if (!p) continue;
        let mx = 0, mz = 0; for (const q of p) { mx += q[0]; mz += q[1]; } mx /= p.length; mz /= p.length;
        if (ex(cx + mx, cz + mz)) continue;
        if (this.keepClear && this.keepClear(cx + mx, cz + mz, p, cx, cz)) continue;   // MRT station footprints (src/mrt.js)
        const A = Math.abs(areaOf(p)); if (A < FACADE.minArea * 4) continue;
        // ground sampled along every edge (<=6 m apart), not just corners:
        // a dip mid-edge used to drop below the wall base and show a gap
        let gmin = 1e9, gmax = -1e9;
        const sample = (x, z) => { const y = g(x, z); gmin = Math.min(gmin, y); gmax = Math.max(gmax, y); };
        for (let i = 0; i < p.length; i++) {
          const a = p[i], c = p[(i + 1) % p.length], len = Math.hypot(c[0] - a[0], c[1] - a[1]);
          const steps = Math.max(1, Math.ceil(len / 6));
          for (let k = 0; k < steps; k++) sample(a[0] + (c[0] - a[0]) * k / steps, a[1] + (c[1] - a[1]) * k / steps);
        }
        sample(mx, mz);
        // an OSM outline over the sea (the Taipei basin is flat at 0 m, so go by land cover, not height)
        if (gmax < 0.3 && this.data.landAt(cx + mx, cz + mz) === LC.sea) continue;
        const type = BUILDING_TYPES[b.type] || 'yes';
        const levels = b.levels || 0;
        const hgt = Math.min(320, b.height > 2 ? b.height : levels ? levels * 3.2 : (L.defaultHeight[type] ?? (A > 1500 ? 9 : 7.5)));
        const roof = type === 'roof';
        const top = gmax + hgt, base = roof ? gmax + hgt - 0.4 : gmin - L.building.bury;
        const [arch, variant] = archetypeFor(type, levels || Math.round(hgt / 3.2), A, hash(Math.round(mx * 10), Math.round(mz * 10)));
        buildIslandBuilding(walls, roofs, bdetail, p, {
          base, top, ground: gmax, tile: atlasTileUV(arch, variant), arch,
          levels: levels || Math.round(hgt / 3.2), area: A,
          h: hash(Math.round(mx * 10), Math.round(mz * 10)), roofOnly: roof,
        });
        if (!roof && hgt >= 2.5) solidList.push({ kind: 'bld', p, y0: gmin - 0.6, y1: top });
        nb++;
        if (nb % 120 === 0) yield;
      }
    }
    // --- meshes
    const add = (buf, mat, shadow) => { const geo = buf.geometry(); if (!geo) return null; const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.castShadow = !!shadow; grp.add(m); return m; };
    add(water, this.waterMat);
    add(roads, this.roadMat); add(paved, this.pavedMat);
    add(bridges, this.concreteMat, true);
    if (walls.n) {
      const geo = mergeGroups([roofs, walls, bdetail]);
      const m = new THREE.Mesh(geo, [this.roofMat, this.facadeMat, this.detailMat]); m.castShadow = true; m.receiveShadow = true; grp.add(m);
    }
    if (e.detail) {
      // a closer rebuild replaces the earlier one; its colliders are made again
      this.scene.remove(e.detail); e.detail.traverse(o => { if (o.geometry) o.geometry.dispose(); });
      this.stats.detail--; this.stats.buildings -= e.detail.userData.buildings || 0; this.dropSolid(e);
    }
    e.solidList = solidList; e.nearMinor = nearMinor; e.nearBld = nearBld;
    this.scene.add(grp); e.detail = grp; e.buildings = nb; this.stats.detail++; this.stats.buildings += nb;
    grp.userData.buildings = nb;
  }
  piers(b, pts, ys, w, g){
    // a pier every ~32 m where the deck is well above the ground (or water)
    let s = 0, next = 16; const n = pts.length / 2, hw = Math.min(1.4, w * 0.12), col = [0.92, 0.92, 0.92];
    for (let k = 0; k < n - 1; k++) {
      const ax = pts[k * 2], az = pts[k * 2 + 1], bx = pts[k * 2 + 2], bz = pts[k * 2 + 3], L = Math.hypot(bx - ax, bz - az);
      while (next <= s + L) {
        const f = (next - s) / L, x = ax + (bx - ax) * f, z = az + (bz - az) * f, y = ys[k] + (ys[k + 1] - ys[k]) * f, gy = g(x, z);
        const top = y - 1.1;
        if (top - Math.max(gy, ISLAND_LOOK.ocean.y) > 2.4) { const y0 = Math.min(gy, ISLAND_LOOK.ocean.y) - 2; box(b, x, y0, z, hw, (top - y0) / 2, hw, col); }
        next += 32;
      }
      s += L;
    }
  }
  buildSolid(e){
    const R = this.RAPIER, t = e.d;
    if (!e.body) e.body = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(t.cx, 0, t.cz));
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3(1, 0, 0), dir = new THREE.Vector3();
    for (const s of e.solidList || []) {
      if (s.kind === 'bld') {
        const o = obb(s.p); if (o.hu < 0.5 || o.hv < 0.5) continue;
        const hy = (s.y1 - s.y0) / 2;
        q.setFromAxisAngle(up, -o.ang);
        const d = R.ColliderDesc.cuboid(o.hu, hy, o.hv).setTranslation(o.x, s.y0 + hy, o.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.8);
        e.solid.push(this.world.createCollider(d, e.body));
      } else if (s.kind === 'deck') {
        const P = s.pts, n = P.length / 2;
        for (let k = 0; k < n - 1; k++) {
          const ax = P[k * 2], az = P[k * 2 + 1], bx = P[k * 2 + 2], bz = P[k * 2 + 3];
          const ya = s.ys[k], yb = s.ys[k + 1], L = Math.hypot(bx - ax, bz - az); if (L < 0.3) continue;
          dir.set(bx - ax, yb - ya, bz - az).normalize();
          q.setFromUnitVectors(v, dir);
          const thick = 0.5;
          // box under the deck top, a little longer so segments overlap at the joints
          const c = new THREE.Vector3((ax + bx) / 2, (ya + yb) / 2, (az + bz) / 2).addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(q), -thick);
          const d = R.ColliderDesc.cuboid(Math.hypot(L, yb - ya) / 2 + 0.6, thick, s.w / 2).setTranslation(c.x, c.y, c.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(1);
          e.solid.push(this.world.createCollider(d, e.body));
        }
      }
    }
    e.solidDone = true; this.stats.colliders += e.solid.length;
  }
}
// archetype (atlas tile) for an island building, same rules as city.js
function archetypeFor(type, levels, area, h){
  let a;
  if (type === 'university' || type === 'school' || type === 'kindergarten') a = 8;
  else if (type === 'hospital' || type === 'government' || type === 'public') a = 9;
  else if (type === 'hotel') a = 10;
  else if (type === 'commercial' || type === 'retail') a = levels >= 10 ? 4 : 11;
  else if (type === 'temple' || type === 'church') a = 13;
  else if (type === 'industrial' || type === 'warehouse' || type === 'service' || area > 2500) a = 14;
  else if (type === 'parking') a = 15;
  else if (type === 'train_station' || type === 'transportation') a = 19;
  else if (type === 'house' || type === 'bungalow') a = h < 0.5 ? 6 : 18;
  else if (levels >= 18) a = h < 0.55 ? 4 : 16;
  else if (levels >= 12) a = [3, 4, 16, 2][Math.floor(h * 4)];
  else if (levels >= 8) a = [2, 3, 16, 0, 1][Math.floor(h * 5)];
  else a = [7, 0, 1, 12, 5, 17, 18, 6][Math.floor(h * 8)];
  return [a, Math.floor(hash(Math.floor(h * 1e6), 7) * 4)];
}
// a polyline moved sideways by d (left > 0)
function offsetLine(pts, d){
  const n = pts.length / 2, out = new Float32Array(n * 2);
  for (let k = 0; k < n; k++) {
    const a = Math.max(0, k - 1), c = Math.min(n - 1, k + 1);
    let dx = pts[c * 2] - pts[a * 2], dz = pts[c * 2 + 1] - pts[a * 2 + 1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    out[k * 2] = pts[k * 2] + dz * d; out[k * 2 + 1] = pts[k * 2 + 1] - dx * d;
  }
  return out;
}
function dashed(pts, on, gap){
  const out = []; let cur = null, s = 0, phase = 0; const n = pts.length / 2;
  for (let k = 0; k < n - 1; k++) {
    const ax = pts[k * 2], az = pts[k * 2 + 1], bx = pts[k * 2 + 2], bz = pts[k * 2 + 3], L = Math.hypot(bx - ax, bz - az);
    let u = 0;
    while (u < L) {
      const left = (phase < on ? on - phase : on + gap - phase), du = Math.min(left, L - u);
      const x0 = ax + (bx - ax) * u / L, z0 = az + (bz - az) * u / L, x1 = ax + (bx - ax) * (u + du) / L, z1 = az + (bz - az) * (u + du) / L;
      if (phase < on) { if (!cur) cur = [x0, z0]; cur.push(x1, z1); }
      else if (cur) { out.push(new Float32Array(cur)); cur = null; }
      u += du; phase = (phase + du) % (on + gap);
    }
    s += L;
  }
  if (cur) out.push(new Float32Array(cur));
  return out;
}
// several buffers in one geometry, one material group each, in order
function mergeGroups(bufs){
  const g = new THREE.BufferGeometry();
  const total = bufs.reduce((s, b) => s + b.n, 0);
  for (const [k, sz] of Object.entries(bufs[0].attrs)) {
    const a = new Float32Array(total * sz); let off = 0;
    for (const b of bufs) { a.set(b.d[k].subarray(0, b.n * sz), off); off += b.n * sz; }
    g.setAttribute(k, new THREE.BufferAttribute(a, sz));
  }
  let start = 0;
  bufs.forEach((b, i) => { if (b.n) g.addGroup(start, b.n, i); start += b.n; });
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
}
// ground colour: land cover where it is known, otherwise the hill colours
const C_LOW = new THREE.Color(0x3c5a2a), C_MID = new THREE.Color(0x304a22), C_ROCK = new THREE.Color(0x77736a), C_TOP = new THREE.Color(0x7f8a4c), C_ALP = new THREE.Color(0x6d7458);
export function groundColor(lc, h, slope, x, z, out){
  const name = ISLAND_LOOK.lcName[lc];
  if (name === 'sea') return out.set(ISLAND_LOOK.landColors.sea);
  if (name && name !== 'none' && name !== 'forest' && name !== 'scrub') {
    landColor(lc, x, z, out);
  } else {
    out.copy(C_LOW).lerp(C_MID, Math.min(1, h / 350));
    if (h > 750) out.lerp(C_TOP, Math.min(1, (h - 750) / 300));
    if (h > 2800) out.lerp(C_ALP, Math.min(1, (h - 2800) / 500));
    const p = 0.5 + 0.35 * Math.sin(x * 0.021 + Math.sin(z * 0.013) * 2.1) * Math.sin(z * 0.019 + Math.sin(x * 0.017) * 1.7);
    out.multiplyScalar(0.84 + 0.32 * p);
    if (name === 'scrub') out.lerp(new THREE.Color(ISLAND_LOOK.landColors.scrub), 0.5);
  }
  out.lerp(C_ROCK, Math.min(1, Math.max(0, (slope - 0.75) / 0.45)));
  return out;
}
