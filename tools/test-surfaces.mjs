// Junction / paving test (npm run test-surfaces). Numbers only, no GPU.
//  - every surface polygon triangulates to its own area (no holes in asphalt)
//  - samples on every drivable road within 12 m of every junction lie on
//    the carriageway polygons of their chunk (no gaps at junctions/chunk seams)
//  - road markings (lane lines, zebra, stop lines) lie on the carriageway
//  - building footprint corners on the carriageway (reported, not failed)
import { readFileSync, readdirSync } from 'node:fs';
import * as THREE from 'three';
import { StreetNetwork, setNetwork, buildMarkings, polygonShapes } from '../src/streets.js';
import { decodeChunk } from '../src/chunkbin.js';
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) fail++; };
const D = new URL('../public/data/', import.meta.url);
const netRaw = JSON.parse(readFileSync(new URL('network.json', D)));
const surf = new Map();
for (const f of readdirSync(new URL('surfaces/', D))) { const d = JSON.parse(readFileSync(new URL('surfaces/' + f, D))); surf.set(d.cx + ',' + d.cz, d); }
const ck = (x, z) => Math.floor(x / 256) + ',' + Math.floor(z / 256);
const pip = (x, z, r) => { let c = false; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c; } return c; };
const inLayer = (x, z, layer) => { const d = surf.get(ck(x, z)); if (!d || !d[layer]) return false;
  return d[layer].some(p => pip(x, z, p[0]) && !p.slice(1).some(h => pip(x, z, h))); };
// 1. triangulation
{
  const ringA = r => { let A = 0; for (let i = 0; i < r.length; i += 2) { const j = (i + 2) % r.length; A += r[i] * r[j + 1] - r[j] * r[i + 1]; } return A / 2; };
  let polys = 0, bad = 0, missing = 0, total = 0;
  for (const d of surf.values()) for (const k of ['carriage', 'sidewalk', 'grass', 'campus', 'plaza', 'parking', 'paving']) for (const poly of d[k] || []) {
    polys++;
    const want = Math.abs(ringA(poly[0])) - poly.slice(1).reduce((a, h) => a + Math.abs(ringA(h)), 0);
    const sh = polygonShapes([poly]); if (!sh.length) continue;
    const g = new THREE.ShapeGeometry(sh, 1), p = g.attributes.position, ix = g.index; let A = 0;
    for (let t = 0; t < ix.count; t += 3) { const a = ix.getX(t), b = ix.getX(t + 1), c = ix.getX(t + 2);
      A += Math.abs((p.getX(b) - p.getX(a)) * (p.getY(c) - p.getY(a)) - (p.getX(c) - p.getX(a)) * (p.getY(b) - p.getY(a))) / 2; }
    total += want; if (want - A > 0.5 && (want - A) / want > 0.005) { bad++; missing += want - A; }
  }
  check('road / sidewalk / landuse polygons triangulate without holes', bad === 0, `${polys} polygons, ${bad} with missing area (${missing.toFixed(1)} of ${Math.round(total)} m2)`);
}
// 2. junction coverage
const net = new StreetNetwork(netRaw); setNetwork(net);
{
  let tested = 0, miss = 0;
  for (const n of netRaw.nodes) for (const [ri, vi] of n.a) {
    const r = net.roads[ri]; if (!r || r.bridge || !r.drivable) continue;
    for (const q of [r.pts[vi - 1], r.pts[vi + 1]]) { if (!q) continue;
      const dx = q[0] - n.x, dz = q[1] - n.z, L = Math.hypot(dx, dz); if (L < 0.5) continue;
      const ux = dx / L, uz = dz / L;
      for (let s = 0; s <= Math.min(12, L); s += 1.5) for (const o of [-0.4, 0, 0.4]) {
        const x = n.x + ux * s - uz * o * r.w, z = n.z + uz * s + ux * o * r.w;
        if (!surf.has(ck(x, z))) continue; tested++; if (!inLayer(x, z, 'carriage')) miss++;
      } }
  }
  check('junction areas covered by carriageway (incl. chunk seams)', miss === 0, `${tested} samples within 12 m of ${netRaw.nodes.length} junctions, ${miss} on no asphalt`);
}
// 3. markings
{
  let quads = 0, off = 0, walk = 0;
  for (const k of surf.keys()) { const [cx, cz] = k.split(',').map(Number);
    const { pos } = buildMarkings(net, { minX: cx * 256, maxX: cx * 256 + 256, minZ: cz * 256, maxZ: cz * 256 + 256 });
    for (let i = 0; i < pos.length; i += 18) { const x = (pos[i] + pos[i + 6] + pos[i + 12] + pos[i + 15]) / 4, z = (pos[i + 2] + pos[i + 8] + pos[i + 14] + pos[i + 17]) / 4;
      if (!surf.has(ck(x, z))) continue; quads++; if (!inLayer(x, z, 'carriage')) { off++; if (inLayer(x, z, 'sidewalk')) walk++; } } }
  check('road markings on the carriageway (< 0.2% off)', off / quads < 0.002, `${quads} quads, ${off} off asphalt, ${walk} under a raised sidewalk`);
}
// 4. buildings on the road (info)
{
  const idx = JSON.parse(readFileSync(new URL('chunks/index.json', D))); const seen = new Set(), hit = new Set(); let n = 0;
  for (const c of idx.chunks) { const buf = readFileSync(new URL('chunks/' + c.file, D)); const d = decodeChunk(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    for (const b of d.buildings) { if (seen.has(b.id) || !b.polygon || b.building === 'roof') continue; seen.add(b.id); n++;
      let cx = 0, cz = 0; for (const p of b.polygon) { cx += p[0]; cz += p[1]; } cx /= b.polygon.length; cz /= b.polygon.length;
      for (const p of b.polygon) if (inLayer(p[0] + (cx - p[0]) * 0.15, p[1] + (cz - p[1]) * 0.15, 'carriage')) { hit.add(b.id); break; } } }
  console.log(`INFO  ${hit.size} of ${n} buildings have a corner on the estimated carriageway (OSM road width is estimated from lanes / road class)`);
}
console.log(fail ? `\n${fail} FAIL` : '\nall PASS');
process.exit(fail ? 1 : 0);
