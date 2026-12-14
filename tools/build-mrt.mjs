// Builds public/data/mrt.json: the MRT and light rail lines listed in
// src/config/mrt.js, from the OSM route relations, with viaduct and tunnel
// heights by the same rule as the island tiles (tools/build-island.mjs), so the
// trains run on the viaducts the island draws.
//   node tools/build-mrt.mjs <taiwan.osm.pbf>
// Needs public/data/island/ (built first) for the ground heights.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { readPbf } from './osm-pbf.mjs';
import { MRT_LINES, MRT } from '../src/config/mrt.js';
import { IslandData } from '../src/islandData.js';

const PBF = process.argv[2];
if (!PBF) { console.error('usage: node tools/build-mrt.mjs <taiwan.osm.pbf>'); process.exit(1); }
const LON0 = 121.53535, LAT0 = 25.04216, KX = 100857, KZ = 110574;   // projection of the game (do not change)
const P = (lon, lat) => [(lon - LON0) * KX, -(lat - LAT0) * KZ];
const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', ...a);

// ---- relations, ways, nodes
const want = new Map(MRT_LINES.map(l => [l.rel, l])), rels = new Map(), wayIds = new Set(), nodeIds = new Set();
readPbf(PBF, { relation(id, tags, members){ if (!want.has(id)) return; rels.set(id, { tags, members }); for (const m of members) { if (m.type === 'way') wayIds.add(m.ref); if (m.type === 'node') nodeIds.add(m.ref); } } });
log('relations', rels.size, 'ways', wayIds.size);
const ways = new Map();
readPbf(PBF, { way(id, tags, refs){ if (!wayIds.has(id)) return; ways.set(id, { tags: tags || {}, refs }); for (const r of refs) nodeIds.add(r); } });
log('ways', ways.size);
const nodes = new Map();
readPbf(PBF, { node(id, lat, lon, tags){ if (nodeIds.has(id)) nodes.set(id, { p: P(lon, lat), tags }); } });
log('nodes', nodes.size);

// ---- ground heights from the island tiles (as the tiles store them)
const D = new IslandData('public/data/island/');
await D.load(async u => { const b = readFileSync(u); const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
  return { ok: true, json: async () => JSON.parse(b.toString()), arrayBuffer: async () => (b[0] === 0x1f && b[1] === 0x8b ? (() => { const g = gunzipSync(b); return g.buffer.slice(g.byteOffset, g.byteOffset + g.length); })() : ab) }; });
async function hAt(x, z){ const T = 1024, tx = Math.floor(x / T), tz = Math.floor(z / T); if (D.has(tx, tz)) await D.loadTile(tx, tz); return D.heightAt(x, z); }

const isBridge = t => t.bridge && t.bridge !== 'no';
const isTunnel = t => (t.tunnel && t.tunnel !== 'no') || (t.layer && +t.layer < 0 && !isBridge(t));
const out = [];
for (const L of MRT_LINES) {
  const r = rels.get(L.rel); if (!r) { console.warn('missing relation', L.rel, L.name); continue; }
  // stitch the ways in member order into one polyline
  const segs = [];
  for (const m of r.members) { if (m.type !== 'way' || (m.role && m.role !== '' && m.role !== 'forward' && m.role !== 'backward')) continue; const w = ways.get(m.ref); if (w && w.refs.length > 1) segs.push(w); }
  const line = []; let lastEnd = null;
  for (let i = 0; i < segs.length; i++) {
    let refs = segs[i].refs.slice();
    const a = refs[0], b = refs[refs.length - 1];
    if (lastEnd == null) {
      // orient the first way towards the second
      const n = segs[i + 1]; if (n && (a === n.refs[0] || a === n.refs[n.refs.length - 1])) refs.reverse();
    } else if (b === lastEnd) refs.reverse();
    else if (a !== lastEnd) {
      // not joined: take the nearer end
      const e = nodes.get(lastEnd).p, pa = nodes.get(a).p, pb = nodes.get(b).p;
      if (Math.hypot(pb[0] - e[0], pb[1] - e[1]) < Math.hypot(pa[0] - e[0], pa[1] - e[1])) refs.reverse();
    }
    const tags = segs[i].tags, kind = isBridge(tags) ? 1 : isTunnel(tags) ? -1 : 0, layer = Math.max(1, +(tags.layer || 1));
    for (let k = 0; k < refs.length; k++) { if (line.length && k === 0 && refs[0] === lastEnd) continue; const n = nodes.get(refs[k]); if (n) line.push({ x: n.p[0], z: n.p[1], kind, layer, seg: i }); }
    lastEnd = refs[refs.length - 1];
  }
  if (line.length < 2) { console.warn('empty', L.name); continue; }
  // distance along
  let s = 0; line[0].s = 0;
  for (let i = 1; i < line.length; i++) { s += Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z); line[i].s = s; }
  // heights per stitched way (bridge ramps where it meets a non-bridge way)
  for (const p of line) p.g = await hAt(p.x, p.z);
  let i = 0;
  while (i < line.length) {
    let j = i; while (j + 1 < line.length && line[j + 1].seg === line[i].seg) j++;
    const k = line[i].kind;
    if (k !== 0) {
      const prev = line[i - 1], next = line[j + 1];
      const S0 = line[i].s, S1 = line[j].s, Lw = (S1 - S0) || 1;
      // tunnels: depth under the game's own ground, ramping from the portals
      // (the game's Taipei basin is flat at 0 m, the DEM is not), stored as -1000 - depth
      if (k < 0) { const prevT = !prev || prev.kind === -1, nextT = !next || next.kind === -1;
        for (let q = i; q <= j; q++) { const da = prevT ? 1e9 : line[q].s - S0, db = nextT ? 1e9 : S1 - line[q].s, m = Math.min(1, Math.min(da, db) / MRT.tunnel.ramp);
          line[q].y = -1000 - (1 + (MRT.tunnel.depth - 1) * m * m * (3 - 2 * m)); } }
      else {
        const clr = MRT.deck.clear * line[i].layer;
        const joinA = !!prev && prev.kind === 1, joinB = !!next && next.kind === 1;
        const ea = line[i].g + (joinA ? clr : 0), eb = line[j].g + (joinB ? clr : 0);
        for (let q = i; q <= j; q++) { const lin = ea + (eb - ea) * (line[q].s - S0) / Lw;
          const ra = joinA ? 1 : Math.min(1, (line[q].s - S0) / MRT.deck.ramp), rb = joinB ? 1 : Math.min(1, (S1 - line[q].s) / MRT.deck.ramp), m = Math.min(ra, rb), sm = m * m * (3 - 2 * m);
          line[q].y = Math.max(lin, line[q].g + clr * sm, line[q].g + 0.3); }
      }
    }
    i = j + 1;
  }
  // resample every MRT.step m: x, z, y (NaN on the ground: the game's own ground height there)
  const pts = []; const total = line[line.length - 1].s; let q = 0;
  for (let d = 0; d <= total + 1e-6; d += Math.min(MRT.step, Math.max(1e-3, total - d) || MRT.step)) {
    while (q + 1 < line.length - 1 && line[q + 1].s < d) q++;
    const a = line[q], b = line[q + 1], t = Math.min(1, Math.max(0, (d - a.s) / ((b.s - a.s) || 1)));
    const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
    let y = null;
    if (a.kind === -1 && b.kind === -1) y = a.y + (b.y - a.y) * t;
    else if (a.kind === -1 || b.kind === -1) y = a.kind === -1 ? (t < 0.5 ? a.y : -1001) : (t < 0.5 ? -1001 : b.y);
    else if (a.kind === 1 || b.kind === 1) { const ya = a.y ?? a.g, yb = b.y ?? b.g; y = ya + (yb - ya) * t; }
    pts.push(Math.round(x * 10) / 10, Math.round(z * 10) / 10, y == null ? null : Math.round(y * 10) / 10);
    if (d >= total) break;
  }
  // stations: the stop positions of the relation, by distance along the line
  const near = (x, z) => { let best = 1e18, bs = 0; for (let k = 0; k + 1 < line.length; k++) { const a = line[k], b = line[k + 1], dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1;
    const u = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2)), d2 = (a.x + dx * u - x) ** 2 + (a.z + dz * u - z) ** 2; if (d2 < best) { best = d2; bs = a.s + Math.sqrt(L2) * u; } } return [bs, Math.sqrt(best)]; };
  const stations = [];
  for (const m of r.members) {
    if (m.type !== 'node' || !/^stop/.test(m.role || '')) continue;
    const n = nodes.get(m.ref); if (!n) continue;
    const name = (n.tags && (n.tags['name:zh'] || n.tags.name) || '').replace(/^(臺北捷運|台北捷運|捷運)/, '').replace(/捷運站$/, '').trim();
    const nm = /車站$/.test(name) ? name : name.replace(/站$/, '');
    const [sAlong, off] = near(n.p[0], n.p[1]); if (off > 60) continue;
    if (!nm || stations.some(o => Math.abs(o.s - sAlong) < 60)) continue;
    stations.push({ name: nm, s: Math.round(sAlong) });
  }
  stations.sort((a, b) => a.s - b.s);
  out.push({ id: L.id, name: L.name, sys: L.sys, color: L.color, cars: L.cars, carLen: L.carLen, light: !!L.light, length: Math.round(total), pts, stations });
  log(L.id, L.name, 'length', Math.round(total), 'm, stations', stations.length, stations.map(s => s.name).join(' '));
}
writeFileSync('public/data/mrt.json', JSON.stringify({ attribution: '© OpenStreetMap contributors (ODbL 1.0)', lines: out }));
log('wrote public/data/mrt.json', (readFileSync('public/data/mrt.json').length / 1024).toFixed(0), 'KB');
