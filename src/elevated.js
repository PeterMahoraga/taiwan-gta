import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { roadTexture, concreteTexture } from './textures.js';
import { pbrOptions } from './pbr.js';
import { cumLengths, pointAt } from './streets.js';
import { ELEVATED } from './config/elevated.js';
// Everything above street level that you can drive or walk on, from OSM
// (network.json, made by tools/build-streets.mjs):
//  - elevated roads and their ramps (bridge=yes, drivable): deck, box girder,
//    parapets, piers
//  - pedestrian bridges: overpasses reached by stairs (kind 'overpass'),
//    bridges between buildings ('skybridge'), small bridges over ditches ('low')
//  - stairs up to the overpasses (steps ways with h[], stairs=1)
// Physics: one trimesh with the deck and stair surfaces, the parapets and
// the stair sides. A parapet is left out wherever the ground just outside
// it is another surface at about the same height (a ramp joining the main
// deck, a stair landing next to an overpass, a ground road beside the start
// of a ramp), so you can drive or walk from one to the other.
const C = ELEVATED;
// a deck edge that is at most this much above or below the surface next to it
// is crossed (no parapet, no narrowing); more than this and the two decks are
// kept apart with a parapet between them
const stepTol = d => d.kind === 'road' ? C.stepRoad : C.stepWalk;

// ---- surfaces (for the parapet gaps) ----------------------------------------
// A strip: segment a->b, half width hw (or hl on the left and hr on the right,
// left = the side of the normal (-dz, dx)), height ya at a and yb at b.
const halfAt = (s, x, z) => { // signed distance test: is (x,z) on strip s? returns t or -1
  const dx = s.bx - s.ax, dz = s.bz - s.az, L = dx * dx + dz * dz || 1;
  const t = ((x - s.ax) * dx + (z - s.az) * dz) / L;
  if(t < -0.02 || t > 1.02) return -1;
  const tc = Math.min(1, Math.max(0, t));
  const lat = ((x - s.ax) * -dz + (z - s.az) * dx) / Math.sqrt(L);
  const lim = lat >= 0 ? (s.hl ?? s.hw) : (s.hr ?? s.hw);
  return Math.hypot(x - s.ax - dx * tc, z - s.az - dz * tc) > lim ? -1 : tc;
};
class StripIndex{
  constructor(){ this.cell = 16; this.grid = new Map(); this.list = []; }
  add(s){
    this.list.push(s);
    const w = Math.max(s.hw ?? 0, s.hl ?? 0, s.hr ?? 0);
    const minX = Math.min(s.ax, s.bx) - w, maxX = Math.max(s.ax, s.bx) + w;
    const minZ = Math.min(s.az, s.bz) - w, maxZ = Math.max(s.az, s.bz) + w;
    for(let i = Math.floor(minX / this.cell); i <= Math.floor(maxX / this.cell); i++)
      for(let j = Math.floor(minZ / this.cell); j <= Math.floor(maxZ / this.cell); j++){
        const k = i + ',' + j; if(!this.grid.has(k)) this.grid.set(k, []); this.grid.get(k).push(s);
      }
  }
  at(x, z){ return this.grid.get(Math.floor(x / this.cell) + ',' + Math.floor(z / this.cell)) ?? []; }
  // true if (x,z) lies on a strip other than `owner` at about height y
  covered(x, z, y, owner, tol = C.joinHeight){
    for(const s of this.at(x, z)){
      if(s.owner === owner) continue;
      const t = halfAt(s, x, z); if(t < 0) continue;
      if(Math.abs(s.ya + (s.yb - s.ya) * t - y) <= tol) return true;
    }
    return false;
  }
  // true if (x,z) lies on a street at ground level (a pier must not stand there)
  street(x, z){
    for(const s of this.at(x, z)) if(s.owner.drivable && !s.owner.bridge && halfAt(s, x, z) >= 0) return true;
    return false;
  }
  // true if (x,z) lies on another deck (not a street) lower than y
  deckBelow(x, z, y, owner){
    for(const s of this.at(x, z)){
      if(s.owner === owner || !s.owner.kind) continue;
      const t = halfAt(s, x, z); if(t < 0) continue;
      if(Math.max(s.ya, s.yb) > C.minColliderH && s.ya + (s.yb - s.ya) * t < y) return true;
    }
    return false;
  }
}
// Decks over the street (for the street props: a lamp or tree must not poke
// through a deck). Filled by buildElevated.
const overhead = new StripIndex();
// lowest underside of a deck over (x,z), within `r` metres; Infinity if none
export function deckClearance(x, z, r = 0){
  let best = Infinity;
  const pts = r > 0 ? [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r * 0.7, r * 0.7], [-r * 0.7, r * 0.7], [r * 0.7, -r * 0.7], [-r * 0.7, -r * 0.7]] : [[0, 0]];
  for(const [u, v] of pts) for(const s of overhead.at(x + u, z + v)){
    const t = halfAt(s, x + u, z + v); if(t < 0) continue;
    best = Math.min(best, s.ya + (s.yb - s.ya) * t - s.girder);
  }
  return best;
}
const deckStrips = d => { const out = [];
  for(let i = 1; i < d.P.length; i++) out.push({ owner: d, ax: d.P[i - 1][0], az: d.P[i - 1][1], bx: d.P[i][0], bz: d.P[i][1],
    ya: d.Y[i - 1], yb: d.Y[i], hw: d.hw, hl: (d.HL[i - 1] + d.HL[i]) / 2, hr: (d.HR[i - 1] + d.HR[i]) / 2 });
  return out; };

// ---- geometry helpers -------------------------------------------------------
const geo = (pos, uv, idx) => { const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); const n = g.toNonIndexed(); n.computeVertexNormals(); return n; };
class Collider{
  // tags: what each triangle is (for tools/test-elevated.mjs when it fails)
  constructor(){ this.v = []; this.i = []; this.tags = []; this.tag = ''; }
  quad(a, b, c, d){ const o = this.v.length / 3; this.v.push(...a, ...b, ...c, ...d); this.i.push(o, o + 1, o + 2, o, o + 2, o + 3); this.tags.push(this.tag, this.tag); }
  geometry(g){ const p = g.attributes.position.array, o = this.v.length / 3;
    for(let k = 0; k < p.length; k++) this.v.push(p[k]);
    for(let k = 0; k < p.length / 3; k++) this.i.push(o + k);
    for(let k = 0; k < p.length / 9; k++) this.tags.push(this.tag); }
  out(){ return this.v.length ? { trimesh: { vertices: new Float32Array(this.v), indices: new Uint32Array(this.i) }, elevated: true, tags: this.tags } : null; }
}
// Polyline with heights, extended `e0`/`e1` metres beyond its ends.
function extend(pts, H, e0, e1){
  const P = pts.map(p => [p[0], p[1]]), Y = pts.map((p, i) => H[i] ?? H[H.length - 1]);
  const dir = (a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1; return [dx / L, dz / L]; };
  if(e0 > 0){ const d = dir(P[1], P[0]); P.unshift([P[0][0] + d[0] * e0, P[0][1] + d[1] * e0]); Y.unshift(Y[0]); }
  if(e1 > 0){ const n = P.length, d = dir(P[n - 2], P[n - 1]); P.push([P[n - 1][0] + d[0] * e1, P[n - 1][1] + d[1] * e1]); Y.push(Y[Y.length - 1]); }
  return { P, Y };
}
// mitred normal at vertex i
function normalAt(P, i){
  const q = P[Math.min(i + 1, P.length - 1)], o = P[Math.max(i - 1, 0)];
  let dx = q[0] - o[0], dz = q[1] - o[1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
  return [-dz, dx];
}

// extra vertices so no segment is longer than `step`
function densify(P, Y, step){
  const p = [P[0]], y = [Y[0]];
  for(let i = 1; i < P.length; i++){
    const L = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]), k = Math.max(1, Math.ceil(L / step));
    for(let j = 1; j <= k; j++){ const t = j / k;
      p.push([P[i - 1][0] + (P[i][0] - P[i - 1][0]) * t, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * t]); y.push(Y[i - 1] + (Y[i] - Y[i - 1]) * t); }
  }
  return { P: p, Y: y };
}
// New heights for a deck from height changes fixed at some vertices (off[i],
// null where free): between two fixed stretches that reach each other the
// change is a straight line, elsewhere it fades back to the deck's own
// height at C.levelGrade (3 % extra grade). A ramp end lying on the street
// stays there.
function fadeOffsets(P, Y, off){
  const n = P.length, cum = cumLengths(P), NY = Y.slice();
  const fade = (o, dist) => o * Math.max(0, 1 - dist * C.levelGrade / (Math.abs(o) || 1));
  let prev = -1;
  for(let i = 0; i < n; i++){
    if(off[i] !== null){ prev = i; NY[i] = Y[i] + off[i]; continue; }
    let next = i + 1; while(next < n && off[next] === null) next++;
    const a = prev >= 0 ? fade(off[prev], cum[i] - cum[prev]) : 0, b = next < n ? fade(off[next], cum[next] - cum[i]) : 0;
    if(prev >= 0 && next < n && a && b){ const t = (cum[i] - cum[prev]) / (cum[next] - cum[prev]); NY[i] = Y[i] + off[prev] + (off[next] - off[prev]) * t; }
    else NY[i] = Y[i] + (Math.abs(a) > Math.abs(b) ? a : b);
  }
  for(let i = 0; i < n; i++) if(Y[i] < C.minColliderH) NY[i] = Y[i];
  return NY;
}
// Decks are taken from the highest priority down (main roads before ramps,
// wider before narrower). A vertex of a deck whose cross-section touches an
// earlier deck less than mergeHeight away in height takes that deck's height
// (OSM gives the two roads separate centrelines and only a layer number, so
// where they run into each other their guessed heights disagree); the change
// then fades out along the deck so it has no step. Decks that cross at
// different levels (6.5 m apart) are left alone.
function mergeHeights(decks){
  const done = new StripIndex();
  // height of an earlier deck at (x,z) near y, or null. With `inside` (the
  // half width of the deck asking, for its centre point): a deck lying wholly
  // within the other one's width can only be that road, whatever its guessed
  // height (a ramp leaving the main deck at the split), up to narrowHeight;
  // likewise one whose centreline is too close to split the two apart.
  const heightOn = (x, z, y, inside, out, tight) => {
    for(const s of done.at(x, z)){
      const t = halfAt(s, x, z); if(t < 0) continue;
      const h = s.ya + (s.yb - s.ya) * t, dy = Math.abs(h - y);
      let ok = dy <= C.mergeHeight;
      if(!ok && inside && dy < C.narrowHeight){
        const dx = s.bx - s.ax, dz = s.bz - s.az, L = Math.hypot(dx, dz) || 1, tc = Math.min(1, Math.max(0, t));
        const lat = ((x - s.ax) * -dz + (z - s.az) * dx) / L, lim = lat >= 0 ? s.hl : s.hr;
        const e = Math.hypot(x - s.ax - dx * tc, z - s.az - dz * tc);
        // ... or so close to the other centreline that the two can't be split
        // into two lanes side by side (a motorcycle ramp drawn 2 m from the car ramp)
        ok = e + inside <= lim + C.insideSlack || e < 2 * C.minHalfRoad + C.insideSlack;
        if(ok && tight) tight.push(h);
      }
      if(ok) out.push(h);
    }
  };
  for(const d of [...decks].sort((a, b) => b.prio - a.prio)){
    if(d.kind === 'road'){
      const { P, Y, hw } = d, n = P.length, off = new Array(n).fill(null);
      // heights of the decks under each vertex
      const tight = P.map(() => []);
      const cand = P.map((q, i) => { const [nx, nz] = normalAt(P, i), out = [];
        for(const k of [0, hw / 2, -hw / 2, hw - 0.05, -hw + 0.05]) heightOn(q[0] + nx * k, q[1] + nz * k, Y[i], k === 0 ? hw : 0, out, k === 0 ? tight[i] : null);
        return out; });
      // only where the deck runs into the other one at an end: a run from the
      // first or last vertex, following one surface (each step the height
      // closest to the last, no jump bigger than mergeStep) so it never hops
      // from one deck to another lying next to it at another height. A ramp
      // that still lies on the street (original height under minColliderH)
      // stays there.
      for(const [from, dir] of [[0, 1], [n - 1, -1]]){
        let prev = null;
        for(let i = from; i >= 0 && i < n; i += dir){
          if(Y[i] < C.minColliderH || !cand[i].length) break;
          const ref = prev ?? Y[i];
          const h = cand[i].reduce((a, b) => Math.abs(b - ref) < Math.abs(a - ref) ? b : a);
          if(prev !== null && Math.abs(h - prev) > C.mergeStep) break;
          off[i] = h - Y[i]; prev = h;
        }
      }
      // anywhere along it, a deck that can only be the other road (lying
      // inside it, or too close to split off) takes its height too
      for(let i = 0; i < n; i++) if(off[i] === null && tight[i].length && Y[i] >= C.minColliderH)
        off[i] = tight[i].reduce((a, b) => Math.abs(b - Y[i]) < Math.abs(a - Y[i]) ? b : a) - Y[i];
      if(off.some(o => o)){
        const NY = fadeOffsets(P, Y, off);
        // a ramp that only climbs (or only falls) still does: no hump where a fade meets the street
        const up = Y.every((y, i) => !i || y >= Y[i - 1]), down = Y.every((y, i) => !i || y <= Y[i - 1]);
        if(up && !down) for(let i = 1; i < n; i++) NY[i] = Math.max(NY[i], NY[i - 1]);
        if(down && !up) for(let i = 1; i < n; i++) NY[i] = Math.min(NY[i], NY[i - 1]);
        d.Y = NY;
      }
    }
    for(const st of deckStrips(d)) done.add(st);
  }
}

// Two road decks drawn so close side by side that they can't be split into
// two lanes (centrelines less than two minimum half widths apart, as the
// 機車專用道 drawn 3 m from the 長安東路 exit ramp) are one surface: the lower
// priority deck takes the other's height there, the change fading out along
// the deck at levelGrade, so no deck edge sits a step above the other.
function levelClose(decks){
  const done = new StripIndex();
  for(const d of [...decks].sort((a, b) => b.prio - a.prio)){
    if(d.kind === 'road'){
      const { P, Y } = d, n = P.length, off = new Array(n).fill(null);
      for(let i = 0; i < n; i++){
        if(Y[i] < C.minColliderH) continue;
        let best = null;
        for(const s of done.at(P[i][0], P[i][1])){
          if(s.owner.kind !== 'road') continue;
          const dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz || 1, L = Math.sqrt(L2);
          const t = ((P[i][0] - s.ax) * dx + (P[i][1] - s.az) * dz) / L2; if(t < -0.02 || t > 1.02) continue;
          const tc = Math.min(1, Math.max(0, t)), e = Math.hypot(P[i][0] - s.ax - dx * tc, P[i][1] - s.az - dz * tc);
          if(e >= 2 * C.minHalfRoad) continue;
          const [nx, nz] = normalAt(P, i); if(Math.abs(nz * dx - nx * dz) / L < C.narrowParallel) continue;
          const h = s.ya + (s.yb - s.ya) * tc, dy = h - Y[i];
          if(Math.abs(dy) < 1e-3 || Math.abs(dy) >= C.narrowHeight) continue;
          if(best === null || Math.abs(dy) < Math.abs(best)) best = dy;
        }
        if(best !== null) off[i] = best;
      }
      if(off.some(o => o !== null)){
        const NY = fadeOffsets(P, Y, off);
        d.Y = NY;
      }
    }
    for(const st of deckStrips(d)) done.add(st);
  }
}

// Two decks side by side whose (estimated) widths overlap, at heights that
// don't join (a ramp climbing beside the main deck, an exit ramp dropping
// away from it): each gives up its share of the overlap, in proportion to its
// half width, so they meet edge to edge, each with its own parapet. Decks
// crossing each other at an angle are left alone (stacked 6.5 m apart).
function narrowOverlaps(decks){
  const all = new StripIndex();
  for(const d of decks) for(const st of deckStrips(d)) all.add(st);
  for(const d of decks){
    const { P, Y, hw } = d, n = P.length, minHalf = d.kind === 'road' ? C.minHalfRoad : C.minHalfWalk;
    for(const [side, H] of [[1, d.HL], [-1, d.HR]]){
      const want = new Array(n).fill(hw);
      for(let i = 0; i < n; i++){
        const [nx, nz] = normalAt(P, i), ux = nz, uz = -nx;
        for(let k = 0.25; k <= hw; k += 0.5){
          const x = P[i][0] + side * nx * k, z = P[i][1] + side * nz * k;
          let hit = null;
          for(const s of all.at(x, z)){
            if(s.owner === d || !s.owner.kind) continue;
            const t = halfAt(s, x, z); if(t < 0) continue;
            const dx = s.bx - s.ax, dz = s.bz - s.az, L = Math.hypot(dx, dz) || 1;
            if(Math.abs(dx * ux + dz * uz) / L < C.narrowParallel) continue;
            const dy = Math.abs(s.ya + (s.yb - s.ya) * t - Y[i]);
            if(dy <= 0.02 || dy >= C.narrowHeight) continue;
            // centre distance, and the other deck's half width on my side
            const lat = ((P[i][0] - s.ax) * -dz + (P[i][1] - s.az) * dx) / L;
            const D = Math.abs(lat), ho = lat >= 0 ? s.owner.hw : s.owner.hw; // original half widths: both sides agree
            hit = Math.max(minHalf, D * hw / (hw + ho)); break;
          }
          if(hit !== null){ want[i] = Math.min(want[i], hit); break; }
        }
      }
      // taper: the width changes by at most narrowTaper per metre
      const cum = [0]; for(let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
      for(let i = 1; i < n; i++) want[i] = Math.min(want[i], want[i - 1] + (cum[i] - cum[i - 1]) * C.narrowTaper);
      for(let i = n - 2; i >= 0; i--) want[i] = Math.min(want[i], want[i + 1] + (cum[i + 1] - cum[i]) * C.narrowTaper);
      for(let i = 0; i < n; i++) H[i] = want[i];
    }
  }
}

// A road deck that is still low (its underside less than streetClear above
// the ground) must not hang over a street running beside it: the ramp of
// 新生高架 coming down in the middle of 金山南路 would otherwise be a wall in
// the street's lanes. The deck gives up width on that side, down to
// minHalfRoad. Streets that start or end at the deck's own ends (where the
// ramp lands) are left out.
function clearStreets(decks, net){
  const ground = new StripIndex();
  for(const r of net.roads){
    if(!r.drivable || r.bridge || r.stairs || (r.layer ?? 0) < 0) continue;
    for(let i = 1; i < r.pts.length; i++) ground.add({ owner: r, ax: r.pts[i - 1][0], az: r.pts[i - 1][1],
      bx: r.pts[i][0], bz: r.pts[i][1], ya: 0, yb: 0, hw: r.w / 2 + C.streetGap });
  }
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1.5;
  for(const d of decks){
    if(d.kind !== 'road') continue;
    const { P, Y } = d, n = P.length, g = d.p.girder, ends = [d.r.pts[0], d.r.pts[d.r.pts.length - 1]];
    const landing = r => ends.some(e => near(e, r.pts[0]) || near(e, r.pts[r.pts.length - 1]));
    for(const H of [d.HL, d.HR]){
      const side = H === d.HL ? 1 : -1, want = H.slice();
      for(let i = 0; i < n; i++){
        if(Y[i] <= C.stepRoad || Y[i] - g >= C.streetClear) continue;
        const [nx, nz] = normalAt(P, i), ux = nz, uz = -nx;
        for(let k = 0.25; k <= H[i] + 0.01; k += 0.25){
          const x = P[i][0] + side * nx * k, z = P[i][1] + side * nz * k;
          const hit = ground.at(x, z).some(s => { if(landing(s.owner) || halfAt(s, x, z) < 0) return false;
            const dx = s.bx - s.ax, dz = s.bz - s.az; return Math.abs(dx * ux + dz * uz) / (Math.hypot(dx, dz) || 1) >= C.narrowParallel; });
          if(hit){ want[i] = Math.max(C.minHalfRoad, Math.min(want[i], k - 0.25)); break; }
        }
      }
      const cum = cumLengths(P);
      for(let i = 1; i < n; i++) want[i] = Math.min(want[i], want[i - 1] + (cum[i] - cum[i - 1]) * C.narrowTaper);
      for(let i = n - 2; i >= 0; i--) want[i] = Math.min(want[i], want[i + 1] + (cum[i + 1] - cum[i]) * C.narrowTaper);
      for(let i = 0; i < n; i++) H[i] = want[i];
    }
  }
}

// Where one deck simply continues as the next OSM way (two deck ends meeting,
// nothing else there), a narrowing at the start of one is carried back into
// the end of the other, so the parapet never starts with its end facing the
// traffic.
function taperJoins(decks){
  const roads = decks.filter(d => d.kind === 'road');
  const ends = [];
  for(const d of roads){ const n = d.P.length;
    for(const last of [false, true]){ const i = last ? n - 1 : 0, j = last ? n - 2 : 1;
      const dx = d.P[i][0] - d.P[j][0], dz = d.P[i][1] - d.P[j][1], L = Math.hypot(dx, dz) || 1;
      ends.push({ d, i, last, x: d.P[i][0], z: d.P[i][1], ox: dx / L, oz: dz / L }); } }
  const retaper = (d, H) => { const n = d.P.length, cum = cumLengths(d.P);
    for(let i = 1; i < n; i++) H[i] = Math.min(H[i], H[i - 1] + (cum[i] - cum[i - 1]) * C.narrowTaper);
    for(let i = n - 2; i >= 0; i--) H[i] = Math.min(H[i], H[i + 1] + (cum[i + 1] - cum[i]) * C.narrowTaper); };
  const pairs = [];
  for(const a of ends){
    const near = ends.filter(b => b !== a && Math.hypot(b.x - a.x, b.z - a.z) < 2.5);
    if(near.length !== 1) continue;
    const b = near[0]; if(a.d === b.d || a.ox * b.ox + a.oz * b.oz > -0.9) continue;
    if(ends.filter(c => c !== b && Math.hypot(c.x - b.x, c.z - b.z) < 2.5).length !== 1) continue;
    pairs.push([a, b]);
  }
  for(let it = 0; it < 6; it++){
    let changed = false;
    for(const [a, b] of pairs){
      const same = a.last !== b.last; // same direction of travel: left meets left
      for(const [ha, hb] of [[a.d.HL, same ? b.d.HL : b.d.HR], [a.d.HR, same ? b.d.HR : b.d.HL]]){
        if(ha[a.i] > hb[b.i] + 0.05){ ha[a.i] = hb[b.i]; retaper(a.d, ha); changed = true; }
      }
    }
    if(!changed) break;
  }
}

// ---- main -------------------------------------------------------------------
export function buildElevated(scene, net){
  const stats = { roads: 0, footbridges: 0, stairs: 0, steps: 0 };
  const index = new StripIndex();
  overhead.grid.clear(); overhead.list.length = 0;
  const decks = [], stairs = [];
  // 1. collect every walk/drive surface
  for(const r of net.roads){
    if(r.bridge && r.h && r.pts.length >= 2){
      const walk = !r.drivable, kind = walk ? (r.kind || 'skybridge') : 'road';
      if(kind !== 'low' && Math.max(...r.h) < 2.5) continue;
      const p = kind === 'road' ? C.road : C[kind];
      const hw = r.w / 2 + p.edge;
      const ext = p.extend;
      const e = extend(r.pts, r.h, r.h[0] > 0.1 ? ext : 0, r.h[r.h.length - 1] > 0.1 ? ext : 0);
      const { P, Y } = kind === 'road' ? densify(e.P, e.Y, C.deckStep) : e;
      decks.push({ r, kind, p, hw, P, Y, HL: P.map(() => hw), HR: P.map(() => hw), prio: (kind === 'road' && /^(motorway|trunk|primary|secondary|tertiary)$/.test(r.highway) ? 100 : 0) + r.w });
    }else if(r.stairs && r.h){
      const s = stairGeometryPlan(r); stairs.push(s);
      for(const g of s.segs) index.add({ owner: g, ax: g.a[0], az: g.a[1], bx: g.b[0], bz: g.b[1], ya: g.ya, yb: g.yb, hw: s.W / 2 });
      for(const pad of s.pads) index.add({ owner: pad, ax: pad.x - pad.ax * pad.half, az: pad.z - pad.az * pad.half,
        bx: pad.x + pad.ax * pad.half, bz: pad.z + pad.az * pad.half, ya: pad.y, yb: pad.y, hw: pad.half });
    }else if(!r.bridge && !r.stairs){
      // ground roads and paths: height 0
      for(let i = 1; i < r.pts.length; i++) index.add({ owner: r, ax: r.pts[i - 1][0], az: r.pts[i - 1][1],
        bx: r.pts[i][0], bz: r.pts[i][1], ya: 0, yb: 0, hw: r.w / 2 });
    }
  }
  // where a ramp runs into the main deck, both surfaces must be one: the
  // lower-priority deck takes the height of the one it lies on
  mergeHeights(decks);
  levelClose(decks);
  narrowOverlaps(decks);
  clearStreets(decks, net);
  taperJoins(decks);
  for(const d of decks) for(const st of deckStrips(d)){ index.add(st);
    if(Math.max(st.ya, st.yb) >= C.minColliderH) overhead.add({ ...st, hl: st.hl + 0.3, hr: st.hr + 0.3, girder: d.p.girder }); }
  const col = new Collider();
  const G = { deck: [], walk: [], side: [], wall: [], pier: [], rail: [], stair: [], mark: [] };
  // 2. decks
  for(const d of decks){
    const { P, Y, HL, HR, p, kind } = d;
    col.tag = (d.r.name || d.r.id) + ' ' + kind;
    if(kind === 'road') stats.roads++; else stats.footbridges++;
    const tp = [], tu = [], ti = [], sp = [], su = [], si = [];
    let dist = 0;
    for(let i = 0; i < P.length; i++){
      const [nx, nz] = normalAt(P, i), y = Y[i], q = P[i];
      if(i > 0) dist += Math.hypot(q[0] - P[i - 1][0], q[1] - P[i - 1][1]);
      const hl = HL[i], hr = HR[i];
      const L1 = [q[0] + nx * hl, q[1] + nz * hl], R1 = [q[0] - nx * hr, q[1] - nz * hr];
      tp.push(L1[0], y, L1[1], R1[0], y, R1[1]); tu.push(0, dist / 8, (hl + hr) / 8, dist / 8);
      // girder: outer faces down to the soffit, then the soffit
      const g = p.girder, inset = Math.min(0.3, Math.min(hl, hr) * 0.2), w = dist / 4;
      const L2 = [q[0] + nx * (hl - inset), q[1] + nz * (hl - inset)], R2 = [q[0] - nx * (hr - inset), q[1] - nz * (hr - inset)];
      sp.push(L1[0], y, L1[1], L1[0], y - g, L1[1], L2[0], y - g, L2[1], R1[0], y, R1[1], R1[0], y - g, R1[1], R2[0], y - g, R2[1]);
      su.push(w, 0, w, g / 4, w, (g + inset) / 4, w, 0, w, g / 4, w, (g + inset) / 4);
      if(i > 0){
        const a = (i - 1) * 2, c = i * 2; ti.push(a, c, a + 1, a + 1, c, c + 1);
        const A = (i - 1) * 6, Cc = i * 6;
        si.push(A, A + 1, Cc, A + 1, Cc + 1, Cc, A + 1, A + 2, Cc + 1, A + 2, Cc + 2, Cc + 1,
          A + 3, Cc + 3, A + 4, A + 4, Cc + 3, Cc + 4, A + 4, Cc + 4, A + 5, A + 5, Cc + 4, Cc + 5,
          A + 2, A + 5, Cc + 2, A + 5, Cc + 5, Cc + 2);
        // collider: deck top where it is off the ground
        if(Math.max(Y[i - 1], Y[i]) >= C.minColliderH)
          col.quad([tp[a * 3], tp[a * 3 + 1], tp[a * 3 + 2]], [tp[(a + 1) * 3], tp[(a + 1) * 3 + 1], tp[(a + 1) * 3 + 2]],
            [tp[(c + 1) * 3], tp[(c + 1) * 3 + 1], tp[(c + 1) * 3 + 2]], [tp[c * 3], tp[c * 3 + 1], tp[c * 3 + 2]]);
      }
    }
    (kind === 'road' ? G.deck : G.walk).push(geo(tp, tu, ti));
    G.side.push(geo(sp, su, si));
    // parapets, left out where another surface continues outside the edge
    parapets(d, P, Y, p, index, G.wall, col);
    piers(d, index, G.pier, col);
    if(kind === 'road') deckMarkings(d, G.mark);
  }
  // 3. stairs
  for(const s of stairs){ col.tag = 'stairs ' + s.r.id; buildStair(s, index, G, col); stats.stairs++; stats.steps += s.steps; }
  // 4. meshes
  const deckMat = new THREE.MeshStandardMaterial(pbrOptions('asphalt', roadTexture(), { color: 0xb0b0b0, roughness: 0.95 }));
  const walkMat = new THREE.MeshStandardMaterial(pbrOptions('concrete', concreteTexture(), { color: 0xc4bfb6, roughness: 0.95 }));
  const ctex = concreteTexture(); ctex.wrapS = ctex.wrapT = THREE.RepeatWrapping;
  const conc = new THREE.MeshStandardMaterial({ map: ctex, color: 0xc9c4ba, roughness: 0.9, side: THREE.DoubleSide });
  const rail = new THREE.MeshStandardMaterial({ color: 0x5d6a66, roughness: 0.45, metalness: 0.6 });
  const add = (geos, mat, shadow = true) => { if(!geos.length) return;
    const m = new THREE.Mesh(mergeGeometries(geos.map(g => { for(const k of Object.keys(g.attributes)) if(!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
      if(!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2)); return g; }), false), mat);
    m.castShadow = shadow; m.receiveShadow = true; m.name = 'elevated'; scene.add(m); };
  const markMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  if(G.mark.length){ const m = new THREE.Mesh(mergeGeometries(G.mark, false), markMat); m.receiveShadow = true; m.name = 'elevated-markings'; scene.add(m); }
  add(G.deck, deckMat); add(G.walk, walkMat); add(G.side, conc); add([...G.wall, ...G.pier], conc); add(G.stair, walkMat); add(G.rail, rail);
  const c = col.out();
  // the drivable middle of each deck (narrowed decks are not centred on the
  // OSM line any more): for tools/test-elevated.mjs
  const lanes = new Map(decks.map(d => [d.r.id, d.P.map((q, i) => { const [nx, nz] = normalAt(d.P, i), m = (d.HL[i] - d.HR[i]) / 2;
    return [q[0] + nx * m, q[1] + nz * m, d.Y[i], q[0], q[1]]; })]));
  return { stats, colliders: c ? [c] : [], lanes };
}

// ---- parapets ---------------------------------------------------------------
function parapets(d, P, Y, p, index, out, col){
  // The wall follows the deck edge exactly: at each deck vertex the edge
  // point is the vertex pushed out along normalAt by HL/HR (as the deck top),
  // and between vertices the edge is the straight line between those points,
  // so the wall is sampled by lerping the vertex edge points. That keeps the
  // panels joined across vertices (no steps, no gaps).
  const N = P.map((_, i) => normalAt(P, i));
  const cum = cumLengths(P);
  for(const side of [1, -1]){
    const H = side > 0 ? d.HL : d.HR;
    const edge = (i, off) => [P[i][0] + side * N[i][0] * (H[i] - off), P[i][1] + side * N[i][1] * (H[i] - off)];
    const S = [];
    for(let i = 1; i < P.length; i++){
      const L = cum[i] - cum[i - 1]; if(L < 1e-6) continue;
      const k = Math.max(1, Math.ceil(L / C.wallStep));
      const eo0 = edge(i - 1, 0), eo1 = edge(i, 0), ei0 = edge(i - 1, p.wallT), ei1 = edge(i, p.wallT);
      for(let j = S.length ? 1 : 0; j <= k; j++){
        const t = j / k, lerp = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const nx = N[i - 1][0] + (N[i][0] - N[i - 1][0]) * t, nz = N[i - 1][1] + (N[i][1] - N[i - 1][1]) * t, nl = Math.hypot(nx, nz) || 1;
        S.push({ o: lerp(eo0, eo1), in: lerp(ei0, ei1), y: Y[i - 1] + (Y[i] - Y[i - 1]) * t, s: cum[i - 1] + L * t, nx: nx / nl, nz: nz / nl });
      }
    }
    const keep = S.map(q => {
      if(q.y < C.minColliderH && d.kind === 'road') return false; // ramp still on the ground
      return !index.covered(q.o[0] + side * q.nx * C.probe, q.o[1] + side * q.nz * C.probe, q.y, d, stepTol(d));
    });
    const pos = [], uv = [], idx = [], h = p.wallH;
    const cap = (q, back) => { // visible end face of a wall run
      const o = pos.length / 3;
      pos.push(q.in[0], q.y, q.in[1], q.in[0], q.y + h, q.in[1], q.o[0], q.y + h, q.o[1], q.o[0], q.y, q.o[1]);
      uv.push(0, 0.3, 0, 0, 0.05, 0, 0.05, 0.3);
      if(back) idx.push(o, o + 1, o + 2, o, o + 2, o + 3); else idx.push(o, o + 2, o + 1, o, o + 3, o + 2);
    };
    const tag = col.tag; col.tag = tag + ' parapet ' + (side > 0 ? 'L' : 'R');
    for(let i = 1; i < S.length; i++){
      if(!keep[i - 1] || !keep[i]) continue;
      const a = S[i - 1], b = S[i], o = pos.length / 3;
      pos.push(a.in[0], a.y, a.in[1], a.in[0], a.y + h, a.in[1], a.o[0], a.y + h, a.o[1], a.o[0], a.y, a.o[1],
               b.in[0], b.y, b.in[1], b.in[0], b.y + h, b.in[1], b.o[0], b.y + h, b.o[1], b.o[0], b.y, b.o[1]);
      uv.push(a.s / 4, 0.3, a.s / 4, 0, a.s / 4, 0.05, a.s / 4, 0.3, b.s / 4, 0.3, b.s / 4, 0, b.s / 4, 0.05, b.s / 4, 0.3);
      idx.push(o, o + 4, o + 1, o + 1, o + 4, o + 5, o + 1, o + 5, o + 2, o + 2, o + 5, o + 6, o + 2, o + 6, o + 3, o + 3, o + 6, o + 7);
      col.quad([a.in[0], a.y - 0.3, a.in[1]], [b.in[0], b.y - 0.3, b.in[1]], [b.in[0], b.y + h + 0.1, b.in[1]], [a.in[0], a.y + h + 0.1, a.in[1]]);
      const start = i === 1 || !keep[i - 2], end = i === S.length - 1 || !keep[i + 1];
      if(start){ cap(a, false); col.quad([a.in[0], a.y - 0.3, a.in[1]], [a.o[0], a.y - 0.3, a.o[1]], [a.o[0], a.y + h, a.o[1]], [a.in[0], a.y + h, a.in[1]]); }
      if(end){ cap(b, true); col.quad([b.in[0], b.y - 0.3, b.in[1]], [b.o[0], b.y - 0.3, b.o[1]], [b.o[0], b.y + h, b.o[1]], [b.in[0], b.y + h, b.in[1]]); }
    }
    col.tag = tag;
    if(idx.length) out.push(geo(pos, uv, idx));
  }
}

// Piers stand on the street under the deck (as on 市民大道 and 建國高架), but
// never on another deck: where the spot is over a lower deck (新生高架 under
// 市民大道) the pier is left out.
function piers(d, index, out, col){
  const { kind, p, P, Y } = d;
  if(kind === 'skybridge' || kind === 'low') return;
  const cum = cumLengths(P), L = cum[cum.length - 1];
  const at = s => { const q = pointAt(P, cum, s), i = q.i, t = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
    return { x: q.x, z: q.z, y: Y[i - 1] * (1 - t) + Y[i] * t, hl: Math.min(d.HL[i - 1], d.HL[i]), hr: Math.min(d.HR[i - 1], d.HR[i]), ang: Math.atan2(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]) }; };
  const spots = [];
  if(kind === 'road') for(let s = 15; s < L - 6; s += p.pierEvery) spots.push(s);
  else { spots.push(Math.min(1.5, L / 2), Math.max(L / 2, L - 1.5)); for(let s = p.pierEvery; s < L - p.pierEvery / 2; s += p.pierEvery) spots.push(s); }
  for(const s of spots){
    const q = at(s); if(q.y < p.pierMinH) continue;
    const top = q.y - p.girder, r = Math.hypot(p.pier[0], p.pier[1]) / 2 + 1;
    const ca = Math.cos(q.ang), sa = Math.sin(q.ang);
    if([[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]].some(([u, v]) => index.deckBelow(q.x + u * ca + v * sa, q.z - u * sa + v * ca, top - 1, d))) continue;
    const pr = Math.hypot(p.pier[0], p.pier[1]) / 2 + 0.3;
    if([[0, 0], [pr, 0], [-pr, 0], [0, pr], [0, -pr]].some(([u, v]) => index.street(q.x + u * ca + v * sa, q.z - u * sa + v * ca))) continue;
    const list = [];
    const colm = new THREE.BoxGeometry(p.pier[0], top, p.pier[1]); colm.translate(0, top / 2, 0); list.push(colm);
    // cap beam across the deck (hangs only 0.3 m below the girder: head room)
    if(kind === 'road'){ const h2 = 2 * Math.min(q.hl, q.hr); const cap = new THREE.BoxGeometry(Math.min(h2 - 1, h2 * 0.8), 0.9, 1.6); cap.translate(0, top + 0.15, 0); list.push(cap); }
    const tag = col.tag; col.tag = tag + ' pier';
    for(const g of list){ g.rotateY(q.ang); g.translate(q.x, 0, q.z); const n = g.toNonIndexed(); out.push(n); col.geometry(n); }
    col.tag = tag;
  }
}

// ---- lane markings on road decks ----------------------------------------------
// Solid white edge lines, dashed white lines between lanes (4 m line, 6 m gap)
// and a double yellow line down the middle of a two-way deck. Lanes follow the
// deck as narrowed: where a stretch is too narrow for all its lanes the lines
// between lanes are left out there.
function deckMarkings(d, out){
  const { P, Y, HL, HR, r } = d, n = P.length, C0 = d.p.edge;
  const lanes = Math.max(1, r.lanes || Math.round(r.w / 3.4));
  const cum = cumLengths(P), NRM = P.map((q, i) => normalAt(P, i));
  const pos = [], colr = [];
  const WHITE = [0.92, 0.92, 0.9], YELLOW = [0.95, 0.75, 0.2];
  // one line: offset(i) from the OSM line (left positive), width w, colour c,
  // dash [on, off] or null; drawn where keep(i) is true at both ends
  const line = (offset, w, c, dash, keep) => {
    for(let i = 1; i < n; i++){
      if(Math.max(Y[i - 1], Y[i]) < C.minColliderH || !keep(i - 1) || !keep(i)) continue;
      const s0 = cum[i - 1], s1 = cum[i], L = s1 - s0; if(L < 0.01) continue;
      const parts = [];
      if(!dash) parts.push([0, 1]);
      else { const per = dash[0] + dash[1];
        for(let a = Math.floor(s0 / per) * per; a < s1; a += per){ const t0 = (Math.max(a, s0) - s0) / L, t1 = (Math.min(a + dash[0], s1) - s0) / L; if(t1 > t0 + 0.01) parts.push([t0, t1]); } }
      for(const [t0, t1] of parts){
        const pt = (t, side) => { const lerp = (a, b) => a + (b - a) * t;
          const nx = lerp(NRM[i - 1][0], NRM[i][0]), nz = lerp(NRM[i - 1][1], NRM[i][1]), o = lerp(offset(i - 1), offset(i)) + side * w / 2;
          return [lerp(P[i - 1][0], P[i][0]) + nx * o, lerp(Y[i - 1], Y[i]) + 0.03, lerp(P[i - 1][1], P[i][1]) + nz * o]; };
        const a = pt(t0, -1), b = pt(t0, 1), e = pt(t1, 1), f = pt(t1, -1);
        pos.push(...a, ...b, ...e, ...a, ...e, ...f); for(let k = 0; k < 6; k++) colr.push(...c);
      }
    }
  };
  const inner = i => [-(HR[i] - C0), HL[i] - C0]; // drivable edges
  const all = () => true;
  line(i => inner(i)[0] + 0.25, 0.15, WHITE, null, all);
  line(i => inner(i)[1] - 0.25, 0.15, WHITE, null, all);
  const fits = i => (inner(i)[1] - inner(i)[0]) / lanes >= 2.6;
  const two = !r.oneway && lanes >= 2 && lanes % 2 === 0;
  for(let k = 1; k < lanes; k++){
    const at = i => { const [a, b] = inner(i); return a + (b - a) * k / lanes; };
    if(two && k === lanes / 2){ line(i => at(i) - 0.12, 0.12, YELLOW, null, fits); line(i => at(i) + 0.12, 0.12, YELLOW, null, fits); }
    else line(at, 0.12, WHITE, [4, 6], fits);
  }
  if(!pos.length) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
  g.computeVertexNormals();
  out.push(g);
}

// ---- stairs -----------------------------------------------------------------
// Plan a stair: width (narrowed where two flights run side by side), the
// segments with their heights, and a landing pad at every node above ground.
function stairGeometryPlan(r){
  const pts = r.pts, H = r.h;
  let W = C.stairs.width;
  const dirs = [];
  for(let i = 1; i < pts.length; i++){ const dx = pts[i][0] - pts[i - 1][0], dz = pts[i][1] - pts[i - 1][1], L = Math.hypot(dx, dz) || 1; dirs.push([dx / L, dz / L, L]); }
  for(let i = 0; i < dirs.length; i++) for(let j = i + 2; j < dirs.length; j++){
    if(dirs[i][0] * dirs[j][0] + dirs[i][1] * dirs[j][1] > -0.9) continue; // only flights running back side by side
    const a = pts[i], n = [-dirs[i][1], dirs[i][0]];
    const mid = [(pts[j][0] + pts[j + 1][0]) / 2, (pts[j][1] + pts[j + 1][1]) / 2];
    const along = (mid[0] - a[0]) * dirs[i][0] + (mid[1] - a[1]) * dirs[i][1];
    if(along < -1 || along > dirs[i][2] + 1) continue;
    const gap = Math.abs((mid[0] - a[0]) * n[0] + (mid[1] - a[1]) * n[1]);
    W = Math.min(W, gap - C.stairs.gap);
  }
  W = Math.max(C.stairs.minWidth, W);
  const segs = [], pads = [];
  for(let i = 1; i < pts.length; i++) segs.push({ a: pts[i - 1], b: pts[i], ya: H[i - 1], yb: H[i], dir: dirs[i - 1] });
  for(let i = 0; i < pts.length; i++){
    if(H[i] < 0.05) continue;
    const d = dirs[Math.max(0, i - 1)];
    const conn = [];
    if(i > 0) conn.push([-dirs[i - 1][0], -dirs[i - 1][1]]);
    if(i < dirs.length) conn.push([dirs[i][0], dirs[i][1]]);
    pads.push({ x: pts[i][0], z: pts[i][1], y: H[i], ax: d[0], az: d[1], half: W / 2, conn, top: i === 0 || i === pts.length - 1 });
  }
  // a flight starts and ends at the edge of the landing pad, not at its
  // centre (the pad is solid down to the ground)
  for(const g of segs){
    if(Math.abs(g.yb - g.ya) < 0.01) continue;
    let [dx, dz, L] = g.dir;
    const cutA = g.ya >= 0.05 ? W / 2 : 0, cutB = g.yb >= 0.05 ? W / 2 : 0;
    if(L - cutA - cutB < 1) continue;
    g.a = [g.a[0] + dx * cutA, g.a[1] + dz * cutA]; g.b = [g.b[0] - dx * cutB, g.b[1] - dz * cutB];
    g.dir = [dx, dz, L - cutA - cutB];
  }
  return { r, W, segs, pads, steps: 0 };
}

function buildStair(s, index, G, col){
  const W = s.W, hw = W / 2, rise = C.stairs.rise;
  const box = (w, h, l, x, y, z, yaw, list) => { if(h <= 0.001) return; const g = new THREE.BoxGeometry(w, h, l); g.translate(0, h / 2 + y, 0); g.rotateY(yaw); g.translate(x, 0, z); list.push(g.toNonIndexed()); };
  for(const g of s.segs){
    const [dx, dz, L] = g.dir, yaw = Math.atan2(dx, dz), nx = -dz, nz = dx, dy = g.yb - g.ya;
    // visual: one block per step, from the ground up to the tread
    const n = Math.abs(dy) < 0.01 ? 1 : Math.max(1, Math.round(Math.abs(dy) / rise));
    const tread = L / n;
    for(let k = 0; k < n; k++){
      const top = Math.max(g.ya + dy * k / n, g.ya + dy * (k + 1) / n);
      const t = (k + 0.5) / n;
      box(W, top, tread + 0.01, g.a[0] + dx * L * t, 0, g.a[1] + dz * L * t, yaw, G.stair);
    }
    if(Math.abs(dy) >= 0.01) s.steps += n;
    // collider: a smooth ramp (feet sink at most half a riser into the visual steps)
    const A = [g.a[0] + nx * hw, g.a[1] + nz * hw], B = [g.a[0] - nx * hw, g.a[1] - nz * hw];
    const Cq = [g.b[0] - nx * hw, g.b[1] - nz * hw], D = [g.b[0] + nx * hw, g.b[1] + nz * hw];
    col.quad([A[0], g.ya, A[1]], [B[0], g.ya, B[1]], [Cq[0], g.yb, Cq[1]], [D[0], g.yb, D[1]]);
    // solid sides from the ground
    col.quad([A[0], 0, A[1]], [D[0], 0, D[1]], [D[0], g.yb, D[1]], [A[0], g.ya, A[1]]);
    col.quad([B[0], 0, B[1]], [Cq[0], 0, Cq[1]], [Cq[0], g.yb, Cq[1]], [B[0], g.ya, B[1]]);
    // handrails on both sides, left out where a landing or the bridge continues
    stairRails(g, hw, index, G.rail, col);
  }
  for(const p of s.pads){
    const yaw = Math.atan2(p.ax, p.az);
    box(W, p.y, W, p.x, 0, p.z, yaw, G.stair);
    const nx = -p.az, nz = p.ax, h = p.half;
    const c = (u, v) => [p.x + p.ax * u + nx * v, p.z + p.az * u + nz * v];
    const [a, b, cc, d] = [c(-h, -h), c(h, -h), c(h, h), c(-h, h)];
    col.quad([a[0], p.y, a[1]], [d[0], p.y, d[1]], [cc[0], p.y, cc[1]], [b[0], p.y, b[1]]);
    // pad sides: solid from the ground; a railing where nothing continues
    const sides = [[a, b, [0, -1]], [b, cc, [1, 0]], [cc, d, [0, 1]], [d, a, [-1, 0]]];
    for(const [u, v, [su, sv]] of sides){
      col.quad([u[0], 0, u[1]], [v[0], 0, v[1]], [v[0], p.y, v[1]], [u[0], p.y, u[1]]);
      const ox = p.ax * su + nx * sv, oz = p.az * su + nz * sv; // outward direction of this side
      const open = p.conn.some(q => q[0] * ox + q[1] * oz > 0.7) ||
        index.covered(p.x + ox * (h + C.probe), p.z + oz * (h + C.probe), p.y, p);
      if(open) continue;
      railRun([u[0], p.y, u[1]], [v[0], p.y, v[1]], G.rail, col);
    }
  }
}
function stairRails(g, hw, index, out, col){
  const [dx, dz, L] = g.dir, nx = -dz, nz = dx;
  for(const side of [1, -1]){
    const n = Math.max(1, Math.ceil(L / C.wallStep));
    const ok = [];
    for(let k = 0; k <= n; k++){
      const t = k / n;
      ok.push(!index.covered(g.a[0] + dx * L * t + side * nx * (hw + C.probe), g.a[1] + dz * L * t + side * nz * (hw + C.probe),
        g.ya + (g.yb - g.ya) * t, g));
    }
    const p = t => [g.a[0] + dx * L * t + side * nx * (hw - 0.05), g.ya + (g.yb - g.ya) * t, g.a[1] + dz * L * t + side * nz * (hw - 0.05)];
    let k = 0;
    while(k < n){
      if(!(ok[k] && ok[k + 1])){ k++; continue; }
      let e = k + 1; while(e < n && ok[e + 1]) e++;
      railRun(p(k / n), p(e / n), out, col); k = e;
    }
  }
}
// a metal handrail with posts from a to b ([x,y,z], y = walking surface)
function railRun(a, b, out, col){
  const R = C.stairs.rail, dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], L = Math.hypot(dx, dy, dz);
  if(L < 0.05) return;
  const h = R.height, mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + h, (a[2] + b[2]) / 2];
  const bar = new THREE.BoxGeometry(R.bar, R.bar, L);
  bar.lookAt(new THREE.Vector3(dx, dy, dz)); bar.translate(...mid); out.push(bar.toNonIndexed());
  const mid2 = new THREE.BoxGeometry(R.bar * 0.7, R.bar * 0.7, L); mid2.lookAt(new THREE.Vector3(dx, dy, dz)); mid2.translate(mid[0], mid[1] - h * 0.5, mid[2]); out.push(mid2.toNonIndexed());
  const posts = Math.max(1, Math.round(Math.hypot(dx, dz) / R.postEvery));
  for(let k = 0; k <= posts; k++){
    const t = k / posts, p = new THREE.BoxGeometry(R.bar, h, R.bar);
    p.translate(a[0] + dx * t, a[1] + dy * t + h / 2, a[2] + dz * t); out.push(p.toNonIndexed());
  }
  // collider: a wall up to just above the rail
  col.quad([a[0], a[1] - 0.2, a[2]], [b[0], b[1] - 0.2, b[2]], [b[0], b[1] + h + 0.1, b[2]], [a[0], a[1] + h + 0.1, a[2]]);
}
