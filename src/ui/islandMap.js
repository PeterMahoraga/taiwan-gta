// The whole island on the maps (data from tools/build-island.mjs).
//
// - relief(): the 256 m overview (lo.bin) as an image: sea, land cover
//   colours and hill shading. Drawn under everything on the M map.
// - drawIslandMap(): main roads, rail and place names of the whole island
//   (map.bin), and, zoomed in, every road of the 1 km tiles in view.
// - IslandMinimap: a 3.2 km canvas around the player with the tiles' roads,
//   rails and water, rebuilt when the player has moved 700 m.
import { LC } from '../islandData.js';
import { HIGHWAY_TYPES } from '../chunkbin.js';
import { ISLAND, ISLAND_LOOK } from '../config/island.js';

const T = ISLAND.tile;
export const MAP_COLORS = {
  sea: '#1d3a4f', land: '#3a3f37', town: '#45474a', forest: '#2f4430', farm: '#4a5236', water: '#3f7ea6',
  road: '#a3a7aa', main: '#e8e4d8', motorway: '#f0b44c', rail: '#d8d8d8', hsr: '#ff9b3d', path: '#5b6064', text: '#f2f2f2',
};
const LC_RGB = (() => {
  const h = c => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
  const m = new Map();
  m.set(LC.sea, h(MAP_COLORS.sea)); m.set(LC.water, h(MAP_COLORS.water));
  for (const k of [LC.forest, LC.scrub]) m.set(k, h(MAP_COLORS.forest));
  for (const k of [LC.farm, LC.grass, LC.park]) m.set(k, h(MAP_COLORS.farm));
  for (const k of [LC.town, LC.industrial, LC.airport]) m.set(k, h(MAP_COLORS.town));
  return m;
})();
const landRGB = lc => LC_RGB.get(lc) || [58, 63, 55];

// overview image: one pixel per 256 m cell, hill shaded from the north-west
export function relief(data){
  const L = data.lo, cv = document.createElement('canvas'); cv.width = L.nx; cv.height = L.nz;
  const g = cv.getContext('2d'), im = g.createImageData(L.nx, L.nz), d = im.data;
  const H = (i, j) => L.h[Math.min(L.nz - 1, Math.max(0, j)) * L.nx + Math.min(L.nx - 1, Math.max(0, i))];
  for (let j = 0; j < L.nz; j++) for (let i = 0; i < L.nx; i++) {
    const k = j * L.nx + i, lc = L.lc[k], h = L.h[k], o = k * 4;
    let [r, gg, b] = lc === LC.sea || h < 0 ? landRGB(LC.sea) : landRGB(lc);
    if (lc !== LC.sea && h >= 0) {
      const sx = H(i + 1, j) - H(i - 1, j), sz = H(i, j + 1) - H(i, j - 1);
      const shade = Math.max(0.55, Math.min(1.45, 1 + (-sx - sz) / (2 * L.cell) * 2.2));
      const lift = Math.min(1, h / 3000) * 40;
      r = r * shade + lift; gg = gg * shade + lift; b = b * shade + lift;
    }
    d[o] = r; d[o + 1] = gg; d[o + 2] = b; d[o + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  return { canvas: cv, minX: L.minX - L.cell / 2, minZ: L.minZ - L.cell / 2, cell: L.cell };
}

const roadStyle = hw => {
  const t = HIGHWAY_TYPES[hw];
  if (t === 'motorway' || t === 'trunk') return { c: MAP_COLORS.motorway, w: ISLAND_LOOK.roadWidth[t], min: 1.6, rank: 3 };
  if (t === 'primary' || t === 'secondary' || t === 'tertiary') return { c: MAP_COLORS.main, w: ISLAND_LOOK.roadWidth[t], min: 1.2, rank: 2 };
  const w = ISLAND_LOOK.roadWidth[t] ?? 4;
  return w < 3 ? { c: MAP_COLORS.path, w, min: 0.6, rank: 0 } : { c: MAP_COLORS.road, w, min: 0.8, rank: 1 };
};
const LABEL_MIN_SCALE = [0, 0.0035, 0.02, 0.03, 0.12, 0, 0.012, 0, 0.2]; // city town suburb village station airport peak island neighbourhood

// draw on g with toScreen(x,z) -> [X,Y], scale s px per m, view rect [x0,z0,x1,z1]
export function drawIslandMap(g, data, toScreen, s, view, opt = {}){
  const [x0, z0, x1, z1] = view;
  const M = data.map;
  g.lineCap = 'round'; g.lineJoin = 'round';
  const path = (p, ox = 0, oz = 0) => { g.beginPath(); for (let i = 0; i < p.length; i += 2) { const [X, Y] = toScreen(p[i] + ox, p[i + 1] + oz); i ? g.lineTo(X, Y) : g.moveTo(X, Y); } };
  // the tiles in view, zoomed in: every road and rail
  const tilesIn = [];
  if (s >= 0.25) {
    for (let tx = Math.floor(x0 / T); tx <= Math.floor(x1 / T); tx++)
      for (let tz = Math.floor(z0 / T); tz <= Math.floor(z1 / T); tz++) {
        if (!data.has(tx, tz)) continue;
        const t = data.tile(tx, tz);
        if (t) tilesIn.push(t); else if (opt.request) opt.request(tx, tz);
      }
  }
  const have = new Set(tilesIn.map(t => data.key(t.tx, t.tz)));
  if (M) {
    const inView = r => r.bb[1] >= x0 && r.bb[0] <= x1 && r.bb[3] >= z0 && r.bb[2] <= z1;
    // map.bin lines where no tile is drawn
    const covered = r => { if (!have.size) return false; const cx = (r.bb[0] + r.bb[1]) / 2, cz = (r.bb[2] + r.bb[3]) / 2; return have.has(data.key(Math.floor(cx / T), Math.floor(cz / T))); };
    for (const pass of [0, 1, 2]) for (const r of M.roads) {
      if (r.kind >= 100) {
        if (pass !== 2 || !inView(r)) continue;
        g.strokeStyle = r.kind === 101 ? MAP_COLORS.hsr : MAP_COLORS.rail; g.lineWidth = Math.max(1.2, 3 * s);
        g.setLineDash([Math.max(3, 8 * s), Math.max(3, 6 * s)]); path(r.pts); g.stroke(); g.setLineDash([]);
        continue;
      }
      const st = roadStyle(r.kind), rank = st.rank;
      if ((pass === 0) !== (rank === 2) && (pass === 1) !== (rank === 3)) continue;
      if (pass === 2) continue;
      if (rank === 2 && s < 0.004 && HIGHWAY_TYPES[r.kind] === 'tertiary') continue;
      if (rank === 2 && s < 0.0015 && HIGHWAY_TYPES[r.kind] !== 'primary') continue;
      if (!inView(r) || covered(r)) continue;
      g.strokeStyle = st.c; g.lineWidth = Math.max(st.min, st.w * s); path(r.pts); g.stroke();
    }
  }
  if (tilesIn.length) {
    for (const t of tilesIn) {
      g.fillStyle = '#55585b';
      if (s >= 0.5) for (const b of t.buildings) { path(b.pts, t.cx, t.cz); g.closePath(); g.fill(); }
    }
    for (const rank of [0, 1, 2, 3]) for (const t of tilesIn) for (const r of t.roads) {
      const st = roadStyle(r.hw); if (st.rank !== rank) continue;
      if (rank === 0 && s < 0.4) continue;
      g.strokeStyle = r.flags & 1 ? '#c2b48a' : st.c; g.lineWidth = Math.max(st.min, st.w * s);
      if (r.flags & 2) g.setLineDash([4, 4]);
      path(r.pts, t.cx, t.cz); g.stroke(); g.setLineDash([]);
    }
    for (const t of tilesIn) for (const r of t.rails) {
      g.strokeStyle = r.kind === 1 ? MAP_COLORS.hsr : r.kind === 2 ? '#e0503c' : MAP_COLORS.rail; g.lineWidth = Math.max(1.2, 3 * s);
      g.setLineDash(r.flags & 2 ? [6, 5] : []); path(r.pts, t.cx, t.cz); g.stroke(); g.setLineDash([]);
    }
  }
  // place names
  if (M && !opt.noLabels) {
    g.textAlign = 'center';
    const W = opt.W || 4000, H = opt.H || 4000, boxes = [];
    for (const l of M.labels) {
      if (s < LABEL_MIN_SCALE[l.kind]) continue;
      if (l.x < x0 || l.x > x1 || l.z < z0 || l.z > z1) continue;
      const [X, Y] = toScreen(l.x, l.z); if (X < 0 || Y < 0 || X > W || Y > H) continue;
      const size = l.kind === 0 ? 16 : l.kind === 1 ? 14 : l.kind === 7 ? 14 : 12;
      const w = l.name.length * size * 0.6 + 6, box = [X - w / 2, Y - size, X + w / 2, Y + 4];
      if (boxes.some(b => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) continue;
      boxes.push(box);
      g.font = (l.kind <= 1 ? 'bold ' : '') + size + 'px sans-serif';
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.strokeText(l.name, X, Y);
      g.fillStyle = l.kind === 6 ? '#d9c9a3' : l.kind === 4 ? '#ffb0a0' : MAP_COLORS.text; g.fillText(l.name, X, Y);
    }
  }
}

// minimap layer around the player, from the loaded tiles (and map.bin beyond)
export class IslandMinimap {
  constructor(data, px = 0.75, size = 3200){ this.data = data; this.px = px; this.size = size; this.cv = null; this.cx = NaN; this.cz = NaN; this.t = 0; }
  update(x, z, now){
    if (Math.hypot(x - this.cx, z - this.cz) < 700 && !(this.partial && now - this.t > 2000)) return;
    const cx = Math.round(x / 100) * 100, cz = Math.round(z / 100) * 100, S = this.size, P = this.px;
    const W = Math.round(S * P), cv = this.cv || document.createElement('canvas'); cv.width = W; cv.height = W;
    const g = cv.getContext('2d'), minX = cx - S / 2, minZ = cz - S / 2;
    const toScreen = (wx, wz) => [(wx - minX) * P, (wz - minZ) * P];
    // land cover of the loaded tiles (16 m cells), the overview elsewhere
    const D = this.data, L = D.lo;
    g.fillStyle = MAP_COLORS.sea; g.fillRect(0, 0, W, W);
    if (!this.relief) this.relief = relief(D);
    const R = this.relief; g.imageSmoothingEnabled = true;
    g.drawImage(R.canvas, (R.minX - minX) * P, (R.minZ - minZ) * P, R.canvas.width * R.cell * P, R.canvas.height * R.cell * P);
    let partial = false;
    const tc = document.createElement('canvas'), n = T / ISLAND.lcCell; tc.width = n; tc.height = n;
    const tg = tc.getContext('2d'), im = tg.createImageData(n, n);
    for (let tx = Math.floor(minX / T); tx <= Math.floor((minX + S) / T); tx++)
      for (let tz = Math.floor(minZ / T); tz <= Math.floor((minZ + S) / T); tz++) {
        if (!D.has(tx, tz)) continue;
        const t = D.tile(tx, tz); if (!t) { partial = true; continue; }
        for (let k = 0; k < n * n; k++) { const c = landRGB(t.lc[k]); im.data[k * 4] = c[0]; im.data[k * 4 + 1] = c[1]; im.data[k * 4 + 2] = c[2]; im.data[k * 4 + 3] = 255; }
        tg.putImageData(im, 0, 0);
        g.imageSmoothingEnabled = false;
        g.drawImage(tc, (tx * T - minX) * P, (tz * T - minZ) * P, T * P, T * P);
      }
    drawIslandMap(g, D, toScreen, P, [minX, minZ, minX + S, minZ + S], { noLabels: true });
    this.cv = cv; this.cx = cx; this.cz = cz; this.minX = minX; this.minZ = minZ; this.partial = partial; this.t = now;
  }
}
