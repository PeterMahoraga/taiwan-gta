import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TREES } from './config/trees.js';
import { tintedMaterial } from './tinted.js';
// Low-poly trees, made here in code (no external model). The crown is a few
// lumpy spheres whose normals point out from each lump's centre, bent up a
// little, so the crown shades as one soft volume instead of showing the
// flat faces or the dark middle seam of crossed planes. Darker underneath
// and inside (vertex colour) as a cheap stand-in for shadowing.

function rng(seed){ let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// One lump: icosphere, vertices pushed in/out by a hash, normals from centre.
function lump(r, cx, cy, cz, detail, rand, dark){
  const g = new THREE.IcosahedronGeometry(r, detail);
  const p = g.attributes.position, nrm = new Float32Array(p.count * 3), col = new Float32Array(p.count * 3);
  const jit = new Map(); // same position -> same push (keeps the lump closed)
  for (let k = 0; k < p.count; k++) {
    const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
    const key = x.toFixed(3) + ',' + y.toFixed(3) + ',' + z.toFixed(3);
    if (!jit.has(key)) jit.set(key, 0.82 + rand() * 0.3);
    const s = jit.get(key), ny = y / r;
    p.setXYZ(k, cx + x * s, cy + y * s * 0.86, cz + z * s);
    const n = new THREE.Vector3(x, y + r * 0.45, z).normalize();
    nrm[k * 3] = n.x; nrm[k * 3 + 1] = n.y; nrm[k * 3 + 2] = n.z;
    const shade = (0.62 + 0.38 * (ny * 0.5 + 0.5)) * dark * (0.9 + 0.2 * (s - 0.82) / 0.3);
    col[k * 3] = shade; col[k * 3 + 1] = shade; col[k * 3 + 2] = shade;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(p.count).fill(1), 1));
  g.deleteAttribute('uv');
  return g.index ? g.toNonIndexed() : g;
}
function trunk(r, h, sides, bark){
  const g = new THREE.CylinderGeometry(r * 0.7, r, h, sides, 1, true); g.translate(0, h / 2, 0);
  const n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) { col[k * 3] = bark[0]; col[k * 3 + 1] = bark[1]; col[k * 3 + 2] = bark[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.deleteAttribute('uv');
  g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(n), 1));
  return g.index ? g.toNonIndexed() : g;
}

// kind 'street': 行道樹, about 7 m, rounder; 'hill': broadleaf forest tree,
// about 9 m, fewer triangles (many thousands are drawn).
// Crown vertex colours are brightness only; the green comes from the
// instance colour, which (src/tinted.js) leaves the trunk alone.
const geoCache = {};
export function treeGeometry(kind = 'street'){
  if (geoCache[kind]) return geoCache[kind];
  const C = TREES[kind], rand = rng(C.seed), parts = [];
  const bark = new THREE.Color(TREES.bark); // linear after Color's sRGB conversion
  if (C.trunkSides) parts.push(trunk(C.trunkR, C.trunkH + C.crownR * 0.6, C.trunkSides, [bark.r, bark.g, bark.b]));
  for (let i = 0; i < C.lumps; i++) {
    const a = (i / C.lumps) * Math.PI * 2 + rand() * 0.8, d = i === 0 ? 0 : C.crownR * 0.55;
    const r = C.crownR * (i === 0 ? 1 : 0.72 + rand() * 0.2);
    parts.push(lump(r, Math.cos(a) * d, C.trunkH + C.crownR * (i === 0 ? 0.9 : 0.55 + rand() * 0.5), Math.sin(a) * d,
      C.detail, rand, i === 0 ? 1 : 0.92));
  }
  const g = mergeGeometries(parts, false); g.computeBoundingSphere();
  return (geoCache[kind] = g);
}

let mat = null;
export function treeMaterial(){ return mat || (mat = tintedMaterial({ roughness: 0.92, metalness: 0 }, 'tree-v3')); }

// green per instance (multiplies the vertex brightness)
const LEAF = TREES.leafColors.map(h => new THREE.Color(h));
export function leafColor(rand, out = new THREE.Color()){
  return out.copy(LEAF[Math.floor(rand() * LEAF.length) % LEAF.length]).multiplyScalar(0.85 + rand() * 0.3);
}

// Hash of a grid cell, 0..1 (same tree in the same place after every rebuild).
function hash2(i, j, k){ let h = (i * 374761393 + j * 668265263 + k * 2147483647) | 0;
  h = (h ^ (h >>> 13)) * 1274126177 | 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }

// Forest on the hills around (cx,cz): one candidate per grid cell, kept where
// the ground is above the city floor and not a cliff. Full trees near the
// centre, 20-triangle trees further out. Returns a Group, or null when there
// is no hill here.
// allow(x, z, h): chance 0..1 that a tree may stand here, or null for the
// default (thin out toward the town by height)
export function hillForest(cx, cz, heightAt, quality = 'high', allow = null){
  const F = TREES.forest, cell = F.cell, qf = F.quality[quality] ?? 1, R = F.radius * qf, RN = F.nearRadius * qf;
  const i0 = Math.floor((cx - R) / cell), i1 = Math.floor((cx + R) / cell);
  const j0 = Math.floor((cz - R) / cell), j1 = Math.floor((cz + R) / cell);
  const near = [], far = [];
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    if (hash2(i, j, 1) > F.cover) continue;
    const x = (i + hash2(i, j, 2)) * cell, z = (j + hash2(i, j, 3)) * cell;
    const d2 = (x - cx) ** 2 + (z - cz) ** 2;
    if (d2 > R * R) continue;
    const h = heightAt(x, z);
    const a = allow ? allow(x, z, h) : null;
    if (a === null) { if (h < F.minH[0] || hash2(i, j, 7) > (h - F.minH[0]) / (F.minH[1] - F.minH[0])) continue; } // thin out toward town
    else if (hash2(i, j, 7) >= a) continue;
    const sl = Math.hypot(heightAt(x + 4, z) - heightAt(x - 4, z), heightAt(x, z + 4) - heightAt(x, z - 4)) / 8;
    if (sl > F.maxSlope) continue;
    // trees stand in the slope: sink the trunk base a little on the low side
    // last 25% of the radius: trees get smaller and sparser, so the forest has no hard edge
    const edge = Math.min(1, Math.max(0, (Math.sqrt(d2) / R - 0.75) / 0.25));
    if (hash2(i, j, 6) < edge * 0.7) continue;
    (d2 < RN * RN ? near : far).push(x, h - Math.min(1.2, sl * 1.5), z, hash2(i, j, 4), hash2(i, j, 5), 1 - edge * 0.55);
  }
  if (!near.length && !far.length) return null;
  const grp = new THREE.Group();
  for (const [list, kind] of [[near, 'hill'], [far, 'hillFar']]) {
    const n = list.length / 6; if (!n) continue;
    const im = new THREE.InstancedMesh(treeGeometry(kind), treeMaterial(), n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3(), c = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    for (let k = 0; k < n; k++) {
      const a = list[k * 6 + 3], b = list[k * 6 + 4], sc = (F.scale[0] + (F.scale[1] - F.scale[0]) * b) * list[k * 6 + 5];
      q.setFromAxisAngle(up, a * Math.PI * 2);
      m.compose(v.set(list[k * 6] - cx, list[k * 6 + 1], list[k * 6 + 2] - cz), q, s.set(sc * (0.9 + a * 0.2), sc, sc * (0.9 + b * 0.2)));
      im.setMatrixAt(k, m);
      let t = (a * 7.31 + b * 3.17) % 1;
      im.setColorAt(k, leafColor(() => (t = (t * 9.73 + 0.37) % 1), c));
    }
    im.castShadow = false; im.receiveShadow = kind === 'hill'; im.userData.kind = kind;
    im.computeBoundingSphere();
    grp.add(im);
  }
  grp.position.set(cx, 0, cz); // instances relative to the centre (small numbers far from the origin)
  grp.userData.count = (near.length + far.length) / 6;
  return grp;
}
export function disposeForest(g){ for (const c of g.children) c.dispose(); }
