// Exact checks for an added block's footprint (src/islandFill.js,
// tools/build-fill.mjs): the raster they place on is coarse, so every
// candidate is checked against the real outlines before it is kept.
// Footprints and outlines are flat [x0,z0, x1,z1, ...] rings.

export function pointInRing(p, x, z){
  let c = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
  }
  return c;
}
// even-odd over an outer ring and its holes
export function pointInRings(rings, x, z){ let c = false; for (const r of rings) if (pointInRing(r, x, z)) c = !c; return c; }
export function segDist(x, z, xa, za, xb, zb){
  const ex = xb - xa, ez = zb - za, l2 = ex * ex + ez * ez || 1e-9;
  const t = Math.max(0, Math.min(1, ((x - xa) * ex + (z - za) * ez) / l2));
  return Math.hypot(xa + ex * t - x, za + ez * t - z);
}
function cross(ax, az, bx, bz, cx, cz){ return (bx - ax) * (cz - az) - (bz - az) * (cx - ax); }
function segsCross(a, b, c, d, e, f, g, h){
  const d1 = cross(e, f, g, h, a, b), d2 = cross(e, f, g, h, c, d), d3 = cross(a, b, c, d, e, f), d4 = cross(a, b, c, d, g, h);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
export function segSegDist(a, b, c, d, e, f, g, h){
  if (segsCross(a, b, c, d, e, f, g, h)) return 0;
  return Math.min(segDist(a, b, e, f, g, h), segDist(c, d, e, f, g, h), segDist(e, f, a, b, c, d), segDist(g, h, a, b, c, d));
}
// smallest distance between two rings (0 when they overlap)
export function ringDist(p, q){
  for (let k = 0; k < p.length; k += 2) if (pointInRing(q, p[k], p[k + 1])) return 0;
  for (let k = 0; k < q.length; k += 2) if (pointInRing(p, q[k], q[k + 1])) return 0;
  let m = 1e9;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2)
    for (let k = 0, l = q.length - 2; k < q.length; l = k, k += 2) {
      m = Math.min(m, segSegDist(p[j], p[j + 1], p[i], p[i + 1], q[l], q[l + 1], q[k], q[k + 1]));
      if (m === 0) return 0;
    }
  return m;
}
// distance from a ring to a polyline segment (0 when the segment runs into it)
export function ringSegDist(p, xa, za, xb, zb){
  if (pointInRing(p, xa, za) || pointInRing(p, xb, zb)) return 0;
  let m = 1e9;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) m = Math.min(m, segSegDist(p[j], p[j + 1], p[i], p[i + 1], xa, za, xb, zb));
  return m;
}
export function ringBox(p){
  let a = 1e9, b = -1e9, c = 1e9, d = -1e9;
  for (let k = 0; k < p.length; k += 2) { a = Math.min(a, p[k]); b = Math.max(b, p[k]); c = Math.min(c, p[k + 1]); d = Math.max(d, p[k + 1]); }
  return [a, b, c, d];
}

// A grid of obstacles: rings that must stay `gap` away, segments that must stay
// `half` away (a road's half width plus the kerb), areas (outer ring + holes)
// that no footprint point may fall in.
export class Obstacles {
  constructor(cell = 32){ this.G = cell; this.g = new Map(); }
  _add(o, box){
    const G = this.G;
    for (let a = Math.floor(box[0] / G); a <= Math.floor(box[1] / G); a++)
      for (let b = Math.floor(box[2] / G); b <= Math.floor(box[3] / G); b++) {
        const k = a * 100003 + b; let l = this.g.get(k); if (!l) this.g.set(k, l = []); l.push(o);
      }
  }
  ring(p, gap){ const box = ringBox(p); this._add({ t: 0, p, gap, box }, [box[0] - gap, box[1] + gap, box[2] - gap, box[3] + gap]); }
  line(pts, half){
    for (let k = 2; k < pts.length; k += 2) {
      const s = [pts[k - 2], pts[k - 1], pts[k], pts[k + 1]];
      const box = [Math.min(s[0], s[2]) - half, Math.max(s[0], s[2]) + half, Math.min(s[1], s[3]) - half, Math.max(s[1], s[3]) + half];
      this._add({ t: 1, s, half, box }, box);
    }
  }
  area(rings){ const box = ringBox(rings[0]); this._add({ t: 2, rings, box }, box); }
  // is the footprint p clear of everything?
  clear(p){
    const box = ringBox(p), G = this.G, seen = new Set();
    // points of the footprint at most 1 m apart (for the areas)
    let pts = null;
    for (let a = Math.floor(box[0] / G); a <= Math.floor(box[1] / G); a++)
      for (let b = Math.floor(box[2] / G); b <= Math.floor(box[3] / G); b++)
        for (const o of this.g.get(a * 100003 + b) || []) {
          if (seen.has(o)) continue; seen.add(o);
          if (o.t === 0) {
            const g = o.gap;
            if (o.box[0] - g > box[1] || box[0] > o.box[1] + g || o.box[2] - g > box[3] || box[2] > o.box[3] + g) continue;
            if (ringDist(p, o.p) < g) return false;
          } else if (o.t === 1) {
            if (o.box[0] > box[1] || box[0] > o.box[1] || o.box[2] > box[3] || box[2] > o.box[3]) continue;
            if (ringSegDist(p, o.s[0], o.s[1], o.s[2], o.s[3]) < o.half) return false;
          } else {
            if (o.box[0] > box[1] || box[0] > o.box[1] || o.box[2] > box[3] || box[2] > o.box[3]) continue;
            if (!pts) pts = densify(p);
            for (const [x, z] of pts) if (pointInRings(o.rings, x, z)) return false;
          }
        }
    return true;
  }
}
function densify(p){
  const out = [];
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const L = Math.hypot(p[i] - p[j], p[i + 1] - p[j + 1]), n = Math.max(1, Math.ceil(L));
    for (let s = 0; s < n; s++) out.push([p[j] + (p[i] - p[j]) * s / n, p[j + 1] + (p[i + 1] - p[j + 1]) * s / n]);
  }
  let cx = 0, cz = 0; for (let k = 0; k < p.length; k += 2) { cx += p[k]; cz += p[k + 1]; }
  out.push([cx / (p.length / 2), cz / (p.length / 2)]);
  return out;
}
