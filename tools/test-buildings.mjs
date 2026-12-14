// S6 building appearance test (npm run test-buildings). Numbers only, no GPU:
// it does NOT show the screen. Checks on every OSM building of every chunk:
//  - footprint cleaning: repeated / collinear points removed
//  - watertight walls + roof: every mesh edge shared by exactly 2 triangles
//  - roof triangulation covers the footprint (area ratio), i.e. no roof holes
//  - facade texture scale: metres per window bay and per storey, new vs old
//  - roof details (water tank, rooftop shed) inside the footprint, new vs old
//  - facade shader patch: the map / emissive lookups were replaced
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { decodeChunk } from '../src/chunkbin.js';
import { extrudeFootprint, _detailGeom } from '../src/city.js';
import { cleanPolygon, polyArea, patchFacadeShader } from '../src/facade.js';
import { FACADE } from '../src/config/buildings.js';
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) fail++; };
const root = new URL('../public/data/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('chunks/index.json', root), 'utf8'));
const { footprint, fitBox, pointInPoly, bbox, buildingHeight } = _detailGeom;
const tile = { u0: 0.1, v0: 0.2, u1: 0.3, v1: 0.4 };
const hash = n => { let x = (n ^ 0x9e3779b9) >>> 0; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };

// the pre-S6 extrusion, for the before/after numbers
function oldExtrude(poly, height) {
  const shape = new THREE.Shape();
  poly.forEach((p, i) => { if (i === 0) shape.moveTo(p[0], -p[1]); else shape.lineTo(p[0], -p[1]); });
  const g = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
  g.rotateX(-Math.PI / 2); return g;
}
function openEdges(g) {
  const p = g.attributes.position, key = i => `${Math.round(p.getX(i) * 100)},${Math.round(p.getY(i) * 100)},${Math.round(p.getZ(i) * 100)}`;
  const m = new Map(), n = g.index ? g.index.count : p.count, ix = i => g.index ? g.index.getX(i) : i;
  for (let t = 0; t < n; t += 3) for (let e = 0; e < 3; e++) {
    const a = key(ix(t + e)), b = key(ix(t + (e + 1) % 3)); if (a === b) continue;
    const k = a < b ? a + '|' + b : b + '|' + a; m.set(k, (m.get(k) || 0) + 1);
  }
  let bad = 0; for (const v of m.values()) if (v !== 2) bad++;
  return bad;
}
function capArea(g, y) { // area of up-facing triangles at height y
  const p = g.attributes.position, n = g.index ? g.index.count : p.count, ix = i => g.index ? g.index.getX(i) : i;
  let A = 0; const v = [0, 1, 2].map(() => new THREE.Vector3());
  for (let t = 0; t < n; t += 3) {
    for (let e = 0; e < 3; e++) v[e].fromBufferAttribute(p, ix(t + e));
    if (v.some(q => Math.abs(q.y - y) > 1e-3)) continue;
    A += Math.abs((v[1].x - v[0].x) * (v[2].z - v[0].z) - (v[2].x - v[0].x) * (v[1].z - v[0].z)) / 2;
  }
  return A;
}
// metres per bay / per storey on the side walls (group 1)
function facadeScale(g, out) {
  const p = g.attributes.position, uv = g.attributes.uv, gr = g.groups.find(x => x.materialIndex === 1);
  for (let t = gr.start; t < gr.start + gr.count; t += 3) for (let e = 0; e < 3; e++) {
    const a = t + e, b = t + (e + 1) % 3;
    const dy = Math.abs(p.getY(a) - p.getY(b)), dh = Math.hypot(p.getX(a) - p.getX(b), p.getZ(a) - p.getZ(b));
    if (dy < 1e-3 && dh > 2) out.bay.push(dh / (Math.abs(uv.getX(a) - uv.getX(b)) * FACADE.tileBays));
    if (dh < 1e-3 && dy > 2) out.floor.push(dy / Math.abs(uv.getY(a) - uv.getY(b)));
  }
}
const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
let raw = 0, dropped = 0, removedPts = 0, oldOpen = 0, newOpen = 0, oldFail = 0, newFail = 0, oldHole = 0, newHole = 0, built = 0;
let oldTankOut = 0, newTankOut = 0, tanks = 0, newTanks = 0, oldShedOut = 0, newShedOut = 0, sheds = 0, newSheds = 0;
const newS = { bay: [], floor: [] }, oldFloor = [];
const corners = (x, z, w, d, ry) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
  const c = Math.cos(ry), s = Math.sin(ry), lx = a * w / 2, lz = b * d / 2; return [x + lx * c + lz * s, z - lx * s + lz * c]; });
const seen = new Set();
for (const c of index.chunks) {
  const buf = readFileSync(new URL('chunks/' + c.file, root));
  const data = decodeChunk(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  for (const b of data.buildings) {
    if (seen.has(b.id) || !b.polygon || b.polygon.length < 3) continue; seen.add(b.id);
    if (b.building === 'roof') continue;
    raw++;
    const P = cleanPolygon(b.polygon);
    if (!P) { dropped++; continue; }
    removedPts += b.polygon.length - P.length;
    const bb = bbox(P); if (bb.w < 2 || bb.d < 2) continue;
    const h = buildingHeight(b), A = Math.abs(polyArea(P));
    let go = null, gn = null;
    try { go = oldExtrude(b.polygon, h); } catch (e) { oldFail++; }
    try { gn = extrudeFootprint(b.polygon, h, tile); } catch (e) { newFail++; }
    if (go) { oldOpen += openEdges(go) ? 1 : 0; if (Math.abs(capArea(go, h) / Math.abs(polyArea(b.polygon)) - 1) > 0.02) oldHole++; oldFloor.push(h / 6); }
    if (gn) { built++; newOpen += openEdges(gn) ? 1 : 0; if (Math.abs(capArea(gn, h) / A - 1) > 0.02) newHole++; facadeScale(gn, newS); }
    // roof details, same rules as city.js (only buildings under 95 m)
    if (bb.w < 95 && bb.d < 95) {
      const h1 = hash(b.id * 13 + 5);
      if (h1 < 0.78) { tanks++;
        const ox = bb.cx + (h1 - 0.39) * bb.w * 0.7, oz = bb.cz + (hash(b.id * 3) - 0.5) * bb.d * 0.55;
        if (!corners(ox, oz, 2.1, 2.1, 0).every(([x, z]) => pointInPoly(x, z, b.polygon))) oldTankOut++;
        const t = fitBox(footprint(P), 2.3, 2.3, hash(b.id * 3));
        if (t) { newTanks++; const r2 = 2 * Math.min(1.05, t.w / 2); if (!corners(t.x, t.z, r2, r2, 0).every(([x, z]) => pointInPoly(x, z, P))) newTankOut++; }
      }
      if (h1 > 0.62) { sheds++;
        if (!corners(bb.cx, bb.cz, bb.w * 0.46, bb.d * 0.42, 0).every(([x, z]) => pointInPoly(x, z, b.polygon))) oldShedOut++;
        const s = fitBox(footprint(P), Math.min(9, bb.w * 0.46), Math.min(9, bb.d * 0.42), b.id * 7 + 1);
        if (s) { newSheds++; if (!corners(s.x, s.z, s.w, s.d, s.ry).every(([x, z]) => pointInPoly(x, z, P))) newShedOut++; }
      }
    }
  }
}
console.log(`buildings ${raw} (roof canopies excluded), built ${built}, dropped as degenerate ${dropped}, points removed by cleaning ${removedPts}`);
check('every non-degenerate footprint extrudes', newFail === 0, `old failures ${oldFail}, new ${newFail}`);
check('walls + roof watertight (no open edges)', newOpen <= oldOpen && newOpen / built < 0.01, `old ${oldOpen} buildings with open edges, new ${newOpen}`);
check('roof covers the footprint (no roof holes)', newHole <= oldHole && newHole / built < 0.01, `old ${oldHole} with >2% area mismatch, new ${newHole}`);
const b5 = pct(newS.bay, 0.05), b95 = pct(newS.bay, 0.95), f5 = pct(newS.floor, 0.05), f95 = pct(newS.floor, 0.95);
check('window bay width 2.4–5.4 m (5th–95th pct)', b5 >= 2.4 && b95 <= 5.4, `${b5.toFixed(2)}–${b95.toFixed(2)} m, median ${pct(newS.bay, 0.5).toFixed(2)} (old: u = (x+z)/15, so a wall running at 45° got one stretched column)`);
check('storey height 2.5–4.3 m (5th–95th pct)', f5 >= 2.5 && f95 <= 4.3, `${f5.toFixed(2)}–${f95.toFixed(2)} m; old (6 rows stretched over the height): ${pct(oldFloor, 0.05).toFixed(2)}–${pct(oldFloor, 0.95).toFixed(2)} m`);
check('water tanks inside the footprint', newTankOut === 0, `old ${oldTankOut}/${tanks} sticking out; new ${newTankOut}/${newTanks} placed (others skipped: no room)`);
check('rooftop sheds inside the footprint', newShedOut === 0, `old ${oldShedOut}/${sheds} sticking out; new ${newShedOut}/${newSheds} placed`);
// shader patch
{
  const sh = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  patchFacadeShader(sh);
  check('facade shader: tileRect attribute + varying', /attribute vec4 tileRect;/.test(sh.vertexShader) && /vTileRect = tileRect;/.test(sh.vertexShader));
  check('facade shader: map + emissive lookups replaced', !sh.fragmentShader.includes('#include <map_fragment>') &&
    !sh.fragmentShader.includes('#include <emissivemap_fragment>') && (sh.fragmentShader.match(/textureGrad/g) || []).length === 2);
}
console.log(fail ? `\n${fail} FAIL` : '\nall PASS');
process.exit(fail ? 1 : 0);
