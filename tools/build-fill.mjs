#!/usr/bin/env node
/**
 * build-fill.mjs — 補上 OSM 沒畫到的建築（台北街區裡的空地）。
 *
 * OSM 在北科大周邊只有一部分房子有畫輪廓，其餘街廓在遊戲裡就是一大片空地
 * （看起來像沒有建模）。這支工具找出「不是道路、人行道、步道、公園、校園、
 * 廣場，也不在任何 OSM 建築旁」的空地，沿最近的街道方向排上公寓樓，
 * 越靠街的越先排，做出台北街區沿街的樓面。
 *
 * 這些樓是遊戲自己補的，不是 OSM 資料：輸出在
 *   public/data/chunks/fill.json   { note, buildings:[{id,chunk,levels,building,polygon}] }
 * id 從 4,000,000,000 起，不會和 OSM id 撞；src/city.js 載入 chunk 時併進去。
 *
 * 輸入：public/data/chunks/*.bin（建築、道路）、public/data/surfaces/*.json（地面種類）
 * 用法：node tools/build-fill.mjs
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeChunk } from '../src/chunkbin.js';
import { FILL } from '../src/config/buildings.js';
import { Obstacles } from '../src/footprintCheck.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CH = join(ROOT, 'public', 'data', 'chunks'), SF = join(ROOT, 'public', 'data', 'surfaces');
const index = JSON.parse(readFileSync(join(CH, 'index.json'), 'utf8'));
const A = index.areaBoundsMeters, C = FILL.cell;
const NX = Math.ceil((A.maxX - A.minX) / C), NZ = Math.ceil((A.maxZ - A.minZ) / C);
const occ = new Uint8Array(NX * NZ);          // 0 free, 1 taken, 2 road (for distance)
const cellX = i => A.minX + (i + 0.5) * C, cellZ = j => A.minZ + (j + 0.5) * C;

// ---- rasterise ---------------------------------------------------------------
function fillRings(rings, val, grow = 0){
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for(const r of rings) for(let k = 0; k < r.length; k += 2){
    minX = Math.min(minX, r[k]); maxX = Math.max(maxX, r[k]); minZ = Math.min(minZ, r[k + 1]); maxZ = Math.max(maxZ, r[k + 1]); }
  const i0 = Math.max(0, Math.floor((minX - grow - A.minX) / C)), i1 = Math.min(NX - 1, Math.floor((maxX + grow - A.minX) / C));
  const j0 = Math.max(0, Math.floor((minZ - grow - A.minZ) / C)), j1 = Math.min(NZ - 1, Math.floor((maxZ + grow - A.minZ) / C));
  for(let j = j0; j <= j1; j++){
    const z = cellZ(j);
    for(let i = i0; i <= i1; i++){
      const x = cellX(i); let inside = false, near = false;
      for(const r of rings){
        for(let k = 0, n = r.length, l = n - 2; k < n; l = k, k += 2){
          const xa = r[l], za = r[l + 1], xb = r[k], zb = r[k + 1];
          if((za > z) !== (zb > z) && x < (xb - xa) * (z - za) / (zb - za) + xa) inside = !inside;
          if(grow > 0 && !near && segDist(x, z, xa, za, xb, zb) < grow) near = true;
        }
      }
      if(inside || near){ const c = j * NX + i; if(occ[c] < val || val === 2) occ[c] = Math.max(occ[c], val); }
    }
  }
}
function segDist(x, z, xa, za, xb, zb){
  const ex = xb - xa, ez = zb - za, l2 = ex * ex + ez * ez || 1e-9;
  const t = Math.max(0, Math.min(1, ((x - xa) * ex + (z - za) * ez) / l2));
  return Math.hypot(xa + ex * t - x, za + ez * t - z);
}
function strokeLine(pts, half, val){
  for(let k = 1; k < pts.length; k++){
    const [xa, za] = pts[k - 1], [xb, zb] = pts[k];
    const i0 = Math.max(0, Math.floor((Math.min(xa, xb) - half - A.minX) / C)), i1 = Math.min(NX - 1, Math.floor((Math.max(xa, xb) + half - A.minX) / C));
    const j0 = Math.max(0, Math.floor((Math.min(za, zb) - half - A.minZ) / C)), j1 = Math.min(NZ - 1, Math.floor((Math.max(za, zb) + half - A.minZ) / C));
    for(let j = j0; j <= j1; j++) for(let i = i0; i <= i1; i++)
      if(segDist(cellX(i), cellZ(j), xa, za, xb, zb) < half){ const c = j * NX + i; occ[c] = Math.max(occ[c], val); }
  }
}
const flat = p => p.flatMap(q => q);

const buildings = [], roads = [], seen = new Set();
for(const f of readdirSync(CH)) if(f.endsWith('.bin')){
  const b = readFileSync(join(CH, f)), c = decodeChunk(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  for(const x of c.buildings) if(!seen.has(x.id)){ seen.add(x.id); buildings.push(x); }
  for(const r of c.roads) roads.push(r);
}
// exact outlines, checked for every candidate (the raster alone lets corners touch)
const obs = new Obstacles(32);
// ground that is something on purpose: roads, kerbs, paths, parks, schools, squares
for(const f of readdirSync(SF)) if(f.endsWith('.json')){
  const s = JSON.parse(readFileSync(join(SF, f), 'utf8'));
  for(const [kind, v] of Object.entries(s)){
    if(!Array.isArray(v)) continue;
    const val = kind === 'carriage' ? 2 : 1, grow = kind === 'carriage' || kind === 'sidewalk' ? FILL.kerbGap : FILL.openGap;
    for(const p of v){ const rings = p.length && Array.isArray(p[0]) ? p : [p]; fillRings(rings, val, grow);
      if(kind === 'carriage' || kind === 'sidewalk') obs.area(rings); }
  }
}
// every OSM way (service roads, footways, alleys) with room either side
for(const r of roads){
  const pts = r.polyline; if(!pts || pts.length < 2) continue;
  const half = (FILL.roadHalf[r.highway] ?? FILL.roadHalf.other) + FILL.kerbGap;
  strokeLine(pts, half, ['footway', 'path', 'steps', 'cycleway'].includes(r.highway) ? 1 : 2);
  obs.line(pts.flat(), FILL.roadHalf[r.highway] ?? FILL.roadHalf.other);
}
for(const b of buildings){ fillRings([flat(b.polygon)], 1, FILL.buildingGap); obs.ring(flat(b.polygon), FILL.exactGap); }
// keep off the data edge (buildings there are cut in half)
for(let j = 0; j < NZ; j++) for(let i = 0; i < NX; i++){
  const x = cellX(i), z = cellZ(j);
  if(x < A.minX + FILL.edgeGap || x > A.maxX - FILL.edgeGap || z < A.minZ + FILL.edgeGap || z > A.maxZ - FILL.edgeGap) occ[j * NX + i] = Math.max(occ[j * NX + i], 1);
}

// distance (in cells) to the nearest street, breadth first
const dist = new Int32Array(NX * NZ).fill(1 << 30), queue = new Int32Array(NX * NZ); let qh = 0, qt = 0;
for(let c = 0; c < occ.length; c++) if(occ[c] === 2){ dist[c] = 0; queue[qt++] = c; }
while(qh < qt){ const c = queue[qh++], i = c % NX, j = (c - i) / NX;
  for(const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]){ const a = i + di, b = j + dj;
    if(a < 0 || b < 0 || a >= NX || b >= NZ) continue; const n = b * NX + a;
    if(dist[n] > dist[c] + 1){ dist[n] = dist[c] + 1; queue[qt++] = n; } } }

// nearest road direction (segment grid)
const G = 40, segGrid = new Map();
const segs = roads.filter(r => r.polyline && r.polyline.length > 1 && !['footway', 'path', 'steps', 'cycleway'].includes(r.highway))
  .flatMap(r => r.polyline.slice(1).map((p, k) => [r.polyline[k], p]));
for(const s of segs){ const gx = Math.floor((s[0][0] + s[1][0]) / 2 / G), gz = Math.floor((s[0][1] + s[1][1]) / 2 / G);
  const k = gx + ',' + gz; if(!segGrid.has(k)) segGrid.set(k, []); segGrid.get(k).push(s); }
function roadDir(x, z){
  let best = 1e9, d = [1, 0];
  const gx = Math.floor(x / G), gz = Math.floor(z / G);
  for(let a = -2; a <= 2; a++) for(let b = -2; b <= 2; b++) for(const [p, q] of segGrid.get((gx + a) + ',' + (gz + b)) || []){
    const e = segDist(x, z, p[0], p[1], q[0], q[1]); if(e < best){ best = e; const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; d = [(q[0] - p[0]) / l, (q[1] - p[1]) / l]; } }
  return d;
}

// ---- place -------------------------------------------------------------------
const hash = (a, b, k) => { const v = Math.sin(a * 127.1 + b * 311.7 + k * 74.7) * 43758.5453; return v - Math.floor(v); };
const cand = [];
for(let c = 0; c < occ.length; c++) if(occ[c] === 0 && dist[c] < 1 << 29) cand.push(c);
cand.sort((p, q) => dist[p] - dist[q] || p - q);
const free = (x, z) => { const i = Math.floor((x - A.minX) / C), j = Math.floor((z - A.minZ) / C);
  return i >= 0 && j >= 0 && i < NX && j < NZ && occ[j * NX + i] === 0; };
const out = []; let id = 4000000000;
for(const c of cand){
  if(occ[c] !== 0) continue;
  const i = c % NX, j = (c - i) / NX, x0 = cellX(i), z0 = cellZ(j);
  const [ux, uz] = roadDir(x0, z0), vx = -uz, vz = ux;   // u along the street, v away from it
  for(const [w, d] of FILL.sizes){
    const W = w * (0.9 + 0.2 * hash(i, j, 1)), D = d * (0.9 + 0.2 * hash(i, j, 2));
    // the footprint starts at this cell and reaches away from the street, whichever side that is
    const away = dist[Math.min(occ.length - 1, c + (Math.abs(vx) > Math.abs(vz) ? Math.sign(vx) : NX * Math.sign(vz)))] >= dist[c] ? 1 : -1;
    const cx = x0 + vx * away * (D / 2 - C / 2), cz = z0 + vz * away * (D / 2 - C / 2);
    let ok = true;
    for(let a = -W / 2; a <= W / 2 + 1e-6 && ok; a += C / 2) for(let b = -D / 2; b <= D / 2 + 1e-6; b += C / 2)
      if(!free(cx + ux * a + vx * b, cz + uz * a + vz * b)){ ok = false; break; }
    if(!ok) continue;
    const poly = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [+(cx + ux * a * W / 2 + vx * b * D / 2).toFixed(2), +(cz + uz * a * W / 2 + vz * b * D / 2).toFixed(2)]);
    if(!obs.clear(flat(poly))) continue;
    const h = hash(i, j, 3), area = W * D;
    const levels = area > FILL.tallArea && h > 1 - FILL.tallShare ? FILL.tall[0] + Math.floor(hash(i, j, 4) * (FILL.tall[1] - FILL.tall[0] + 1))
      : FILL.levels[0] + Math.floor(h * (FILL.levels[1] - FILL.levels[0] + 1));
    const ccx = Math.floor(cx / 256), ccz = Math.floor(cz / 256);
    out.push({ id: id++, chunk: ccx + ',' + ccz, building: 'apartments', levels, polygon: poly });
    // take the footprint and a gap round it
    fillRings([flat(poly)], 1, FILL.between); obs.ring(flat(poly), FILL.exactGap);
    break;
  }
}
const area = out.reduce((s, b) => { const p = b.polygon; let a = 0; for(let k = 0; k < 4; k++){ const [x1, z1] = p[k], [x2, z2] = p[(k + 1) % 4]; a += x1 * z2 - x2 * z1; } return s + Math.abs(a) / 2; }, 0);
writeFileSync(join(CH, 'fill.json'), JSON.stringify({
  note: '遊戲補上的公寓樓（OSM 沒畫到的街區空地），不是 OSM 資料；tools/build-fill.mjs 產生。',
  generatedFrom: index.generatedAt, count: out.length, areaM2: Math.round(area), buildings: out }));
console.log('fill buildings', out.length, 'footprint m²', Math.round(area), 'osm buildings', buildings.length);
