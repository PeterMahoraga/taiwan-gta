import { HIGHWAY_TYPES } from './chunkbin.js';
import { ISLAND, ISLAND_LOOK } from './config/island.js';
import { ISLAND_STREET } from './config/islandStreet.js';
// The street network of one island tile (src/islandData.js), shared by the
// island traffic (src/islandTraffic.js), the pedestrians and the sidewalks and
// crosswalks src/island.js draws.
//
// The tile roads are OSM ways, simplified and clipped at the tile border, so a
// junction is not always a shared vertex. Here every road a car may use is cut
// into runs outside the excluded areas (the hand-built city, airports), and
// junctions are found three ways: two roads crossing, a road ending on (or
// within snap m of) another road, and a vertex shared by two roads. Junction
// points closer than merge m become one node. Heights: a bridge is only joined
// to a road at about its own height.
//
// Result (tile-local metres): { lines, nodes }
//   line: { r, type, w, oneway, link, bridge, pts (Float64Array x,z), cum,
//           len, dk (deck heights or null), cuts: [{ s, n }] from 0 to len }
//   node: { x, z, arms, border, w (widest road there) }
// A node at the tile border is where the road goes on in the next tile.

const T = ISLAND.tile, HALF = T / 2;
export const CAR_TYPES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street']);

export function islandRoadWidth(r){
  const W = ISLAND_LOOK.roadWidth[HIGHWAY_TYPES[r.hw]] ?? 4;
  return r.lanes ? Math.max(W, Math.min(30, r.lanes * 3.3)) : W;
}
export function cumOf(p){
  const n = p.length / 2, c = new Float64Array(n);
  for (let k = 1; k < n; k++) c[k] = c[k - 1] + Math.hypot(p[k * 2] - p[k * 2 - 2], p[k * 2 + 1] - p[k * 2 - 1]);
  return c;
}
// point and unit direction at distance s along p (cum from cumOf)
export function along(p, cum, s, out = {}){
  const n = cum.length; let k = 0;
  if (s <= 0) k = 0; else if (s >= cum[n - 1]) k = n - 2;
  else { let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; } k = lo; }
  const ax = p[k * 2], az = p[k * 2 + 1], bx = p[k * 2 + 2], bz = p[k * 2 + 3], L = cum[k + 1] - cum[k] || 1e-9;
  const f = Math.max(0, Math.min(1, (s - cum[k]) / L));
  out.x = ax + (bx - ax) * f; out.z = az + (bz - az) * f; out.dx = (bx - ax) / L; out.dz = (bz - az) / L; out.k = k; out.f = f;
  return out;
}
// the part of p between s0 and s1 (with the points in between)
export function subLine(p, cum, s0, s1){
  const a = along(p, cum, s0), b = along(p, cum, s1), o = [a.x, a.z];
  for (let k = a.k + 1; k <= b.k; k++) if (cum[k] > s0 + 0.05 && cum[k] < s1 - 0.05) o.push(p[k * 2], p[k * 2 + 1]);
  o.push(b.x, b.z);
  return new Float64Array(o);
}

// ex(x, z) and deckSkip(x, z) take tile-local metres; g(x, z) is the ground there
export function tileNet(t, ex, deckSkip, g){
  const S = ISLAND_STREET;
  const lines = [];
  for (const r of t.roads) {
    if (r.flags & 2) continue;
    const type = HIGHWAY_TYPES[r.hw]; if (!CAR_TYPES.has(type)) continue;
    const bridge = !!(r.flags & 1) && !!r.deck, w = islandRoadWidth(r), P = r.pts, n = P.length / 2;
    let cur = null, cd = null;
    const flush = () => { if (cur && cur.length >= 4) { const pts = new Float64Array(cur), cum = cumOf(pts);
      if (cum[cum.length - 1] > 1) lines.push({ r, type, w, oneway: !!(r.flags & 4), link: !!(r.flags & 8), bridge, pts, cum, len: cum[cum.length - 1], dk: cd && new Float32Array(cd), cuts: [] }); }
      cur = null; cd = null; };
    for (let k = 0; k < n; k++) {
      const x = P[k * 2], z = P[k * 2 + 1];
      if (ex(x, z) || (bridge && deckSkip(x, z))) { flush(); continue; }
      if (!cur) { cur = []; cd = bridge ? [] : null; }
      cur.push(x, z); if (bridge) cd.push(r.deck[k]);
    }
    flush();
  }
  // height of a line at segment k, fraction f
  const yOf = (L, k, f) => {
    const x = L.pts[k * 2] + (L.pts[k * 2 + 2] - L.pts[k * 2]) * f, z = L.pts[k * 2 + 1] + (L.pts[k * 2 + 3] - L.pts[k * 2 + 1]) * f, gy = g(x, z);
    if (!L.dk) return gy;
    return Math.max(gy, L.dk[k] + (L.dk[k + 1] - L.dk[k]) * f);
  };
  // segment grid
  const C = S.grid, NC = Math.ceil(T / C) + 2, cells = new Map();
  const cell = (x, z) => (Math.floor((x + HALF) / C) + 1) * 4096 + (Math.floor((z + HALF) / C) + 1);
  for (let li = 0; li < lines.length; li++) {
    const p = lines[li].pts, n = p.length / 2;
    for (let k = 0; k < n - 1; k++) {
      const x0 = Math.min(p[k * 2], p[k * 2 + 2]) - S.snap, x1 = Math.max(p[k * 2], p[k * 2 + 2]) + S.snap;
      const z0 = Math.min(p[k * 2 + 1], p[k * 2 + 3]) - S.snap, z1 = Math.max(p[k * 2 + 1], p[k * 2 + 3]) + S.snap;
      const i0 = Math.floor((x0 + HALF) / C) + 1, i1 = Math.floor((x1 + HALF) / C) + 1, j0 = Math.floor((z0 + HALF) / C) + 1, j1 = Math.floor((z1 + HALF) / C) + 1;
      for (let i = Math.max(0, i0); i <= Math.min(NC, i1); i++) for (let j = Math.max(0, j0); j <= Math.min(NC, j1); j++) {
        const key = i * 4096 + j; let a = cells.get(key); if (!a) cells.set(key, a = []); a.push(li, k);
      }
    }
  }
  const pts = [];   // junction points { x, z, refs: [li, s] flat }
  const addPt = (x, z, li, si, lj, sj) => pts.push({ x, z, refs: lj < 0 ? [li, si] : [li, si, lj, sj] });
  // crossings
  for (const [key, a] of cells) {
    for (let u = 0; u < a.length; u += 2) for (let v = u + 2; v < a.length; v += 2) {
      const li = a[u], lj = a[v]; if (li === lj) continue;
      const A = lines[li], B = lines[lj], k = a[u + 1], m = a[v + 1];
      const p = A.pts, q = B.pts;
      const ax = p[k * 2], az = p[k * 2 + 1], rx = p[k * 2 + 2] - ax, rz = p[k * 2 + 3] - az;
      const bx = q[m * 2], bz = q[m * 2 + 1], sx = q[m * 2 + 2] - bx, sz = q[m * 2 + 3] - bz;
      const den = rx * sz - rz * sx; if (Math.abs(den) < 1e-9) continue;
      const tt = ((bx - ax) * sz - (bz - az) * sx) / den, uu = ((bx - ax) * rz - (bz - az) * rx) / den;
      if (tt < -1e-6 || tt > 1 + 1e-6 || uu < -1e-6 || uu > 1 + 1e-6) continue;
      const x = ax + rx * tt, z = az + rz * tt;
      if (cell(x, z) !== key) continue;   // counted once, in the cell that holds it
      if (Math.abs(yOf(A, k, tt) - yOf(B, m, uu)) > S.climb) continue;
      addPt(x, z, li, A.cum[k] + (A.cum[k + 1] - A.cum[k]) * tt, lj, B.cum[m] + (B.cum[m + 1] - B.cum[m]) * uu);
    }
  }
  // ends on or near another road, and shared vertices
  const onBorder = (x, z) => Math.abs(x) > HALF - 0.3 || Math.abs(z) > HALF - 0.3;
  const nearest = (x, z, li, y, R) => {
    const a = cells.get(cell(x, z)); if (!a) return null; let best = null, bd = R * R;
    for (let u = 0; u < a.length; u += 2) {
      const lj = a[u]; if (lj === li) continue;
      const B = lines[lj], q = B.pts, m = a[u + 1];
      const bx = q[m * 2], bz = q[m * 2 + 1], sx = q[m * 2 + 2] - bx, sz = q[m * 2 + 3] - bz, l2 = sx * sx + sz * sz || 1e-9;
      const f = Math.max(0, Math.min(1, ((x - bx) * sx + (z - bz) * sz) / l2)), px = bx + sx * f, pz = bz + sz * f, d2 = (px - x) ** 2 + (pz - z) ** 2;
      if (d2 < bd && Math.abs(yOf(B, m, f) - y) <= S.climb) { bd = d2; best = { lj, x: px, z: pz, s: B.cum[m] + (B.cum[m + 1] - B.cum[m]) * f }; }
    }
    return best;
  };
  for (let li = 0; li < lines.length; li++) {
    const A = lines[li], p = A.pts, n = p.length / 2;
    for (let k = 0; k < n; k++) {
      const end = k === 0 || k === n - 1, x = p[k * 2], z = p[k * 2 + 1];
      if (end && onBorder(x, z)) continue;
      const y = yOf(A, Math.min(k, n - 2), k === n - 1 ? 1 : 0);
      const hit = nearest(x, z, li, y, end ? S.snap : 0.25);
      if (hit) addPt((x + hit.x) / 2, (z + hit.z) / 2, li, A.cum[k], hit.lj, hit.s);
    }
  }
  // merge junction points into nodes
  const nodes = [], grid = new Map(), M = S.merge;
  const gk = (x, z) => Math.floor(x / M) * 65536 + Math.floor(z / M);
  const nodeAt = (x, z) => {
    const i = Math.floor(x / M), j = Math.floor(z / M);
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) {
      const l = grid.get(a * 65536 + b); if (!l) continue;
      for (const ni of l) if (Math.hypot(nodes[ni].x - x, nodes[ni].z - z) < M) return ni;
    }
    const ni = nodes.length; nodes.push({ x, z, arms: 0, border: false, w: 0, ends: 0 });
    const kk = gk(x, z); let l = grid.get(kk); if (!l) grid.set(kk, l = []); l.push(ni);
    return ni;
  };
  for (const P of pts) {
    const ni = nodeAt(P.x, P.z);
    for (let u = 0; u < P.refs.length; u += 2) {
      const L = lines[P.refs[u]], s = P.refs[u + 1];
      if (!L.cuts.some(c => c.n === ni || Math.abs(c.s - s) < 0.5)) L.cuts.push({ s, n: ni });
    }
  }
  // line ends that are not junctions: the border (goes on next door) or a dead end
  for (const L of lines) {
    for (const s of [0, L.len]) {
      if (L.cuts.some(c => Math.abs(c.s - s) < 0.5)) continue;
      const a = along(L.pts, L.cum, s), ni = nodes.length;
      nodes.push({ x: a.x, z: a.z, arms: 0, border: onBorder(a.x, a.z), w: 0, ends: 0 });
      L.cuts.push({ s, n: ni });
    }
    L.cuts.sort((a, b) => a.s - b.s);
    // snap the first and last cut onto the ends
    if (L.cuts[0].s < 0.5) L.cuts[0].s = 0;
    const last = L.cuts[L.cuts.length - 1]; if (L.len - last.s < 0.5) last.s = L.len;
    for (const c of L.cuts) { const N = nodes[c.n]; N.arms += (c.s > 0.5 ? 1 : 0) + (c.s < L.len - 0.5 ? 1 : 0); N.w = Math.max(N.w, L.w); }
  }
  return { lines, nodes };
}

// Sidewalks and crosswalks of a tile from its net (tileNet): both sides of
// town streets, cut back at every junction of 3+ arms so they stop short of
// the crossing road, with a zebra crossing across the street in that gap.
// lcAt(x, z) gives the land-cover name at a tile-local point.
// Result: { walks: [{ pts (local), side }], zebras: [{ x, z, dx, dz, w }] }
export function sidewalks(net, lcAt, blocked = () => false){
  const S = ISLAND_STREET, SW = S.sidewalk, Z = S.zebra, walks = [], zebras = [];
  // a sidewalk point is dropped where the paving would lie on another road
  // (a carriageway beside it, a slip road, the far side of a junction)
  const onRoad = roadTest(net.lines.filter(r => !r.bridge && !r.tunnel), SW.width / 2 + 0.1);
  const clear = (x, z) => blocked(x, z) || onRoad(x, z);
  // a zebra is drawn only where all of it lies on its own street: not out in
  // the middle of a wide junction, over a carriageway beside it or over
  // another zebra (dual carriageways give a junction several nodes)
  const other = roadTest(net.lines.filter(r => !r.bridge && !r.tunnel).map(r => ({ pts: r.pts, w: r.w, id: net.lines.indexOf(r) })), 0);
  const zebraOk = (L, a) => {
    const nx = -a.dz, nz = a.dx, hd = Z.depth / 2 - 0.1, hw = L.w / 2 - 0.4, id = net.lines.indexOf(L);
    for (const [u, v] of [[0, 0], [-hd, 0], [hd, 0], [-hd, -hw], [-hd, hw], [hd, -hw], [hd, hw]])
      if (other(a.x + a.dx * u + nx * v, a.z + a.dz * u + nz * v, id)) return false;
    for (const q of zebras) if (Math.hypot(q.x - a.x, q.z - a.z) < Math.max(Z.depth + 1, (q.w + L.w) / 4)) return false;
    return true;
  };
  for (const L of net.lines) {
    if (L.w < SW.minWidth || L.bridge || L.link || L.type === 'motorway' || L.type === 'trunk') continue;
    const m = along(L.pts, L.cum, L.len / 2), lc = lcAt(m.x, m.z);
    if (lc !== 'town' && lc !== 'industrial') continue;
    const cut = [];
    for (const c of L.cuts) {
      const N = net.nodes[c.n]; if (N.arms < 3) continue;
      const box = N.w / 2, R = box + Z.depth + 0.5;
      cut.push([c.s - R, c.s + R]);
      if (L.w >= Z.minWidth) for (const dir of [-1, 1]) {
        const s = c.s + dir * (box + Z.depth / 2 + 0.2); if (s < 1 || s > L.len - 1) continue;
        const a = along(L.pts, L.cum, s); if (zebraOk(L, a)) zebras.push({ x: a.x, z: a.z, dx: a.dx, dz: a.dz, w: L.w });
      }
    }
    cut.sort((a, b) => a[0] - b[0]);
    let s = 0; const pieces = [];
    for (const [a, b] of cut) { if (a - s > 4) pieces.push([s, a]); s = Math.max(s, b); }
    if (L.len - s > 4) pieces.push([s, L.len]);
    const off = L.w / 2 + SW.gap + SW.width / 2;
    for (const [a, b] of pieces) {
      const c = subLine(L.pts, L.cum, a, b);
      for (const side of [-1, 1]) for (const q of freeRuns(offsetPts(c, side * off), clear)) walks.push({ pts: q, side });
    }
  }
  return { walks, zebras };
}
// a polyline moved d to its right (x/z, z south): same rule as src/island.js offsetLine
export function offsetPts(pts, d){
  const n = pts.length / 2, out = new Float64Array(n * 2);
  for (let k = 0; k < n; k++) {
    const a = Math.max(0, k - 1), c = Math.min(n - 1, k + 1);
    let dx = pts[c * 2] - pts[a * 2], dz = pts[c * 2 + 1] - pts[a * 2 + 1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    out[k * 2] = pts[k * 2] + dz * d; out[k * 2 + 1] = pts[k * 2 + 1] - dx * d;
  }
  return out;
}

// the parts of a polyline outside blocked(x, z) (a building standing on the
// sidewalk), checked every 2 m; parts shorter than 4 m are dropped
export function freeRuns(pts, blocked, minLen = 4){
  const out = []; let cur = null, len = 0, lx = 0, lz = 0;
  const flush = () => { if (cur && len >= minLen) out.push(new Float64Array(cur)); cur = null; len = 0; };
  const add = (x, z) => { if (cur) len += Math.hypot(x - lx, z - lz); else cur = []; cur.push(x, z); lx = x; lz = z; };
  const n = pts.length / 2;
  for (let k = 0; k < n - 1; k++) {
    const ax = pts[k * 2], az = pts[k * 2 + 1], bx = pts[k * 2 + 2], bz = pts[k * 2 + 3], m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 2));
    for (let i = k ? 1 : 0; i <= m; i++) {
      const x = ax + (bx - ax) * i / m, z = az + (bz - az) * i / m, free = !blocked(x, z);
      if (!free) { flush(); continue; }
      // a point is kept where the run starts, at the line's own corners and at the end
      if (!cur || i === m) add(x, z);
      else { const nx = ax + (bx - ax) * (i + 1) / m, nz = az + (bz - az) * (i + 1) / m; if (blocked(nx, nz)) add(x, z); }
    }
  }
  flush();
  return out;
}
// true where (x, z) is within r.w/2 + pad of one of the lines (tile-local metres)
// (each line may carry an id; test(x, z, skip) ignores the lines with id === skip)
export function roadTest(lines, pad){
  const C = 24, grid = new Map();
  for (const r of lines) { const p = r.pts, h = r.w / 2 + pad, id = r.id;
    for (let k = 0; k + 3 < p.length; k += 2) {
      const ax = p[k], az = p[k + 1], bx = p[k + 2], bz = p[k + 3], sg = { ax, az, bx, bz, h, id };
      const x0 = Math.min(ax, bx) - h, x1 = Math.max(ax, bx) + h, z0 = Math.min(az, bz) - h, z1 = Math.max(az, bz) + h;
      for (let i = Math.floor(x0 / C); i <= Math.floor(x1 / C); i++) for (let j = Math.floor(z0 / C); j <= Math.floor(z1 / C); j++) {
        const key = i * 65536 + j; let a = grid.get(key); if (!a) grid.set(key, a = []); a.push(sg); }
    } }
  return (x, z, skip) => {
    const a = grid.get(Math.floor(x / C) * 65536 + Math.floor(z / C)); if (!a) return false;
    for (const g of a) {
      if (skip !== undefined && g.id === skip) continue;
      const dx = g.bx - g.ax, dz = g.bz - g.az, L2 = dx * dx + dz * dz;
      const t = L2 ? Math.max(0, Math.min(1, ((x - g.ax) * dx + (z - g.az) * dz) / L2)) : 0;
      const ex = g.ax + dx * t - x, ez = g.az + dz * t - z;
      if (ex * ex + ez * ez < g.h * g.h) return true;
    }
    return false;
  };
}
// true inside a junction box (nodes with 3+ arms), grown by pad
export function junctionTest(net, pad){
  const C = 32, grid = new Map();
  for (const N of net.nodes) { if (N.arms < 3) continue; const r = N.w / 2 + pad, c = { x: N.x, z: N.z, r2: r * r };
    for (let i = Math.floor((N.x - r) / C); i <= Math.floor((N.x + r) / C); i++) for (let j = Math.floor((N.z - r) / C); j <= Math.floor((N.z + r) / C); j++) {
      const k = i * 65536 + j; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(c); } }
  return (x, z) => { const a = grid.get(Math.floor(x / C) * 65536 + Math.floor(z / C)); if (!a) return false;
    for (const c of a) if ((x - c.x) ** 2 + (z - c.z) ** 2 < c.r2) return true; return false; };
}
// blocked(x, z) for the building outlines of a tile (tile-local metres)
export function buildingTest(buildings, pad = 0.3){
  const C = 32, grid = new Map();
  const list = buildings.map(b => { const p = b.pts; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let k = 0; k < p.length; k += 2) { x0 = Math.min(x0, p[k]); x1 = Math.max(x1, p[k]); z0 = Math.min(z0, p[k + 1]); z1 = Math.max(z1, p[k + 1]); }
    return { p, x0: x0 - pad, x1: x1 + pad, z0: z0 - pad, z1: z1 + pad }; });
  for (const b of list) for (let i = Math.floor(b.x0 / C); i <= Math.floor(b.x1 / C); i++) for (let j = Math.floor(b.z0 / C); j <= Math.floor(b.z1 / C); j++) {
    const k = i * 65536 + j; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(b); }
  return (x, z) => {
    const a = grid.get(Math.floor(x / C) * 65536 + Math.floor(z / C)); if (!a) return false;
    for (const b of a) {
      if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
      const p = b.p; let c = false;
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) { const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
        if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c; }
      if (c) return true;
    }
    return false;
  };
}
