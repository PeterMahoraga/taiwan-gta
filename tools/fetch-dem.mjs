// Real hills from the Copernicus GLO-30 DEM (30 m, free licence, attribution
// in CREDITS.md). Writes public/data/terrain/dem.bin, a height grid in game
// metres over the area src/config/terrain.js calls TERRAIN.far.
//
//   node tools/fetch-dem.mjs            downloads the tiles into tools/.dem-cache
//   DEM_DIR=folder node tools/...       uses tiles already in that folder
//
// The DEM is a surface model: it includes buildings and trees. In the city
// that would mean a 500 m spike for Taipei 101, so before resampling the
// grid gets a morphological opening (minimum then maximum over 210 m), which
// removes anything narrower than about 400 m. Where that opened ground is
// already high (hills, TERRAIN.dem.keepAbove) the original heights come back,
// so summits are not cut down. Ground below
// 15 m becomes 0 (city level) with a smooth ramp up to 60 m.
//
// File: 'TDM1', int32 minX, minZ, cell, nx, nz, then nx*nz int16 = height*4,
// row by row along z (row 0 = minZ, north), each row along x.
import { fromFile } from 'geotiff';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TERRAIN } from '../src/config/terrain.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.DEM_DIR || join(root, 'tools', '.dem-cache');
mkdirSync(dir, { recursive: true });
const LON0 = 121.53535, LAT0 = 25.04216, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KZ = 110574;
const F = TERRAIN.far, CELL = TERRAIN.dem.cell;
const lonOf = x => LON0 + x / KX, latOf = z => LAT0 - z / KZ;
const pad = 0.01;
const lonMin = lonOf(F.minX) - pad, lonMax = lonOf(F.maxX) + pad, latMin = latOf(F.maxZ) - pad, latMax = latOf(F.minZ) + pad;

const tileName = (lat, lon) => `Copernicus_DSM_COG_10_N${String(lat).padStart(2, '0')}_00_E${String(lon).padStart(3, '0')}_00_DEM`;
const tiles = [];
for (let lat = Math.floor(latMin); lat <= Math.floor(latMax); lat++)
  for (let lon = Math.floor(lonMin); lon <= Math.floor(lonMax); lon++) tiles.push({ lat, lon, name: tileName(lat, lon) });

for (const t of tiles) {
  const file = join(dir, t.name + '.tif');
  if (existsSync(file)) continue;
  const url = `https://copernicus-dem-30m.s3.amazonaws.com/${t.name}/${t.name}.tif`;
  console.log('download', url);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}

// mosaic at 1 arc-second over the padded area
const RES = 1 / 3600;
const W = Math.ceil((lonMax - lonMin) / RES), H = Math.ceil((latMax - latMin) / RES);
const mosaic = new Float32Array(W * H).fill(NaN);
for (const t of tiles) {
  const img = await (await fromFile(join(dir, t.name + '.tif'))).getImage();
  const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution();
  const iw = img.getWidth(), ih = img.getHeight();
  const c0 = Math.max(0, Math.floor((lonMin - ox) / rx)), c1 = Math.min(iw, Math.ceil((lonMax - ox) / rx));
  const r0 = Math.max(0, Math.floor((latMax - oy) / ry)), r1 = Math.min(ih, Math.ceil((latMin - oy) / ry));
  if (c1 <= c0 || r1 <= r0) continue;
  const [data] = await img.readRasters({ window: [c0, r0, c1, r1] });
  const w = c1 - c0;
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) {
    const lon = ox + (c + 0.5) * rx, lat = oy + (r + 0.5) * ry;
    const mx = Math.round((lon - lonMin) / RES - 0.5), my = Math.round((latMax - lat) / RES - 0.5);
    if (mx < 0 || my < 0 || mx >= W || my >= H) continue;
    mosaic[my * W + mx] = data[(r - r0) * w + (c - c0)];
  }
  console.log(t.name, `${iw}x${ih}`, 'window', c1 - c0, 'x', r1 - r0);
}
// gaps (a seam row between tiles): copy the nearest valid pixel in the column
let missing = 0;
for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
  if (mosaic[y * W + x] > -100) continue;
  missing++; let v = 0;
  for (let d = 1; d < 20; d++) {
    if (y - d >= 0 && mosaic[(y - d) * W + x] > -100) { v = mosaic[(y - d) * W + x]; break; }
    if (y + d < H && mosaic[(y + d) * W + x] > -100) { v = mosaic[(y + d) * W + x]; break; }
  }
  mosaic[y * W + x] = v;
}
if (missing) console.log('gap pixels filled from neighbours:', missing);

// opening: separable running min then max, radius in pixels (1 px about 28-31 m)
const R = TERRAIN.dem.openRadiusPx;
function pass(src, op){
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = src[y * W + x];
    for (let k = Math.max(0, x - R); k <= Math.min(W - 1, x + R); k++) v = op(v, src[y * W + k]);
    tmp[y * W + x] = v;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = tmp[y * W + x];
    for (let k = Math.max(0, y - R); k <= Math.min(H - 1, y + R); k++) v = op(v, tmp[k * W + x]);
    out[y * W + x] = v;
  }
  return out;
}
// keep the opened (building-free) surface in the low city, the original on hills
const openedRaw = pass(pass(mosaic, Math.min), Math.max);
const opened = new Float32Array(mosaic.length);
const [k0, k1] = TERRAIN.dem.keepAbove;
for (let i = 0; i < mosaic.length; i++) {
  const o = openedRaw[i], t = Math.min(1, Math.max(0, (o - k0) / (k1 - k0)));
  opened[i] = o + (mosaic[i] - o) * t * t * (3 - 2 * t);
}
const sample = (lon, lat) => {
  const fx = (lon - lonMin) / RES - 0.5, fy = (latMax - lat) / RES - 0.5;
  const x = Math.max(0, Math.min(W - 2, Math.floor(fx))), y = Math.max(0, Math.min(H - 2, Math.floor(fy)));
  const tx = Math.min(1, Math.max(0, fx - x)), ty = Math.min(1, Math.max(0, fy - y));
  const a = opened[y * W + x], b = opened[y * W + x + 1], c = opened[(y + 1) * W + x], d = opened[(y + 1) * W + x + 1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
};
const { floor0, floor1 } = TERRAIN.dem;
const ramp = h => h <= floor0 ? 0 : h >= floor1 ? h : floor1 * (t => t * t * (3 - 2 * t))((h - floor0) / (floor1 - floor0));

const nx = Math.round((F.maxX - F.minX) / CELL) + 1, nz = Math.round((F.maxZ - F.minZ) / CELL) + 1;
const out = new Int16Array(nx * nz);
let max = 0, maxAt = null;
for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
  const x = F.minX + i * CELL, z = F.minZ + j * CELL;
  const h = ramp(sample(lonOf(x), latOf(z)));
  out[j * nx + i] = Math.round(h * 4);
  if (h > max) { max = h; maxAt = [x, z]; }
}
const head = new Int32Array([0x314d4454, F.minX, F.minZ, CELL, nx, nz]);
const outDir = join(root, 'public', 'data', 'terrain');
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'dem.bin'), Buffer.concat([Buffer.from(head.buffer), Buffer.from(out.buffer)]));
console.log(`dem.bin ${nx}x${nz} cells of ${CELL} m, ${(out.byteLength / 1024).toFixed(0)} KB, highest ${max.toFixed(0)} m at`,
  maxAt.map(v => v.toFixed(0)).join(','), `(${lonOf(maxAt[0]).toFixed(4)}, ${latOf(maxAt[1]).toFixed(4)})`);
