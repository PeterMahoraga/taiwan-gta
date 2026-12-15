// Fill blocks for an island tile (config ISLAND_FILL): on town land cover,
// away from roads, rails, water and the OSM buildings, plain apartment blocks
// are lined up along the nearest street, nearest first. Same idea as
// tools/build-fill.mjs does for the Taipei city data, worked out per tile when
// the tile is first drawn and kept on it (t.fill), in the tile's own building
// format { type, levels, height, pts (tile-local, flat) }.
import { ISLAND, ISLAND_LOOK, ISLAND_FILL as F } from './config/island.js';
import { HIGHWAY_TYPES, BUILDING_TYPES } from './chunkbin.js';
import { LC } from './islandData.js';
import { Obstacles } from './footprintCheck.js';

const T = ISLAND.tile, LN = T / ISLAND.lcCell, C = F.cell, N = T / C;
const APT = BUILDING_TYPES.indexOf('apartments');
const PATHS = new Set(['footway', 'path', 'steps', 'cycleway', 'pedestrian']);
const hash = (a, b, k) => { const v = Math.sin(a * 127.1 + b * 311.7 + k * 74.7) * 43758.5453; return v - Math.floor(v); };

// run to the end at once (tools, tests)
export function fillOf(t){ const g = fillSteps(t); if (t.fillBusy) return t.fill; while (!g.next().done); return t.fill; }

// generator: yields between steps so the island builder can spread the work
// over frames (src/island.js). A second caller waits for the first.
export function* fillSteps(t){
  if (t.fillDone) return t.fill;
  if (t.fillBusy) { while (!t.fillDone) yield; return t.fill; }
  t.fillBusy = true; t.fill = [];
  try { yield* steps(t); } finally { t.fillDone = true; t.fillBusy = false; }
  return t.fill;
}

function* steps(t){
  // town cells at all? (most tiles have none)
  let town = 0; for (let k = 0; k < t.lc.length; k++) if (t.lc[k] === LC.town) town++;
  if (town < 16) return;
  const occ = new Uint8Array(N * N);            // 0 free, 1 taken, 2 street
  const cx = i => -T / 2 + (i + 0.5) * C;
  const R = ISLAND.lcCell / C;
  // not town land, or the tile edge: taken
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const l = t.lc[Math.floor(j / R) * LN + Math.floor(i / R)];
    const x = cx(i), z = cx(j);
    if (l !== LC.town || Math.abs(x) > T / 2 - F.edge || Math.abs(z) > T / 2 - F.edge) occ[j * N + i] = 1;
  }
  const seg = (xa, za, xb, zb, x, z) => { const ex = xb - xa, ez = zb - za, l2 = ex * ex + ez * ez || 1e-9;
    const u = Math.max(0, Math.min(1, ((x - xa) * ex + (z - za) * ez) / l2)); return Math.hypot(xa + ex * u - x, za + ez * u - z); };
  const stroke = (p, half, val) => {
    for (let k = 2; k < p.length; k += 2) {
      const xa = p[k - 2], za = p[k - 1], xb = p[k], zb = p[k + 1];
      const i0 = Math.max(0, Math.floor((Math.min(xa, xb) - half + T / 2) / C)), i1 = Math.min(N - 1, Math.floor((Math.max(xa, xb) + half + T / 2) / C));
      const j0 = Math.max(0, Math.floor((Math.min(za, zb) - half + T / 2) / C)), j1 = Math.min(N - 1, Math.floor((Math.max(za, zb) + half + T / 2) / C));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++)
        if (seg(xa, za, xb, zb, cx(i), cx(j)) < half) { const c = j * N + i; if (occ[c] < val) occ[c] = val; }
    }
  };
  const poly = (p, grow) => {          // p flat local ring; grow: also cells within grow of an edge
    let a = 1e9, b = -1e9, c = 1e9, d = -1e9;
    for (let k = 0; k < p.length; k += 2) { a = Math.min(a, p[k]); b = Math.max(b, p[k]); c = Math.min(c, p[k + 1]); d = Math.max(d, p[k + 1]); }
    const i0 = Math.max(0, Math.floor((a - grow + T / 2) / C)), i1 = Math.min(N - 1, Math.floor((b + grow + T / 2) / C));
    const j0 = Math.max(0, Math.floor((c - grow + T / 2) / C)), j1 = Math.min(N - 1, Math.floor((d + grow + T / 2) / C));
    for (let j = j0; j <= j1; j++) { const z = cx(j);
      for (let i = i0; i <= i1; i++) { const x = cx(i), cc = j * N + i; if (occ[cc]) continue;
        let ins = false, near = false;
        for (let k = 0, n = p.length, l = n - 2; k < n; l = k, k += 2) {
          const xa = p[l], za = p[l + 1], xb = p[k], zb = p[k + 1];
          if ((za > z) !== (zb > z) && x < (xb - xa) * (z - za) / (zb - za) + xa) ins = !ins;
          if (!near && grow > 0 && seg(xa, za, xb, zb, x, z) < grow) near = true;
        }
        if (ins || near) occ[cc] = 1; } }
  };
  yield;
  // exact outlines, checked for every candidate (the raster alone lets corners touch)
  const obs = new Obstacles(32);
  const streets = []; let nr = 0;
  for (const r of t.roads) {
    if (++nr % 150 === 0) yield;
    if (r.flags & 2) continue;                 // tunnel
    const hw = HIGHWAY_TYPES[r.hw], W = ISLAND_LOOK.roadWidth[hw] ?? 4;
    const w = r.lanes ? Math.max(W, Math.min(30, r.lanes * 3.3)) : W;
    if (PATHS.has(hw)) { stroke(r.pts, F.pathHalf, 1); obs.line(r.pts, F.pathHalf); continue; }
    stroke(r.pts, w / 2 + F.kerb, (r.flags & 1) ? 1 : 2);   // a bridge is no street front
    obs.line(r.pts, w / 2 + F.exactKerb);
    if (!(r.flags & 1)) streets.push(r.pts);
  }
  for (const r of t.rails) if (!(r.flags & 2)) { stroke(r.pts, F.railHalf, 1); obs.line(r.pts, F.railHalf - 1); }
  for (const a of t.aero) { poly(a.pts, 4); if (a.pts.length >= 6) obs.ring(a.pts, 2); }
  yield;
  let nb = 0;
  for (const b of t.buildings) { poly(b.pts, F.buildingGap); if (b.pts.length >= 6) obs.ring(b.pts, F.exactGap); if (++nb % 200 === 0) yield; }
  yield;
  // distance to the nearest street, breadth first (cells)
  const dist = new Int32Array(N * N).fill(1 << 30), q = new Int32Array(N * N); let h = 0, e = 0;
  for (let c = 0; c < occ.length; c++) if (occ[c] === 2) { dist[c] = 0; q[e++] = c; }
  while (h < e) { const c = q[h++], i = c % N, j = (c - i) / N;
    if (i > 0 && dist[c - 1] > dist[c] + 1) { dist[c - 1] = dist[c] + 1; q[e++] = c - 1; }
    if (i < N - 1 && dist[c + 1] > dist[c] + 1) { dist[c + 1] = dist[c] + 1; q[e++] = c + 1; }
    if (j > 0 && dist[c - N] > dist[c] + 1) { dist[c - N] = dist[c] + 1; q[e++] = c - N; }
    if (j < N - 1 && dist[c + N] > dist[c] + 1) { dist[c + N] = dist[c] + 1; q[e++] = c + N; } }
  // street direction: nearest street segment, from a 64 m grid
  const G = 64, grid = new Map();
  for (const p of streets) for (let k = 2; k < p.length; k += 2) {
    const key = Math.floor((p[k - 2] + p[k]) / 2 / G) + ',' + Math.floor((p[k - 1] + p[k + 1]) / 2 / G);
    if (!grid.has(key)) grid.set(key, []); grid.get(key).push([p[k - 2], p[k - 1], p[k], p[k + 1]]); }
  const dirAt = (x, z) => { let best = 1e9, d = [1, 0]; const gx = Math.floor(x / G), gz = Math.floor(z / G);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const s of grid.get((gx + a) + ',' + (gz + b)) || []) {
      const v = seg(s[0], s[1], s[2], s[3], x, z); if (v < best) { best = v; const l = Math.hypot(s[2] - s[0], s[3] - s[1]) || 1; d = [(s[2] - s[0]) / l, (s[3] - s[1]) / l]; } }
    return d; };
  const maxD = F.maxDepth / C, cand = [];
  for (let c = 0; c < occ.length; c++) if (occ[c] === 0 && dist[c] <= maxD) cand.push(c);
  cand.sort((a, b) => dist[a] - dist[b] || a - b);
  yield;
  const free = (x, z) => { const i = Math.floor((x + T / 2) / C), j = Math.floor((z + T / 2) / C);
    return i >= 0 && j >= 0 && i < N && j < N && occ[j * N + i] === 0; };
  const sx = Math.round(t.cx), sz = Math.round(t.cz);
  let nc = 0;
  for (const c of cand) {
    if (++nc % 400 === 0) yield;
    if (occ[c] !== 0) continue;
    const i = c % N, j = (c - i) / N, x0 = cx(i), z0 = cx(j);
    const [ux, uz] = dirAt(x0, z0), vx = -uz, vz = ux;
    // which way is away from the street
    const nx = x0 + vx * C, nz = z0 + vz * C, ni = Math.floor((nx + T / 2) / C), nj = Math.floor((nz + T / 2) / C);
    const away = ni >= 0 && nj >= 0 && ni < N && nj < N && dist[nj * N + ni] >= dist[c] ? 1 : -1;
    for (const [w, d] of F.sizes) {
      const W = w * (0.9 + 0.2 * hash(sx + i, sz + j, 1)), D = d * (0.9 + 0.2 * hash(sx + i, sz + j, 2));
      const mx = x0 + vx * away * (D / 2 - C / 2), mz = z0 + vz * away * (D / 2 - C / 2);
      let ok = true;
      for (let a = -W / 2; a <= W / 2 + 1e-6 && ok; a += C / 2) for (let b = -D / 2; b <= D / 2 + 1e-6; b += C / 2)
        if (!free(mx + ux * a + vx * b, mz + uz * a + vz * b)) { ok = false; break; }
      if (!ok) continue;
      const pts = new Float32Array(8);
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b], k) => { pts[k * 2] = mx + ux * a * W / 2 + vx * b * D / 2; pts[k * 2 + 1] = mz + uz * a * W / 2 + vz * b * D / 2; });
      if (!obs.clear(pts)) continue;
      const r = hash(sx + i, sz + j, 3);
      const levels = W * D > F.tallArea && r > 1 - F.tallShare ? F.tall[0] + Math.floor(hash(sx + i, sz + j, 4) * (F.tall[1] - F.tall[0] + 1))
        : F.levels[0] + Math.floor(r * (F.levels[1] - F.levels[0] + 1));
      t.fill.push({ type: APT, levels, height: 0, pts, fill: true });
      poly(pts, F.between); obs.ring(pts, F.exactGap);
      break;
    }
  }
}
