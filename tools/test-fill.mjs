// Fill-block test (npm run test-fill). Numbers only, no GPU: it does NOT show
// the screen. The game adds plain apartment blocks where OSM has no building
// outlines (tools/build-fill.mjs for the Taipei city data, src/islandFill.js
// per island tile). Checks:
//  - city: every block is clear of the OSM buildings, the carriageways and the
//    street-data edge, and none overlaps another
//  - island: 三重、板橋、台北 tiles get blocks, all on town land, clear of the
//    OSM buildings, roads (by their drawn width) and rails, inside the tile
//  - street-grid town cover: a dense street grid counts as town, a mountain
//    tile gets none
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { decodeChunk, HIGHWAY_TYPES } from '../src/chunkbin.js';
import { decodeTile, LC } from '../src/islandData.js';
import { fillOf } from '../src/islandFill.js';
import { ISLAND, ISLAND_LOOK } from '../src/config/island.js';
import { FILL } from '../src/config/buildings.js';
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) fail++; };
const pip = (p, x, z) => { let c = false; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) { const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c; } return c; };
const segD = (x, z, xa, za, xb, zb) => { const ex = xb - xa, ez = zb - za, l2 = ex * ex + ez * ez || 1e-9; const t = Math.max(0, Math.min(1, ((x - xa) * ex + (z - za) * ez) / l2)); return Math.hypot(xa + ex * t - x, za + ez * t - z); };
// sample points of a flat 4-corner footprint: corners, edge midpoints, centre
const samples = p => { const out = []; for (let k = 0; k < 4; k++) { const a = k * 2, b = ((k + 1) % 4) * 2; out.push([p[a], p[a + 1]], [(p[a] + p[b]) / 2, (p[a + 1] + p[b + 1]) / 2]); }
  out.push([(p[0] + p[4]) / 2, (p[1] + p[5]) / 2]); return out; };
const bb = p => { let a = 1e9, b = -1e9, c = 1e9, d = -1e9; for (let k = 0; k < p.length; k += 2) { a = Math.min(a, p[k]); b = Math.max(b, p[k]); c = Math.min(c, p[k + 1]); d = Math.max(d, p[k + 1]); } return [a, b, c, d]; };
const overlapBB = (u, v) => u[0] < v[1] && v[0] < u[1] && u[2] < v[3] && v[2] < u[3];

// ---- city ---------------------------------------------------------------
const root = new URL('../public/data/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('chunks/index.json', root), 'utf8')), A = index.areaBoundsMeters;
const fill = JSON.parse(readFileSync(new URL('chunks/fill.json', root), 'utf8')).buildings;
const osm = [], roads = [], seen = new Set();
for (const f of readdirSync(new URL('chunks/', root))) if (f.endsWith('.bin')) {
  const b = readFileSync(new URL('chunks/' + f, root)), c = decodeChunk(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  for (const x of c.buildings) if (!seen.has(x.id)) { seen.add(x.id); const p = x.polygon.flat(); osm.push({ p, b: bb(p) }); }
  for (const r of c.roads) roads.push(r);
}
const carriage = [];
for (const f of readdirSync(new URL('surfaces/', root))) { const s = JSON.parse(readFileSync(new URL('surfaces/' + f, root), 'utf8'));
  for (const p of s.carriage || []) { const rings = Array.isArray(p[0]) ? p : [p]; carriage.push({ rings, b: bb(rings[0]) }); } }
const inRings = (rings, x, z) => { let c = false; for (const r of rings) if (pip(r, x, z)) c = !c; return c; };
let inOsm = 0, onRoad = 0, offEdge = 0, overlap = 0;
const fb = fill.map(f => { const p = f.polygon.flat(); return { p, b: bb(p) }; });
for (const [i, f] of fb.entries()) {
  const S = samples(f.p);
  if (osm.some(o => overlapBB(o.b, f.b) && (S.some(([x, z]) => pip(o.p, x, z)) || samples4(o.p).some(([x, z]) => pip(f.p, x, z))))) inOsm++;
  if (carriage.some(o => overlapBB(o.b, f.b) && S.some(([x, z]) => inRings(o.rings, x, z)))) onRoad++;
  if (f.b[0] < A.minX + FILL.edgeGap - 2 || f.b[1] > A.maxX - FILL.edgeGap + 2 || f.b[2] < A.minZ + FILL.edgeGap - 2 || f.b[3] > A.maxZ - FILL.edgeGap + 2) offEdge++;
  for (let j = i + 1; j < fb.length; j++) if (overlapBB(fb[j].b, f.b) && samples(fb[j].p).some(([x, z]) => pip(f.p, x, z))) overlap++;
}
function samples4(p){ const out = []; for (let k = 0; k < p.length; k += 2) out.push([p[k], p[k + 1]]); return out; }
check('city: fill blocks exist', fill.length > 2000, fill.length + ' blocks');
check('city: no block inside or over an OSM building', inOsm === 0, inOsm + ' of ' + fill.length);
check('city: no block on a carriageway', onRoad === 0, onRoad + ' of ' + fill.length);
check('city: blocks keep off the street-data edge', offEdge === 0, offEdge + ' of ' + fill.length);
check('city: blocks do not overlap each other', overlap === 0, overlap + ' pairs');

// ---- island -------------------------------------------------------------
const T = ISLAND.tile, LN = T / ISLAND.lcCell;
const tile = (tx, tz) => { let b = readFileSync(new URL(`island/t/${tx}/${tz}.bin`, root)); if (b[0] === 0x1f) b = gunzipSync(b); return decodeTile(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const PATHS = new Set(['footway', 'path', 'steps', 'cycleway', 'pedestrian']);
for (const [name, tx, tz, min] of [['三重', -5, -3, 500], ['板橋', -8, 3, 300], ['台北', -1, -1, 300]]) {
  const t = tile(tx, tz), f = fillOf(t);
  let notTown = 0, inB = 0, onR = 0, outT = 0;
  const ob = t.buildings.map(b => ({ p: b.pts, b: bb(b.pts) }));
  const rs = t.roads.filter(r => !(r.flags & 2)).map(r => { const hw = HIGHWAY_TYPES[r.hw], W = ISLAND_LOOK.roadWidth[hw] ?? 4;
    return { p: r.pts, half: PATHS.has(hw) ? 0.9 : (r.lanes ? Math.max(W, Math.min(30, r.lanes * 3.3)) : W) / 2, b: bb(r.pts) }; });
  for (const r of t.rails) if (!(r.flags & 2)) rs.push({ p: r.pts, half: 1.7, b: bb(r.pts) });
  for (const x of f) {
    const S = samples(x.pts), q = bb(x.pts);
    const [cx, cz] = S[S.length - 1];
    if (t.lc[Math.floor((cz + T / 2) / ISLAND.lcCell) * LN + Math.floor((cx + T / 2) / ISLAND.lcCell)] !== LC.town) notTown++;
    if (ob.some(o => overlapBB(o.b, q) && (S.some(([a, c]) => pip(o.p, a, c)) || samples4(o.p).some(([a, c]) => pip(x.pts, a, c))))) inB++;
    if (rs.some(r => r.b[0] - r.half < q[1] && q[0] < r.b[1] + r.half && r.b[2] - r.half < q[3] && q[2] < r.b[3] + r.half &&
      S.some(([a, c]) => { for (let k = 2; k < r.p.length; k += 2) if (segD(a, c, r.p[k - 2], r.p[k - 1], r.p[k], r.p[k + 1]) < r.half) return true; return false; }))) onR++;
    if (q[0] < -T / 2 || q[1] > T / 2 || q[2] < -T / 2 || q[3] > T / 2) outT++;
  }
  check(`island ${name}: blocks added`, f.length >= min, f.length + ' blocks, ' + t.buildings.length + ' OSM outlines');
  check(`island ${name}: blocks only on town land`, notTown === 0, notTown + ' of ' + f.length);
  check(`island ${name}: clear of OSM buildings`, inB === 0, inB + ' of ' + f.length);
  check(`island ${name}: clear of roads and rails`, onR === 0, onR + ' of ' + f.length);
  check(`island ${name}: inside the tile`, outT === 0, outT + ' of ' + f.length);
}
{ // 玉山 area: mountains, no street grid
  const t = tile(-57, 169); let town = 0; for (const v of t.lc) if (v === LC.town) town++;
  check('island 玉山 tile: no town land, no blocks', town === 0 && fillOf(t).length === 0, town + ' town cells');
}
{ // 三重: street-grid town cover turns most of the untagged land into town
  const t = tile(-5, -3); let town = 0; for (const v of t.lc) if (v === LC.town) town++;
  check('island 三重 tile: street grid counts as town', town > LN * LN * 0.5, town + ' of ' + LN * LN + ' cells');
}
console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
