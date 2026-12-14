// Whole-island data: 1024 m tiles of streets, buildings, rail, airports,
// land cover and terrain heights, written to public/data/island/.
//
//   node tools/build-island.mjs <taiwan.osm.pbf> <folder with Copernicus GLO-30 tiles>
//
// Sources (attribution in CREDITS.md):
//   OpenStreetMap extract of Taiwan (ODbL 1.0, (c) OpenStreetMap contributors)
//   Copernicus DEM GLO-30 (free licence, (c) DLR e.V. 2010-2014 and (c) Airbus
//   Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European
//   Union and ESA)
//
// The PBF is read with tools/osm-pbf.mjs (no packages). The DEM is a surface
// model (tree tops and roofs), so it gets a small morphological opening
// everywhere and a wider one where OSM has buildings, like tools/fetch-dem.mjs
// does for the Taipei hills.
//
// Tile file (gzip of the bytes below, little-endian), coordinates are int16
// decimetres relative to the tile centre:
//   'TGI1', i32 tx, i32 tz
//   u16 nStrings, then per string u16 byteLength + UTF-8
//   i16 heights[33*33] (metres * 4, row along x, rows along z; sea < 0)
//   u8  landcover[64*64]
//   u32 nBuildings, nRoads, nRails, nAero, nLabels
//   building: u8 type, u8 levels, u16 height dm, u16 nPts, pts
//   road:     u8 highway, u8 flags (1 bridge 2 tunnel 4 oneway 8 link), i8 layer,
//             u8 lanes, u16 name (0xffff none), u16 nPts, pts,
//             i16 deck[nPts] (metres * 4) when bridge or tunnel
//   rail:     u8 kind, u8 flags, u16 name, u16 nPts, pts, deck as roads
//   aero:     u8 kind, u16 width dm, u16 name, u16 nPts, pts
//   label:    u8 kind, u16 name, i16 x, i16 z
import { readPbf } from './osm-pbf.mjs';
import { fromFile } from 'geotiff';
import { gzipSync } from 'node:zlib';
import { mkdirSync, writeFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ISLAND, LANDCOVER, RAIL_KINDS, AERO_KINDS, LABEL_KINDS } from '../src/config/island.js';
import { BUILDING_TYPES, HIGHWAY_TYPES } from '../src/chunkbin.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PBF = process.argv[2], DEMDIR = process.argv[3];
if (!PBF || !DEMDIR) { console.error('usage: node tools/build-island.mjs <taiwan.osm.pbf> <dem folder>'); process.exit(1); }
const OUT = join(root, 'public', 'data', 'island');
const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', ...a);

const LON0 = 121.53535, LAT0 = 25.04216, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KZ = 110574;
const X = lon => (lon - LON0) * KX, Z = lat => -(lat - LAT0) * KZ;
const LON = x => LON0 + x / KX, LAT = z => LAT0 - z / KZ;
const T = ISLAND.tile, C = ISLAND.demCell, LCC = ISLAND.lcCell;
const minX = Math.floor(X(ISLAND.lon[0]) / T) * T, maxX = Math.ceil(X(ISLAND.lon[1]) / T) * T;
const minZ = Math.floor(Z(ISLAND.lat[1]) / T) * T, maxZ = Math.ceil(Z(ISLAND.lat[0]) / T) * T;
const NTX = (maxX - minX) / T, NTZ = (maxZ - minZ) / T, TX0 = minX / T, TZ0 = minZ / T;
const kept = (lon, lat) => ISLAND.keep.some(k => lon >= k.lon[0] && lon <= k.lon[1] && lat >= k.lat[0] && lat <= k.lat[1]);
const keptXZ = (x, z) => kept(LON(x), LAT(z));
log('tiles', NTX, 'x', NTZ, 'from', TX0, TZ0);

// ------------------------------------------------------------ OSM: classify
const HW_SKIP = new Set(['proposed', 'construction', 'abandoned', 'platform', 'bus_stop', 'elevator', 'corridor', 'raceway',
  'footway', 'path', 'steps', 'cycleway', 'bridleway', 'via_ferrata', 'escape', 'emergency_bay', 'rest_area', 'services', 'disused', 'razed']);
const hwCode = t => { let i = HIGHWAY_TYPES.indexOf(t); if (i >= 0) return i;
  if (t.endsWith('_link')) { i = HIGHWAY_TYPES.indexOf(t.slice(0, -5)); if (i >= 0) return i; }
  if (t === 'track' || t === 'road') return HIGHWAY_TYPES.indexOf('unclassified');
  if (t === 'busway') return HIGHWAY_TYPES.indexOf('service');
  return -1; };
function railKind(t){
  if (!t.railway) return -1;
  const r = t.railway;
  if (r === 'rail') return t.highspeed === 'yes' ? 1 : (t.usage === 'industrial' || t.service === 'yard' || t.service === 'siding' || t.service === 'spur') ? -1 : 0;
  if (r === 'subway') return 2;
  if (r === 'light_rail' || r === 'monorail' || r === 'tram') return 3;
  if (r === 'narrow_gauge') return 4;
  return -1;
}
const LC = Object.fromEntries(LANDCOVER.map((n, i) => [n, i]));
function landcoverOf(t){
  const lu = t.landuse, n = t.natural, le = t.leisure;
  if (n === 'water' || t.waterway === 'riverbank' || lu === 'reservoir' || lu === 'basin' || t.water) return LC.water;
  if (t.aeroway === 'aerodrome' && t.military !== 'yes') return LC.airport;
  if (t.aeroway === 'aerodrome') return LC.airport;
  if (lu === 'forest' || n === 'wood') return LC.forest;
  if (n === 'scrub' || n === 'heath' || n === 'shrubbery') return LC.scrub;
  if (lu === 'farmland' || lu === 'orchard' || lu === 'farmyard' || lu === 'vineyard' || lu === 'plant_nursery' || lu === 'paddy' || lu === 'aquaculture') return LC.farm;
  if (lu === 'meadow' || lu === 'grass' || n === 'grassland' || lu === 'village_green' || lu === 'recreation_ground') return LC.grass;
  if (le === 'park' || le === 'garden' || le === 'golf_course' || lu === 'cemetery' || le === 'nature_reserve' && false) return LC.park;
  if (lu === 'residential' || lu === 'commercial' || lu === 'retail' || lu === 'education' || lu === 'institutional' || lu === 'religious') return LC.town;
  if (lu === 'industrial' || lu === 'railway' || lu === 'port' || lu === 'military' || lu === 'construction' || lu === 'landfill' || lu === 'quarry' || lu === 'brownfield') return LC.industrial;
  if (n === 'beach' || n === 'sand' || n === 'shingle') return LC.sand;
  if (n === 'bare_rock' || n === 'scree' || n === 'cliff' && false) return LC.rock;
  if (n === 'wetland' || n === 'mud') return LC.grass;
  return 0;
}
// paint order: later wins
const LC_PRIO = [0, 9, 10, 2, 1, 4, 3, 5, 6, 7, 6, 6, 8];  // by class index
const AERO = Object.fromEntries(AERO_KINDS.map((n, i) => [n, i]));

// ------------------------------------------------------------ pass 1: relations
const need = new Set(); const rels = [];
log('pass 1: relations');
readPbf(PBF, { relation(id, tags, members){
  if (!tags || tags.type !== 'multipolygon') return;
  const lc = landcoverOf(tags), bld = tags.building && tags.building !== 'no';
  const aero = tags.aeroway === 'apron' ? AERO.apron : -1;
  if (!lc && !bld && aero < 0) return;
  const outer = [], inner = [];
  for (const m of members) if (m.type === 'way') { (m.role === 'inner' ? inner : outer).push(m.ref); need.add(m.ref); }
  rels.push({ id, lc, bld, aero, tags, outer, inner });
} });
log('relations kept', rels.length, 'member ways', need.size);

// ------------------------------------------------------------ pass 2: nodes + ways
let cap = 1 << 25, nN = 0;
let nId = new Float64Array(cap), nX = new Float32Array(cap), nZ = new Float32Array(cap);
const labels = []; const ways = []; const relWayRefs = new Map();
const LABEL = Object.fromEntries(LABEL_KINDS.map((n, i) => [n, i]));
const nameOf = t => t && (t['name:zh-Hant'] || t['name:zh'] || t.name || t.ref) || '';
log('pass 2: nodes and ways');
readPbf(PBF, {
  node(id, lat, lon, tags){
    if (nN === cap) { cap *= 2; const a = new Float64Array(cap); a.set(nId); nId = a; const b = new Float32Array(cap); b.set(nX); nX = b; const c = new Float32Array(cap); c.set(nZ); nZ = c; }
    const x = X(lon), z = Z(lat);
    nId[nN] = id; nX[nN] = x; nZ[nN] = z; nN++;
    if (!tags || !tags.name || !kept(lon, lat)) return;
    let k = -1;
    if (tags.place && LABEL[tags.place] !== undefined) k = LABEL[tags.place];
    else if (tags.place === 'hamlet' || tags.place === 'locality') k = LABEL.neighbourhood;
    else if ((tags.railway === 'station' || tags.railway === 'halt') && tags.station !== 'subway' && tags.subway !== 'yes') k = LABEL.station;
    else if (tags.aeroway === 'aerodrome') k = LABEL.airport;
    else if (tags.natural === 'peak' && tags.ele && +tags.ele > 800) k = LABEL.peak;
    if (k >= 0) labels.push({ k, name: nameOf(tags), x, z });
  },
  way(id, tags, refs){
    if (need.has(id)) relWayRefs.set(id, Float64Array.from(refs));
    if (!tags) return;
    const r = Float64Array.from(refs);
    if (tags.building && tags.building !== 'no' && refs.length >= 4) {
      const lv = +tags['building:levels'], h = parseFloat(tags.height);
      ways.push({ t: 'b', refs: r, type: BUILDING_TYPES.indexOf(tags.building) >= 0 ? BUILDING_TYPES.indexOf(tags.building) : BUILDING_TYPES.length - 1,
        levels: lv > 0 ? Math.min(250, Math.round(lv)) : 0, height: h > 0 ? Math.min(6000, Math.round(h * 10)) : 0 });
      return;
    }
    if (tags.highway && !HW_SKIP.has(tags.highway) && tags.area !== 'yes') {
      const c = hwCode(tags.highway);
      if (c >= 0 && !(tags.highway === 'service' && (tags.service === 'parking_aisle' || tags.service === 'drive-through'))) {
        const bridge = !!tags.bridge && tags.bridge !== 'no', tunnel = !!tags.tunnel && tags.tunnel !== 'no' && tags.tunnel !== 'building_passage';
        ways.push({ t: 'r', refs: r, hw: c, link: tags.highway.endsWith('_link'), bridge, tunnel,
          oneway: tags.oneway === 'yes' || tags.oneway === '1' || tags.junction === 'roundabout' || tags.highway === 'motorway',
          layer: Math.max(-5, Math.min(5, parseInt(tags.layer) || (bridge ? 1 : tunnel ? -1 : 0))), lanes: Math.min(12, parseInt(tags.lanes) || 0), name: nameOf(tags) });
      }
      return;
    }
    const rk = railKind(tags);
    if (rk >= 0) {
      const bridge = !!tags.bridge && tags.bridge !== 'no', tunnel = !!tags.tunnel && tags.tunnel !== 'no';
      ways.push({ t: 'l', refs: r, kind: rk, bridge, tunnel, layer: Math.max(-5, Math.min(5, parseInt(tags.layer) || (bridge ? 1 : tunnel ? -1 : 0))), name: nameOf(tags) });
      return;
    }
    if (tags.aeroway && AERO[tags.aeroway] !== undefined) {
      const w = parseFloat(tags.width);
      ways.push({ t: 'a', refs: r, kind: AERO[tags.aeroway], width: w > 0 ? Math.round(w * 10) : (tags.aeroway === 'runway' ? 450 : tags.aeroway === 'taxiway' ? 230 : 0), name: nameOf(tags) });
      if (tags.aeroway !== 'aerodrome') return;
    }
    const lc = landcoverOf(tags);
    if (lc && refs.length >= 4 && refs[0] === refs[refs.length - 1]) { ways.push({ t: 'p', refs: r, lc }); return; }
    if (tags.waterway === 'river' || tags.waterway === 'canal') {
      const w = parseFloat(tags.width);
      ways.push({ t: 'w', refs: r, width: w > 0 ? Math.min(400, w) : (tags.waterway === 'river' ? 22 : 8) });
    }
  },
});
log('nodes', nN, 'ways kept', ways.length, 'labels', labels.length);
// node lookup (ids come sorted)
let sorted = true; for (let i = 1; i < nN; i++) if (nId[i] < nId[i - 1]) { sorted = false; break; }
if (!sorted) throw new Error('nodes are not sorted by id');
function nodeIndex(id){ let lo = 0, hi = nN - 1; while (lo <= hi) { const m = (lo + hi) >> 1, v = nId[m]; if (v === id) return m; if (v < id) lo = m + 1; else hi = m - 1; } return -1; }
function coords(refs){ const out = []; for (const id of refs) { const i = nodeIndex(id); if (i >= 0) out.push([nX[i], nZ[i]]); } return out; }

// assemble multipolygon rings from member ways
function rings(ids){
  const segs = []; for (const id of ids) { const r = relWayRefs.get(id); if (r && r.length > 1) segs.push(Array.from(r)); }
  const out = [];
  while (segs.length) {
    let ring = segs.pop();
    let guard = 0;
    while (ring[0] !== ring[ring.length - 1] && guard++ < 10000) {
      const end = ring[ring.length - 1]; let found = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (s[0] === end) { ring = ring.concat(s.slice(1)); segs.splice(i, 1); found = true; break; }
        if (s[s.length - 1] === end) { ring = ring.concat(s.slice(0, -1).reverse()); segs.splice(i, 1); found = true; break; }
      }
      if (!found) break;
    }
    if (ring.length >= 4 && ring[0] === ring[ring.length - 1]) out.push(ring);
  }
  return out;
}

// ------------------------------------------------------------ DEM
const W = (maxX - minX) / C + 1, H = (maxZ - minZ) / C + 1;
log('dem grid', W, 'x', H);
const dsm = new Float32Array(W * H).fill(NaN);
for (const f of readdirSync(DEMDIR).filter(f => f.endsWith('.tif')).sort()) {
  const img = await (await fromFile(join(DEMDIR, f))).getImage();
  const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution(), iw = img.getWidth(), ih = img.getHeight();
  const lon0 = ox, lon1 = ox + iw * rx, lat1 = oy, lat0 = oy + ih * ry;
  const c0 = Math.max(0, Math.ceil((X(lon0) - minX) / C)), c1 = Math.min(W - 1, Math.floor((X(lon1) - minX) / C));
  const r0 = Math.max(0, Math.ceil((Z(lat1) - minZ) / C)), r1 = Math.min(H - 1, Math.floor((Z(lat0) - minZ) / C));
  if (c1 < c0 || r1 < r0) continue;
  const [data] = await img.readRasters();
  let land = 0;
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    const x = minX + c * C, z = minZ + r * C, lon = LON(x), lat = LAT(z);
    if (!kept(lon, lat)) continue;
    const fx = (lon - ox) / rx - 0.5, fy = (lat - oy) / ry - 0.5;
    const i = Math.max(0, Math.min(iw - 2, Math.floor(fx))), j = Math.max(0, Math.min(ih - 2, Math.floor(fy)));
    const tx = Math.min(1, Math.max(0, fx - i)), ty = Math.min(1, Math.max(0, fy - j));
    const a = data[j * iw + i], b = data[j * iw + i + 1], c2 = data[(j + 1) * iw + i], d = data[(j + 1) * iw + i + 1];
    if (a === 0 && b === 0 && c2 === 0 && d === 0) continue;   // sea
    dsm[r * W + c] = (a * (1 - tx) + b * tx) * (1 - ty) + (c2 * (1 - tx) + d * tx) * ty; land++;
  }
  log('dem', f, iw + 'x' + ih, 'land cells', land);
}
const sea = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) if (!(dsm[i] > -500)) { sea[i] = 1; dsm[i] = 0; } else if (dsm[i] < 0) dsm[i] = 0;

// town mask from building centroids
const bcount = new Uint16Array(W * H);
for (const w of ways) if (w.t === 'b') {
  const i = nodeIndex(w.refs[0]); if (i < 0) continue;
  const c = Math.round((nX[i] - minX) / C), r = Math.round((nZ[i] - minZ) / C);
  if (c >= 0 && r >= 0 && c < W && r < H && bcount[r * W + c] < 65000) bcount[r * W + c]++;
}
for (const rl of rels) if (rl.bld) for (const id of rl.outer) { const ref = relWayRefs.get(id); if (!ref) continue; const i = nodeIndex(ref[0]); if (i < 0) continue;
  const c = Math.round((nX[i] - minX) / C), r = Math.round((nZ[i] - minZ) / C); if (c >= 0 && r >= 0 && c < W && r < H) bcount[r * W + c]++; }
// separable running min / max with the van Herk / Gil-Werman trick (O(1) per cell)
function runFilter(src, R, isMin, dst){
  const out = dst || new Float32Array(src.length), K = 2 * R + 1, tmp = new Float32Array(src.length);
  const op = isMin ? Math.min : Math.max, ID = isMin ? Infinity : -Infinity;
  const line = (get, set, n) => {
    const g = new Float32Array(n + 2 * R), h = new Float32Array(n + 2 * R), a = new Float32Array(n + 2 * R);
    for (let i = 0; i < n + 2 * R; i++) { const k = i - R; a[i] = k < 0 || k >= n ? ID : get(k); }
    const L = n + 2 * R;
    for (let i = 0; i < L; i++) g[i] = i % K === 0 ? a[i] : op(g[i - 1], a[i]);
    for (let i = L - 1; i >= 0; i--) h[i] = (i % K === K - 1 || i === L - 1) ? a[i] : op(h[i + 1], a[i]);
    for (let k = 0; k < n; k++) { const i0 = k, i1 = k + 2 * R; set(k, op(h[i0], g[i1])); }
  };
  for (let r = 0; r < H; r++) { const o = r * W; line(k => src[o + k], (k, v) => { tmp[o + k] = v; }, W); }
  for (let c = 0; c < W; c++) line(k => tmp[k * W + c], (k, v) => { out[k * W + c] = v; }, H);
  return out;
}
const opening = (src, R) => runFilter(runFilter(src, R, true), R, false);
const small = opening(dsm, ISLAND.openSmall); log('opening small');
const town = opening(dsm, ISLAND.openTown); log('opening town');
// town weight: buildings in a 5x5 window, widened and smoothed
const boxSum = (src, R) => { const tmp = new Float32Array(W * H), out = new Float32Array(W * H);
  for (let r = 0; r < H; r++) { let s = 0; const o = r * W; for (let c = -R; c < W; c++) { if (c + R < W) s += src[o + c + R]; if (c - R - 1 >= 0) s -= src[o + c - R - 1]; if (c >= 0) tmp[o + c] = s; } }
  for (let c = 0; c < W; c++) { let s = 0; for (let r = -R; r < H; r++) { if (r + R < H) s += tmp[(r + R) * W + c]; if (r - R - 1 >= 0) s -= tmp[(r - R - 1) * W + c]; if (r >= 0) out[r * W + c] = s; } }
  return out; };
let tw = boxSum(Float32Array.from(bcount), 2);
for (let i = 0; i < W * H; i++) tw[i] = tw[i] >= ISLAND.townCount ? 1 : 0;
tw = runFilter(tw, 4, false); tw = boxSum(tw, 3); for (let i = 0; i < W * H; i++) tw[i] /= 49;
const hgt = new Float32Array(W * H);
for (let i = 0; i < W * H; i++) hgt[i] = small[i] + (town[i] - small[i]) * tw[i];
// light 3x3 smoothing on land
{ const s = boxSum(hgt, 1); for (let i = 0; i < W * H; i++) if (!sea[i]) hgt[i] = s[i] / 9; }
for (let i = 0; i < W * H; i++) if (sea[i]) hgt[i] = ISLAND.seaDepth; else if (hgt[i] < 0.5) hgt[i] = 0.5;
log('dem done');
const hAt = (x, z) => {
  const fx = (x - minX) / C, fz = (z - minZ) / C;
  const i = Math.max(0, Math.min(W - 2, Math.floor(fx))), j = Math.max(0, Math.min(H - 2, Math.floor(fz)));
  const tx = Math.min(1, Math.max(0, fx - i)), tz = Math.min(1, Math.max(0, fz - j));
  const a = hgt[j * W + i], b = hgt[j * W + i + 1], c = hgt[(j + 1) * W + i], d = hgt[(j + 1) * W + i + 1];
  return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
};

// ------------------------------------------------------------ land cover raster (16 m)
const LW = (maxX - minX) / LCC, LH = (maxZ - minZ) / LCC;
const lc = new Uint8Array(LW * LH); const lcP = new Uint8Array(LW * LH);
log('landcover grid', LW, 'x', LH);
// even-odd scanline fill of a set of rings, at cell centres
function fillRings(rs, cls){
  const pr = LC_PRIO[cls];
  let zmin = Infinity, zmax = -Infinity; const edges = [];
  for (const r of rs) for (let i = 0; i + 1 < r.length; i++) {
    const [x0, z0] = r[i], [x1, z1] = r[i + 1]; if (z0 === z1) continue;
    edges.push(z0 < z1 ? [z0, z1, x0, (x1 - x0) / (z1 - z0)] : [z1, z0, x1, (x0 - x1) / (z0 - z1)]);
    zmin = Math.min(zmin, z0, z1); zmax = Math.max(zmax, z0, z1);
  }
  if (!edges.length) return;
  edges.sort((a, b) => a[0] - b[0]);
  const r0 = Math.max(0, Math.ceil((zmin - minZ) / LCC - 0.5)), r1 = Math.min(LH - 1, Math.floor((zmax - minZ) / LCC - 0.5));
  let next = 0; let active = [];
  const xs = [];
  for (let r = r0; r <= r1; r++) {
    const zc = minZ + (r + 0.5) * LCC;
    while (next < edges.length && edges[next][0] <= zc) active.push(edges[next++]);
    active = active.filter(e => e[1] > zc);
    xs.length = 0; for (const e of active) if (e[0] <= zc) xs.push(e[2] + (zc - e[0]) * e[3]);
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil((xs[k] - minX) / LCC - 0.5)), c1 = Math.min(LW - 1, Math.floor((xs[k + 1] - minX) / LCC - 0.5));
      const o = r * LW;
      for (let c = c0; c <= c1; c++) if (pr >= lcP[o + c]) { lc[o + c] = cls; lcP[o + c] = pr; }
    }
  }
}
function fillLine(pts, width, cls){
  const pr = LC_PRIO[cls], R = width / 2;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
    const c0 = Math.max(0, Math.floor((Math.min(x0, x1) - R - minX) / LCC)), c1 = Math.min(LW - 1, Math.ceil((Math.max(x0, x1) + R - minX) / LCC));
    const r0 = Math.max(0, Math.floor((Math.min(z0, z1) - R - minZ) / LCC)), r1 = Math.min(LH - 1, Math.ceil((Math.max(z0, z1) + R - minZ) / LCC));
    const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz || 1;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const px = minX + (c + 0.5) * LCC, pz = minZ + (r + 0.5) * LCC;
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (pz - z0) * dz) / L2));
      const ex = x0 + t * dx - px, ez = z0 + t * dz - pz;
      if (ex * ex + ez * ez <= Math.max(R * R, 64)) { const o = r * LW + c; if (pr >= lcP[o]) { lc[o] = cls; lcP[o] = pr; } }
    }
  }
}
const polys = [];
for (const w of ways) if (w.t === 'p') polys.push({ cls: w.lc, rings: [coords(w.refs)] });
for (const rl of rels) if (rl.lc) {
  const outer = rings(rl.outer).map(r => coords(r)), inner = rings(rl.inner).map(r => coords(r));
  if (outer.length) polys.push({ cls: rl.lc, rings: outer.concat(inner) });
}
polys.sort((a, b) => LC_PRIO[a.cls] - LC_PRIO[b.cls]);
for (const p of polys) fillRings(p.rings, p.cls);
for (const w of ways) if (w.t === 'w') fillLine(coords(w.refs), w.width, LC.water);
log('landcover painted', polys.length, 'areas');

// ------------------------------------------------------------ bridges and tunnels: deck heights
// A bridge end that meets another bridge of the same layer carries the full
// clearance (viaducts split into many ways stay level); a free end ramps down.
const endCount = new Map();
for (const w of ways) if ((w.t === 'r' || w.t === 'l') && w.bridge) for (const id of [w.refs[0], w.refs[w.refs.length - 1]]) {
  const k = id + ':' + w.layer; endCount.set(k, (endCount.get(k) || 0) + 1); }
const CLEAR = 6, RAMP = 90;
function deckHeights(w, pts){
  const n = pts.length, s = [0];
  for (let i = 1; i < n; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = s[n - 1] || 1, out = new Array(n);
  if (w.tunnel) { const a = hAt(...pts[0]), b = hAt(...pts[n - 1]); for (let i = 0; i < n; i++) out[i] = Math.min(hAt(...pts[i]) - 1, a + (b - a) * s[i] / L); return out; }
  const clr = CLEAR * Math.max(1, w.layer);
  const joinA = (endCount.get(w.refs[0] + ':' + w.layer) || 0) > 1, joinB = (endCount.get(w.refs[w.refs.length - 1] + ':' + w.layer) || 0) > 1;
  const ga = hAt(...pts[0]), gb = hAt(...pts[n - 1]);
  const ea = ga + (joinA ? clr : 0), eb = gb + (joinB ? clr : 0);
  for (let i = 0; i < n; i++) {
    const lin = ea + (eb - ea) * s[i] / L;
    const ra = joinA ? 1 : Math.min(1, s[i] / RAMP), rb = joinB ? 1 : Math.min(1, (L - s[i]) / RAMP);
    const k = Math.min(ra, rb), sm = k * k * (3 - 2 * k);
    out[i] = Math.max(lin, hAt(...pts[i]) + clr * sm, hAt(...pts[i]) + 0.3);
  }
  return out;
}

// ------------------------------------------------------------ tiles
const tiles = new Map();
const tileOf = (x, z) => { const tx = Math.floor(x / T), tz = Math.floor(z / T); return tx >= TX0 && tz >= TZ0 && tx < TX0 + NTX && tz < TZ0 + NTZ ? tx + ',' + tz : null; };
const tileGet = key => { let t = tiles.get(key); if (!t) { t = { b: [], r: [], l: [], a: [], n: [] }; tiles.set(key, t); } return t; };
// Douglas-Peucker on [x,z] (+ optional parallel array)
function simplify(pts, tol, extra){
  if (pts.length < 3) return { pts, extra };
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) { const [a, b] = st.pop(); let md = 0, mi = -1;
    const [ax, az] = pts[a], [bx, bz] = pts[b], dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - ax) * dz - (pts[i][1] - az) * dx) / L
      + (extra ? Math.abs(extra[i] - (extra[a] + (extra[b] - extra[a]) * (i - a) / (b - a))) : 0); if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); } }
  const o = [], e = extra ? [] : null; for (let i = 0; i < pts.length; i++) if (keep[i]) { o.push(pts[i]); if (e) e.push(extra[i]); }
  return { pts: o, extra: e };
}
// cut a polyline (with optional per-point values) into the tiles it crosses
function clipToTiles(pts, vals, add){
  for (let i = 0; i + 1 < pts.length; i++) {
    // split each segment at tile borders
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1]; const ts = [0, 1];
    for (let k = Math.ceil(Math.min(x0, x1) / T); k * T < Math.max(x0, x1); k++) ts.push((k * T - x0) / (x1 - x0));
    for (let k = Math.ceil(Math.min(z0, z1) / T); k * T < Math.max(z0, z1); k++) ts.push((k * T - z0) / (z1 - z0));
    ts.sort((a, b) => a - b);
    for (let k = 0; k + 1 < ts.length; k++) {
      const ta = ts[k], tb = ts[k + 1]; if (tb - ta < 1e-9) continue;
      const tm = (ta + tb) / 2, key = tileOf(x0 + (x1 - x0) * tm, z0 + (z1 - z0) * tm); if (!key) continue;
      const pa = [x0 + (x1 - x0) * ta, z0 + (z1 - z0) * ta], pb = [x0 + (x1 - x0) * tb, z0 + (z1 - z0) * tb];
      const va = vals ? vals[i] + (vals[i + 1] - vals[i]) * ta : 0, vb = vals ? vals[i] + (vals[i + 1] - vals[i]) * tb : 0;
      add(key, pa, pb, va, vb);
    }
  }
}
function addLine(list, w, pts, deck){
  // gather consecutive pieces per tile into polylines
  const open = new Map();
  clipToTiles(pts, deck, (key, pa, pb, va, vb) => {
    let cur = open.get(key);
    const last = cur && cur.pts[cur.pts.length - 1];
    if (!cur || Math.abs(last[0] - pa[0]) > 1e-3 || Math.abs(last[1] - pa[1]) > 1e-3) {
      if (cur) tileGet(key)[list].push(cur);
      cur = { w, pts: [pa], deck: deck ? [va] : null }; open.set(key, cur);
    }
    cur.pts.push(pb); if (deck) cur.deck.push(vb);
  });
  for (const [key, cur] of open) tileGet(key)[list].push(cur);
}
// closed ring: split at the point farthest from the start, simplify both halves
function simplifyRing(r, tol){
  let fi = 0, fd = -1; for (let i = 1; i < r.length - 1; i++) { const d = (r[i][0] - r[0][0]) ** 2 + (r[i][1] - r[0][1]) ** 2; if (d > fd) { fd = d; fi = i; } }
  if (fi === 0) return r;
  const a = simplify(r.slice(0, fi + 1), tol).pts, b = simplify(r.slice(fi), tol).pts;
  return a.concat(b.slice(1));
}
let nb = 0;
const addBuilding = (w, ring) => {
  if (ring.length < 4) return;
  let cx = 0, cz = 0; for (let i = 0; i + 1 < ring.length; i++) { cx += ring[i][0]; cz += ring[i][1]; }
  cx /= ring.length - 1; cz /= ring.length - 1;
  if (!keptXZ(cx, cz)) return;
  const key = tileOf(cx, cz); if (!key) return;
  const s = simplifyRing(ring, 0.25); if (s.length < 4) return;
  tileGet(key).b.push({ w, pts: s }); nb++;
};
for (const w of ways) {
  if (w.t === 'b') addBuilding(w, coords(w.refs));
  else if (w.t === 'r' || w.t === 'l') {
    const c = coords(w.refs); if (c.length < 2) continue;
    const mx = c[c.length >> 1]; if (!keptXZ(mx[0], mx[1])) continue;
    let deck = (w.bridge || w.tunnel) ? deckHeights(w, c) : null;
    const tol = w.t === 'r' ? 0.6 : 0.4, closed = c.length > 3 && w.refs[0] === w.refs[w.refs.length - 1];
    const s = closed && !deck ? { pts: simplifyRing(c, tol), extra: null } : simplify(c, tol, deck); addLine(w.t, w, s.pts, s.extra);
  } else if (w.t === 'a') {
    const c = coords(w.refs); if (c.length < 2) continue;
    let cx = 0, cz = 0; for (const p of c) { cx += p[0]; cz += p[1]; } cx /= c.length; cz /= c.length;
    const key = tileOf(cx, cz); if (key && keptXZ(cx, cz)) tileGet(key).a.push({ w, pts: c });
  }
}
for (const rl of rels) {
  if (rl.bld) for (const r of rings(rl.outer)) addBuilding({ type: BUILDING_TYPES.indexOf(rl.tags.building) >= 0 ? BUILDING_TYPES.indexOf(rl.tags.building) : BUILDING_TYPES.length - 1,
    levels: +rl.tags['building:levels'] > 0 ? Math.min(250, Math.round(+rl.tags['building:levels'])) : 0, height: parseFloat(rl.tags.height) > 0 ? Math.round(parseFloat(rl.tags.height) * 10) : 0 }, coords(r));
  if (rl.aero >= 0) for (const r of rings(rl.outer)) { const c = coords(r); let cx = 0, cz = 0; for (const p of c) { cx += p[0]; cz += p[1]; } cx /= c.length; cz /= c.length;
    const key = tileOf(cx, cz); if (key) tileGet(key).a.push({ w: { kind: rl.aero, width: 0, name: nameOf(rl.tags) }, pts: c }); }
}
for (const l of labels) { const key = tileOf(l.x, l.z); if (key) tileGet(key).n.push(l); }
log('buildings', nb);
// every tile with land gets written, also when OSM has nothing there
for (let tz = 0; tz < NTZ; tz++) for (let tx = 0; tx < NTX; tx++) {
  const x0 = (TX0 + tx) * T, z0 = (TZ0 + tz) * T; let land = false;
  for (let j = 0; j <= T / C && !land; j += 4) for (let i = 0; i <= T / C; i += 4) { const c = (x0 - minX) / C + i, r = (z0 - minZ) / C + j; if (c < W && r < H && !sea[r * W + c]) { land = true; break; } }
  if (land) tileGet((TX0 + tx) + ',' + (TZ0 + tz));
}

// ------------------------------------------------------------ write
if (existsSync(OUT)) rmSync(OUT, { recursive: true });
mkdirSync(join(OUT, 't'), { recursive: true });
const enc = new TextEncoder();
const Q = ISLAND.q, N = T / C + 1, LN = T / LCC;
let bytes = 0, written = 0;
const bitmap = new Uint8Array(Math.ceil(NTX * NTZ / 8));
for (const [key, t] of tiles) {
  const [tx, tz] = key.split(',').map(Number), cx = tx * T + T / 2, cz = tz * T + T / 2;
  const strings = ['']; const sIdx = new Map([['', 0]]);
  const str = s => { if (!s) return 0xffff; if (!sIdx.has(s)) { sIdx.set(s, strings.length); strings.push(s); } return sIdx.get(s); };
  // count bytes first
  const ptsBytes = p => 2 + p.length * 4;
  for (const r of t.r) str(r.w.name); for (const r of t.l) str(r.w.name); for (const a of t.a) str(a.w.name); for (const l of t.n) str(l.name);
  const sb = strings.map(s => enc.encode(s));
  let size = 12 + 2 + sb.reduce((a, b) => a + 2 + b.length, 0) + N * N * 2 + LN * LN + 20;
  for (const b of t.b) size += 4 + ptsBytes(b.pts);
  for (const r of t.r) size += 6 + ptsBytes(r.pts) + (r.deck ? r.pts.length * 2 : 0);
  for (const r of t.l) size += 4 + ptsBytes(r.pts) + (r.deck ? r.pts.length * 2 : 0);
  for (const a of t.a) size += 5 + ptsBytes(a.pts);
  size += t.n.length * 7;
  const buf = Buffer.alloc(size); let o = 0;
  const u8 = v => { buf.writeUInt8(v, o); o += 1; }, i8 = v => { buf.writeInt8(v, o); o += 1; };
  const u16 = v => { buf.writeUInt16LE(v, o); o += 2; }, i16 = v => { buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), o); o += 2; };
  const u32 = v => { buf.writeUInt32LE(v, o); o += 4; }, i32 = v => { buf.writeInt32LE(v, o); o += 4; };
  const pts = p => { u16(Math.min(65535, p.length)); for (const [x, z] of p) { i16((x - cx) * Q); i16((z - cz) * Q); } };
  for (const ch of 'TGI1') u8(ch.charCodeAt(0)); i32(tx); i32(tz);
  u16(strings.length); for (const b of sb) { u16(b.length); b.copy ? b.copy(buf, o) : buf.set(b, o); o += b.length; }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const x = tx * T + i * C, z = tz * T + j * C;
    const c = Math.round((x - minX) / C), r = Math.round((z - minZ) / C);
    i16((c >= 0 && r >= 0 && c < W && r < H ? hgt[r * W + c] : ISLAND.seaDepth) * 4); }
  for (let j = 0; j < LN; j++) for (let i = 0; i < LN; i++) {
    const c = Math.round((tx * T - minX) / LCC) + i, r = Math.round((tz * T - minZ) / LCC) + j;
    let v = c >= 0 && r >= 0 && c < LW && r < LH ? lc[r * LW + c] : LC.sea;
    if (v !== LC.water) { const hc = Math.round((tx * T + (i + 0.5) * LCC - minX) / C), hr = Math.round((tz * T + (j + 0.5) * LCC - minZ) / C);
      if (hc >= 0 && hr >= 0 && hc < W && hr < H && sea[hr * W + hc]) v = LC.sea; }
    u8(v); }
  u32(t.b.length); u32(t.r.length); u32(t.l.length); u32(t.a.length); u32(t.n.length);
  for (const b of t.b) { u8(b.w.type); u8(b.w.levels); u16(b.w.height); pts(b.pts); }
  for (const r of t.r) { const w = r.w; u8(w.hw); u8((w.bridge ? 1 : 0) | (w.tunnel ? 2 : 0) | (w.oneway ? 4 : 0) | (w.link ? 8 : 0)); i8(w.layer); u8(w.lanes); u16(str(w.name));
    pts(r.pts); if (r.deck) for (const v of r.deck) i16(v * 4); }
  for (const r of t.l) { const w = r.w; u8(w.kind); u8((w.bridge ? 1 : 0) | (w.tunnel ? 2 : 0)); u16(str(w.name)); pts(r.pts); if (r.deck) for (const v of r.deck) i16(v * 4); }
  for (const a of t.a) { u8(a.w.kind); u16(Math.min(65535, a.w.width || 0)); u16(str(a.w.name)); pts(a.pts); }
  for (const l of t.n) { u8(l.k); u16(str(l.name)); i16((l.x - cx) * Q); i16((l.z - cz) * Q); }
  if (o !== size) throw new Error('tile size mismatch ' + key + ' ' + o + ' ' + size);
  const gz = gzipSync(buf, { level: 9 });
  mkdirSync(join(OUT, 't', String(tx)), { recursive: true });
  writeFileSync(join(OUT, 't', String(tx), tz + '.bin'), gz);
  bytes += gz.length; written++;
  const bi = (tz - TZ0) * NTX + (tx - TX0); bitmap[bi >> 3] |= 1 << (bi & 7);
}
log('tiles written', written, (bytes / 1048576).toFixed(1), 'MB');

// overview: coarse heights + land cover for the far backdrop and the map
const LO = 256, LOW = (maxX - minX) / LO + 1, LOH = (maxZ - minZ) / LO + 1;
const lo = Buffer.alloc(LOW * LOH * 3); let o = 0;
for (let j = 0; j < LOH; j++) for (let i = 0; i < LOW; i++) {
  const x = minX + i * LO, z = minZ + j * LO;
  // highest of the 8 x 8 samples keeps ridges, sea stays sea
  let h = -1e9, s = 0; const c0 = Math.round((x - minX) / C), r0 = Math.round((z - minZ) / C);
  for (let b = -3; b <= 4; b++) for (let a = -3; a <= 4; a++) { const c = c0 + a, r = r0 + b; if (c < 0 || r < 0 || c >= W || r >= H) continue; const v = hgt[r * W + c]; if (v > h) h = v; s += sea[r * W + c]; }
  if (h < -1e8) h = ISLAND.seaDepth;
  buf16(lo, o, h * 4); o += 2;
  const hist = new Uint16Array(LANDCOVER.length);
  for (let b = 0; b < 16; b += 3) for (let a = 0; a < 16; a += 3) { const c = Math.round((x - minX) / LCC) - 8 + a, r = Math.round((z - minZ) / LCC) - 8 + b; if (c >= 0 && r >= 0 && c < LW && r < LH) hist[lc[r * LW + c]]++; }
  let best = 0; for (let k = 1; k < hist.length; k++) if (hist[k] > hist[best]) best = k;
  lo.writeUInt8(s > 40 ? LC.sea : best, o); o += 1;
}
function buf16(b, at, v){ b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), at); }
writeFileSync(join(OUT, 'lo.bin'), gzipSync(lo, { level: 9 }));

// map: main roads, rail and place names for the whole island
const mapRoads = [], mainHw = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].map(h => HIGHWAY_TYPES.indexOf(h)));
for (const w of ways) if (w.t === 'r' && mainHw.has(w.hw)) {
  const c = coords(w.refs); if (c.length < 2 || !keptXZ(...c[c.length >> 1])) continue;
  mapRoads.push({ k: w.hw, pts: simplify(c, w.hw <= 1 ? 6 : 10).pts });
}
for (const w of ways) if (w.t === 'l' && w.kind !== 2) { const c = coords(w.refs); if (c.length < 2 || !keptXZ(...c[c.length >> 1])) continue; mapRoads.push({ k: 100 + w.kind, pts: simplify(c, 8).pts }); }
let msize = 4 + 4 + 4; for (const r of mapRoads) msize += 1 + 2 + r.pts.length * 8;
const mapLabels = labels.filter(l => l.k <= LABEL.suburb || l.k === LABEL.station || l.k === LABEL.airport || l.k === LABEL.peak || l.k === LABEL.village);
const lb = mapLabels.map(l => enc.encode(l.name)); msize += 4; for (const b of lb) msize += 1 + 8 + 1 + b.length;
const mb = Buffer.alloc(msize); o = 0;
mb.write('TGM1', 0); o = 4; mb.writeInt32LE(minX, o); o += 4; mb.writeUInt32LE(mapRoads.length, o); o += 4;
for (const r of mapRoads) { mb.writeUInt8(r.k, o++); mb.writeUInt16LE(Math.min(65535, r.pts.length), o); o += 2; for (const [x, z] of r.pts.slice(0, 65535)) { mb.writeFloatLE(x, o); mb.writeFloatLE(z, o + 4); o += 8; } }
mb.writeUInt32LE(mapLabels.length, o); o += 4;
mapLabels.forEach((l, i) => { mb.writeUInt8(l.k, o++); mb.writeFloatLE(l.x, o); mb.writeFloatLE(l.z, o + 4); o += 8; mb.writeUInt8(lb[i].length, o++); mb.set(lb[i], o); o += lb[i].length; });
writeFileSync(join(OUT, 'map.bin'), gzipSync(mb.subarray(0, o), { level: 9 }));
writeFileSync(join(OUT, 'index.bin'), Buffer.from(bitmap));
writeFileSync(join(OUT, 'index.json'), JSON.stringify({ format: 'TGI1', tile: T, demCell: C, lcCell: LCC, q: Q,
  tx0: TX0, tz0: TZ0, ntx: NTX, ntz: NTZ, tiles: written, lo: { cell: LO, minX, minZ, nx: LOW, nz: LOH },
  attribution: ['© OpenStreetMap contributors (ODbL 1.0)', 'Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA'] }, null, 1));
log('map roads', mapRoads.length, 'labels', mapLabels.length, 'done');
