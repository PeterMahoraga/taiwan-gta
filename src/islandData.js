// Whole-island data (tools/build-island.mjs): 1 km tiles with heights,
// land cover, buildings, roads, rails and airfields, plus a 256 m overview
// (lo.bin) and the map layer (map.bin). Coordinates are the game's metres
// (x east, z south, origin at NTUT). This file only reads and samples the
// data; src/island.js draws it.
import { ISLAND, LANDCOVER, ISLAND_LOOK, ISLAND_TOWN } from './config/island.js';
import { HIGHWAY_TYPES } from './chunkbin.js';

export const LC = Object.fromEntries(LANDCOVER.map((n, i) => [n, i]));
const T = ISLAND.tile, N = T / ISLAND.demCell + 1, LN = T / ISLAND.lcCell, Q = ISLAND.q;

// The files are gzip. GitHub Pages serves them as plain bytes; a server that
// adds its own Content-Encoding hands fetch() the bytes already unpacked.
export async function gunzipMaybe(buf){
  const u = new Uint8Array(buf);
  if (u[0] !== 0x1f || u[1] !== 0x8b) return buf;
  if (typeof DecompressionStream !== 'undefined') {
    const s = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(s).arrayBuffer();
  }
  const { gunzipSync } = await import(/* @vite-ignore */ 'node:zlib');
  const out = gunzipSync(u); return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}

export function decodeTile(buf){
  const dv = new DataView(buf); let o = 0;
  const u8 = () => dv.getUint8(o++), i8 = () => dv.getInt8(o++);
  const u16 = () => { const v = dv.getUint16(o, true); o += 2; return v; };
  const i16 = () => { const v = dv.getInt16(o, true); o += 2; return v; };
  const i32 = () => { const v = dv.getInt32(o, true); o += 4; return v; };
  const u32 = () => { const v = dv.getUint32(o, true); o += 4; return v; };
  const magic = String.fromCharCode(u8(), u8(), u8(), u8());
  if (magic !== 'TGI1') throw new Error('island tile: bad header');
  const tx = i32(), tz = i32();
  const dec = new TextDecoder(), ns = u16(), strings = [];
  for (let k = 0; k < ns; k++) { const L = u16(); strings.push(dec.decode(new Uint8Array(buf, o, L))); o += L; }
  const h = new Float32Array(N * N); for (let k = 0; k < N * N; k++) h[k] = i16() / 4;
  const lc = new Uint8Array(buf.slice(o, o + LN * LN)); o += LN * LN;
  const nb = u32(), nr = u32(), nl = u32(), na = u32(), nn = u32();
  // points: tile-local metres (relative to the tile centre)
  const pts = () => { const n = u16(), p = new Float32Array(n * 2); for (let k = 0; k < n * 2; k++) p[k] = i16() / Q; return p; };
  const deck = n => { const d = new Float32Array(n); for (let k = 0; k < n; k++) d[k] = i16() / 4; return d; };
  const name = v => v === 0xffff ? '' : strings[v] || '';
  const buildings = [];
  for (let k = 0; k < nb; k++) { const type = u8(), levels = u8(), hdm = u16(); buildings.push({ type, levels, height: hdm / 10, pts: pts() }); }
  const roads = [];
  for (let k = 0; k < nr; k++) {
    const hw = u8(), flags = u8(), layer = i8(), lanes = u8(), nm = name(u16()), p = pts();
    roads.push({ hw, flags, layer, lanes, name: nm, pts: p, deck: flags & 3 ? deck(p.length / 2) : null });
  }
  const rails = [];
  for (let k = 0; k < nl; k++) { const kind = u8(), flags = u8(), nm = name(u16()), p = pts(); rails.push({ kind, flags, name: nm, pts: p, deck: flags & 3 ? deck(p.length / 2) : null }); }
  const aero = [];
  for (let k = 0; k < na; k++) { const kind = u8(), wdm = u16(), nm = name(u16()); aero.push({ kind, width: wdm / 10, name: nm, pts: pts() }); }
  const labels = [];
  for (let k = 0; k < nn; k++) { const kind = u8(), nm = name(u16()); labels.push({ kind, name: nm, x: i16() / Q, z: i16() / Q }); }
  if (o !== buf.byteLength) throw new Error('island tile: size mismatch');
  townCover(lc, buildings, roads);
  return { tx, tz, cx: tx * T + T / 2, cz: tz * T + T / 2, h, lc, buildings, roads, rails, aero, labels };
}
// OSM rarely tags the built-up land itself (landuse=residential is missing in
// most of 三重, 板橋 ...). Untagged cells with buildings around them become
// town, so the ground there is paved, not grass, and no forest grows on it.
// Same rule as the town weight in tools/build-island.mjs: enough building
// outlines in a window of cells, widened by one cell.
function townCover(lc, buildings, roads){
  const C = ISLAND.lcCell, n = LN, cnt = new Uint16Array(n * n);
  for (const b of buildings) {
    const i = Math.floor((b.pts[0] + T / 2) / C), j = Math.floor((b.pts[1] + T / 2) / C);
    if (i >= 0 && j >= 0 && i < n && j < n) cnt[j * n + i]++;
  }
  const R = ISLAND_TOWN.window, need = ISLAND_TOWN.count, town = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let s = 0;
    for (let b = Math.max(0, j - R); b <= Math.min(n - 1, j + R); b++) for (let a = Math.max(0, i - R); a <= Math.min(n - 1, i + R); a++) s += cnt[b * n + a];
    if (s >= need) for (let b = Math.max(0, j - 1); b <= Math.min(n - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(n - 1, i + 1); a++) town[b * n + a] = 1;
  }
  // OSM has the streets of most built-up districts even where it lacks the
  // building outlines: untagged cells inside a dense street grid are town too
  if (roads) {
    const len = new Float32Array(n * n), S = ISLAND_TOWN.streetTypes;
    for (const r of roads) {
      if ((r.flags & 3) || !S.has(HIGHWAY_TYPES[r.hw])) continue;
      const p = r.pts;
      for (let k = 2; k < p.length; k += 2) {
        const L = Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]), m = Math.max(1, Math.ceil(L / 8));
        for (let s = 0; s < m; s++) {
          const x = p[k - 2] + (p[k] - p[k - 2]) * (s + 0.5) / m, z = p[k - 1] + (p[k + 1] - p[k - 1]) * (s + 0.5) / m;
          const i = Math.floor((x + T / 2) / C), j = Math.floor((z + T / 2) / C);
          if (i >= 0 && j >= 0 && i < n && j < n) len[j * n + i] += L / m;
        }
      }
    }
    const W = ISLAND_TOWN.streetWindow, need2 = ISLAND_TOWN.streetLength;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let s = 0;
      for (let b = Math.max(0, j - W); b <= Math.min(n - 1, j + W); b++) for (let a = Math.max(0, i - W); a <= Math.min(n - 1, i + W); a++) s += len[b * n + a];
      if (s >= need2) town[j * n + i] = 1;
    }
  }
  for (let k = 0; k < n * n; k++) if (town[k] && lc[k] === LC.none) lc[k] = LC.town;
}

export function decodeMap(buf){
  const dv = new DataView(buf); let o = 4;
  if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'TGM1') throw new Error('island map: bad header');
  o += 4; // reserved
  const nr = dv.getUint32(o, true); o += 4;
  const roads = [];
  for (let k = 0; k < nr; k++) {
    const kind = dv.getUint8(o++), n = dv.getUint16(o, true); o += 2;
    const p = new Float32Array(n * 2);
    for (let i = 0; i < n * 2; i++) { p[i] = dv.getFloat32(o, true); o += 4; }
    let a = 1e9, b = -1e9, c = 1e9, d = -1e9;
    for (let i = 0; i < n * 2; i += 2) { a = Math.min(a, p[i]); b = Math.max(b, p[i]); c = Math.min(c, p[i + 1]); d = Math.max(d, p[i + 1]); }
    roads.push({ kind, pts: p, bb: [a, b, c, d] });
  }
  const nl = dv.getUint32(o, true); o += 4;
  const dec = new TextDecoder(), labels = [];
  for (let k = 0; k < nl; k++) {
    const kind = dv.getUint8(o++), x = dv.getFloat32(o, true), z = dv.getFloat32(o + 4, true); o += 8;
    const L = dv.getUint8(o++); labels.push({ kind, x, z, name: dec.decode(new Uint8Array(buf, o, L)) }); o += L;
  }
  return { roads, labels };
}

export class IslandData {
  constructor(base = 'data/island/'){
    this.base = base; this.index = null; this.bits = null; this.lo = null; this.map = null;
    this.tiles = new Map(); this.pending = new Map(); this._last = null; this.inUse = new Set();
  }
  async load(fetcher = fetch){
    const get = async (f, json) => { const r = await fetcher(this.base + f); if (!r.ok) throw new Error(f + ': HTTP ' + r.status); return json ? r.json() : gunzipMaybe(await r.arrayBuffer()); };
    const [index, bits, lo] = await Promise.all([get('index.json', true), fetcher(this.base + 'index.bin').then(r => r.arrayBuffer()), get('lo.bin')]);
    this.index = index; this.bits = new Uint8Array(bits); this.fetcher = u => fetcher(u);
    const L = index.lo, n = L.nx * L.nz, dv = new DataView(lo);
    this.lo = { ...L, h: new Float32Array(n), lc: new Uint8Array(n) };
    for (let k = 0; k < n; k++) { this.lo.h[k] = dv.getInt16(k * 3, true) / 4; this.lo.lc[k] = dv.getUint8(k * 3 + 2); }
    return this;
  }
  async loadMap(){ if (!this.map) this.map = decodeMap(await (async () => { const r = await this.fetcher(this.base + 'map.bin'); if (!r.ok) throw new Error('map.bin: HTTP ' + r.status); return gunzipMaybe(await r.arrayBuffer()); })()); return this.map; }
  has(tx, tz){
    const I = this.index; if (!I) return false;
    const i = tx - I.tx0, j = tz - I.tz0; if (i < 0 || j < 0 || i >= I.ntx || j >= I.ntz) return false;
    const b = j * I.ntx + i; return !!(this.bits[b >> 3] & (1 << (b & 7)));
  }
  key(tx, tz){ return tx * 100000 + tz; }
  tile(tx, tz){ return this.tiles.get(this.key(tx, tz)) || null; }
  // fetch one tile (null for open sea); several callers share one request
  loadTile(tx, tz){
    const k = this.key(tx, tz);
    if (this.tiles.has(k)) return Promise.resolve(this.tiles.get(k));
    if (this.pending.has(k)) return this.pending.get(k);
    if (!this.has(tx, tz)) return Promise.resolve(null);
    const p = (async () => {
      try {
        const r = await this.fetcher(`${this.base}t/${tx}/${tz}.bin`);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const t = decodeTile(await gunzipMaybe(await r.arrayBuffer()));
        this.tiles.set(k, t); return t;
      } catch (e) { console.warn('island tile', tx, tz, e); return null; }
      finally { this.pending.delete(k); }
    })();
    this.pending.set(k, p); return p;
  }
  // tiles the maps asked for (not the game's): at most 150 kept, oldest dropped
  // unless the game is using it (inUse holds the game's keys)
  requestForMap(tx, tz){
    const k = this.key(tx, tz);
    if (!this.mapLRU) this.mapLRU = new Map();
    if (this.mapLRU.has(k)) { this.mapLRU.delete(k); this.mapLRU.set(k, 1); return; }
    this.mapLRU.set(k, 1);
    this.loadTile(tx, tz).then(() => { if (this.onMapTile) this.onMapTile(); });
    while (this.mapLRU.size > 150) {
      const old = this.mapLRU.keys().next().value; this.mapLRU.delete(old);
      if (!this.inUse.has(old)) { this.tiles.delete(old); if (this._last && this.key(this._last.tx, this._last.tz) === old) this._last = null; }
    }
  }
  drop(tx, tz){ this.tiles.delete(this.key(tx, tz)); if (this._last && this._last.tx === tx && this._last.tz === tz) this._last = null; }
  // all tiles touching the circle, loaded in parallel
  preload(x, z, r){
    const out = [];
    for (let tx = Math.floor((x - r) / T); tx <= Math.floor((x + r) / T); tx++)
      for (let tz = Math.floor((z - r) / T); tz <= Math.floor((z + r) / T); tz++) out.push(this.loadTile(tx, tz));
    return Promise.all(out);
  }
  loadedAround(x, z, r){
    for (let tx = Math.floor((x - r) / T); tx <= Math.floor((x + r) / T); tx++)
      for (let tz = Math.floor((z - r) / T); tz <= Math.floor((z + r) / T); tz++)
        if (this.has(tx, tz) && !this.tiles.has(this.key(tx, tz))) return false;
    return true;
  }
  _tileAt(x, z){
    const tx = Math.floor(x / T), tz = Math.floor(z / T), l = this._last;
    if (l && l.tx === tx && l.tz === tz) return l;
    const t = this.tiles.get(this.key(tx, tz));
    if (t) this._last = t;
    return t || null;
  }
  loHeight(x, z){
    const L = this.lo; if (!L) return ISLAND.seaDepth;
    const fx = (x - L.minX) / L.cell, fz = (z - L.minZ) / L.cell;
    if (fx < 0 || fz < 0 || fx > L.nx - 1 || fz > L.nz - 1) return ISLAND.seaDepth;
    const i = Math.min(L.nx - 2, Math.floor(fx)), j = Math.min(L.nz - 2, Math.floor(fz)), a = fx - i, b = fz - j, k = j * L.nx + i;
    return (L.h[k] * (1 - a) + L.h[k + 1] * a) * (1 - b) + (L.h[k + L.nx] * (1 - a) + L.h[k + L.nx + 1] * a) * b;
  }
  loLand(x, z){
    const L = this.lo; if (!L) return LC.sea;
    const i = Math.round((x - L.minX) / L.cell), j = Math.round((z - L.minZ) / L.cell);
    if (i < 0 || j < 0 || i >= L.nx || j >= L.nz) return LC.sea;
    return L.lc[j * L.nx + i];
  }
  // metres; sea < 0. Loaded tile: bilinear on its 32 m grid; otherwise the overview.
  heightAt(x, z){
    const t = this._tileAt(x, z);
    if (!t) {
      if (this.index && !this.has(Math.floor(x / T), Math.floor(z / T))) return ISLAND.seaDepth;
      return this.loHeight(x, z);
    }
    const C = ISLAND.demCell, fx = (x - t.tx * T) / C, fz = (z - t.tz * T) / C;
    const i = Math.min(N - 2, Math.max(0, Math.floor(fx))), j = Math.min(N - 2, Math.max(0, Math.floor(fz)));
    const a = fx - i, b = fz - j, k = j * N + i, h = t.h;
    return (h[k] * (1 - a) + h[k + 1] * a) * (1 - b) + (h[k + N] * (1 - a) + h[k + N + 1] * a) * b;
  }
  // what covers the ground at (x,z) on a 4 m raster of a loaded tile:
  // 0 free, 1 road or rail (with 1.5 m margin), 2 building, 3 runway/apron.
  // Null where the tile is not loaded.
  coverAt(x, z){
    const t = this._tileAt(x, z); if (!t) return null;
    if (!t.cover) t.cover = coverRaster(t);
    const C = 4, n = T / C, i = Math.min(n - 1, Math.max(0, Math.floor((x - t.tx * T) / C))), j = Math.min(n - 1, Math.max(0, Math.floor((z - t.tz * T) / C)));
    return t.cover[j * n + i];
  }
  landAt(x, z){
    const t = this._tileAt(x, z);
    if (!t) return this.index && !this.has(Math.floor(x / T), Math.floor(z / T)) ? LC.sea : this.loLand(x, z);
    const i = Math.min(LN - 1, Math.max(0, Math.floor((x - t.tx * T) / ISLAND.lcCell)));
    const j = Math.min(LN - 1, Math.max(0, Math.floor((z - t.tz * T) / ISLAND.lcCell)));
    return t.lc[j * LN + i];
  }
}

// 4 m raster of the tile: roads, rails, runways stamped as discs along their
// lines, buildings filled (cell centre inside the outline)
function coverRaster(t){
  const C = 4, n = T / C, R = new Uint8Array(n * n), ox = T / 2, oz = T / 2; // pts are relative to the tile centre
  const stamp = (pts, half, v) => {
    const r = Math.ceil(half / C);
    for (let k = 0; k + 1 < pts.length; k += 2) {
      const ax = pts[k] + ox, az = pts[k + 1] + oz;
      const bx = k + 3 < pts.length ? pts[k + 2] + ox : ax, bz = k + 3 < pts.length ? pts[k + 3] + oz : az;
      const L = Math.hypot(bx - ax, bz - az), steps = Math.max(1, Math.ceil(L / 2));
      for (let s = 0; s <= steps; s++) {
        const x = ax + (bx - ax) * s / steps, z = az + (bz - az) * s / steps, ci = Math.floor(x / C), cj = Math.floor(z / C);
        for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
          const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= n || j >= n) continue;
          const cx = (i + 0.5) * C - x, cz = (j + 0.5) * C - z; if (cx * cx + cz * cz > (half + C * 0.71) ** 2) continue;
          if (R[j * n + i] < v || v === 1) R[j * n + i] = Math.max(R[j * n + i], v);
        }
      }
    }
  };
  for (const r of t.roads) { if (r.flags & 2) continue; const W = ISLAND_LOOK.roadWidth[HIGHWAY_TYPES[r.hw]] ?? 4; stamp(r.pts, (r.lanes ? Math.max(W, Math.min(30, r.lanes * 3.3)) : W) / 2 + 1.5, 1); }
  for (const r of t.rails) { if (r.flags & 2) continue; stamp(r.pts, 3.5, 1); }
  for (const a of t.aero) stamp(a.pts, (a.width || 30) / 2 + 2, 3);
  for (const b of t.buildings) {
    const p = b.pts; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let k = 0; k < p.length; k += 2) { x0 = Math.min(x0, p[k]); x1 = Math.max(x1, p[k]); z0 = Math.min(z0, p[k + 1]); z1 = Math.max(z1, p[k + 1]); }
    const i0 = Math.max(0, Math.floor((x0 + ox) / C)), i1 = Math.min(n - 1, Math.floor((x1 + ox) / C)), j0 = Math.max(0, Math.floor((z0 + oz) / C)), j1 = Math.min(n - 1, Math.floor((z1 + oz) / C));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = (i + 0.5) * C - ox, z = (j + 0.5) * C - oz; let inside = false;
      for (let a = 0, c = p.length - 2; a < p.length; c = a, a += 2) { const xa = p[a], za = p[a + 1], xc = p[c], zc = p[c + 1];
        if ((za > z) !== (zc > z) && x < (xc - xa) * (z - za) / (zc - za) + xa) inside = !inside; }
      // a building edge also counts (a trunk there would poke through the wall)
      if (inside || (x > x0 - 2 && x < x1 + 2 && z > z0 - 2 && z < z1 + 2 && (i === i0 || i === i1 || j === j0 || j === j1))) R[j * n + i] = 2;
    }
  }
  return R;
}
