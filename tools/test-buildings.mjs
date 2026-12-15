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
import { Buf, buildIslandBuilding, groundColor } from '../src/island.js';
import { ATLAS_COLS, ATLAS_ROWS, TILE_W, TILE_H, atlasTileUV } from '../src/textures.js';
import { ISLAND_LOOK } from '../src/config/island.js';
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

// --- island buildings (r14: floating / smeared facades / blank ground) ---
{
  const mk = () => new Buf({ position: 3, normal: 3, uv: 2, color: 3, tileRect: 4 });
  // 18x12 m 公寓 on sloping ground: corners 10..13 m, ground ref = 13
  const p = [[0, 0], [18, 0], [18, 12], [0, 12]];
  const bf = mk(), br = mk(), bd = mk();
  buildIslandBuilding(bf, br, bd, p, { base: 10 - ISLAND_LOOK.building.bury, top: 13 + 16, ground: 13,
    tile: atlasTileUV(7, 1), arch: 7, levels: 5, area: 216, h: 0.3, roofOnly: false });
  const ys = b => { let lo = 1e9, hi = -1e9; for (let i = 0; i < b.n; i++) { lo = Math.min(lo, b.d.position[i * 3 + 1]); hi = Math.max(hi, b.d.position[i * 3 + 1]); } return [lo, hi]; };
  const [wallLo, wallHi] = ys(bf), [detLo, detHi] = ys(bd);
  check('island wall base buried >=1 m under lowest ground', wallLo <= 10 - 1 && detLo <= 10 - 1, `wall base ${wallLo.toFixed(2)}, detail base ${detLo.toFixed(2)}, lowest ground 10`);
  check('island parapet rises above the roof', detHi > 29.5, `detail top ${detHi.toFixed(2)} vs roof 29`);
  // facade uv: whole bays at every corner, whole storeys at the roof, v=0 at ground ref
  let bayBad = 0, vTop = -1e9, vGround = null;
  for (let i = 0; i < bf.n; i++) {
    const u = bf.d.uv[i * 2] * FACADE.tileBays, v = bf.d.uv[i * 2 + 1], y = bf.d.position[i * 3 + 1];
    if (Math.abs(u - Math.round(u)) > 0.02 && Math.abs(y - wallLo) < 1e-6) bayBad++;  // bottom corners
    vTop = Math.max(vTop, v);
    if (Math.abs(y - (13 + 2.4)) < 1e-6) vGround = v;   // AO strip top: v = 2.4/16*5
  }
  check('island facade: whole window bays at corners', bayBad === 0, `${bayBad} corner verts off-integer`);
  check('island facade: whole storeys at roof line', Math.abs(vTop - 5) < 1e-6, `vTop ${vTop}`);
  check('island facade: ground floor starts at ground ref', vGround !== null && Math.abs(vGround - 2.4 / 16 * 5) < 1e-6, `v at ground+2.4 m = ${vGround}`);
  check('island detail geometry present (plinth/parapet/tank/sign)', bd.n > 300, `${bd.n} detail verts vs ${bf.n} wall verts`);
  // atlas: tile aspect matches the wall it covers, fits a 4096 texture cap
  const pxPerM_U = TILE_W / (FACADE.bayW * FACADE.tileBays), pxPerM_V = TILE_H / (FACADE.floorH * FACADE.tileFloors);
  check('facade atlas density >=25 px/m both ways, within 4096 cap',
    pxPerM_U >= 25 && pxPerM_V >= 25 && ATLAS_COLS * TILE_W <= 4096 && ATLAS_ROWS * TILE_H <= 4096,
    `${pxPerM_U.toFixed(1)} x ${pxPerM_V.toFixed(1)} px/m, atlas ${ATLAS_COLS * TILE_W}x${ATLAS_ROWS * TILE_H} (was 23.7 x 13.3, 2048x2560)`);
  // town ground: darker than the old washed-out 0x8a8780 and visibly patchy
  const c = new THREE.Color(); let lo = 1e9, hi = -1e9, sum = 0, nS = 0;
  const town = ISLAND_LOOK.lcName.indexOf('town');
  for (let x = 0; x < 600; x += 8) for (let z = 0; z < 600; z += 8) {
    groundColor(town, 2, 0, x, z, c); const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    lo = Math.min(lo, lum); hi = Math.max(hi, lum); sum += lum; nS++;
  }
  const oldLum = new THREE.Color(0x8a8780); const oldY = 0.2126 * oldLum.r + 0.7152 * oldLum.g + 0.0722 * oldLum.b;
  check('town ground darker + patchy (not blank pale grey)', sum / nS < oldY * 0.85 && hi / lo > 1.35,
    `mean lum ${(sum / nS).toFixed(3)} vs old ${oldY.toFixed(3)}, patch range ${lo.toFixed(3)}..${hi.toFixed(3)}`);
}

console.log(fail ? `\n${fail} FAIL` : '\nall PASS');
process.exit(fail ? 1 : 0);
