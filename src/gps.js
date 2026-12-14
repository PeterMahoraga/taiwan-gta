// GPS route along the OSM street network (spec section 15: M map waypoint).
// Graph: every vertex of every drivable, non-bridge road, joined where two
// roads share a vertex (OSM junctions share nodes). Edges follow the road
// polylines; one-way roads only go forwards. A* with straight-line distance.
const key = (x, z) => Math.round(x * 10) + ',' + Math.round(z * 10);

export class RoadGraph {
  constructor(net) {
    this.net = net;
    this.pos = [];          // vertex -> [x, z]
    this.adj = [];          // vertex -> [[to, metres], ...] (one-way respected)
    this.adjAny = [];       // same, both ways (fallback when one-way leaves no route)
    const ids = new Map();
    const vid = (p) => {
      const k = key(p[0], p[1]);
      let i = ids.get(k);
      if (i === undefined) { i = this.pos.length; ids.set(k, i); this.pos.push([p[0], p[1]]); this.adj.push([]); this.adjAny.push([]); }
      return i;
    };
    this.roadVerts = new Map(); // road -> vertex ids along it
    for (const r of net.roads) {
      if (!r.drivable || r.bridge) continue;
      const vs = r.pts.map(vid);
      this.roadVerts.set(r, vs);
      for (let i = 1; i < vs.length; i++) {
        const a = vs[i - 1], b = vs[i];
        if (a === b) continue;
        const d = Math.hypot(this.pos[a][0] - this.pos[b][0], this.pos[a][1] - this.pos[b][1]);
        this.adj[a].push([b, d]); this.adjAny[a].push([b, d]); this.adjAny[b].push([a, d]);
        if (!r.oneway) this.adj[b].push([a, d]);
      }
    }
  }
  // nearest point on a drivable road -> the two vertices of that segment
  snap(x, z) {
    const n = this.net.nearest(x, z, r => r.drivable && !r.bridge, 3000);
    if (!n.road) return null;
    const vs = this.roadVerts.get(n.road);
    if (!vs) return null;
    return { x: n.px, z: n.pz, a: vs[n.seg - 1], b: vs[n.seg], dist: n.dist, road: n.road };
  }
  // returns [[x,z], ...] from (x0,z0) to (x1,z1) along roads, or null
  // (OSM data cut at the map edge can leave one-way dead ends, so a second
  // try ignores one-way.)
  route(x0, z0, x1, z1) {
    const s = this.snap(x0, z0), t = this.snap(x1, z1);
    if (!s || !t) return null;
    return this.search(s, t, this.adj) || this.search(s, t, this.adjAny);
  }
  search(s, t, adj) {
    const P = this.pos, N = P.length;
    const h = (v) => Math.hypot(P[v][0] - t.x, P[v][1] - t.z);
    const g = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1);
    const open = new MinHeap();
    // start from both ends of the start segment (direction unknown)
    for (const v of [s.a, s.b]) {
      const d = Math.hypot(P[v][0] - s.x, P[v][1] - s.z);
      if (d < g[v]) { g[v] = d; open.push(v, d + h(v)); }
    }
    const goal = new Set([t.a, t.b]);
    let best = -1, bestCost = Infinity;
    while (open.size) {
      const [v, f] = open.pop();
      if (f >= bestCost) break;
      if (goal.has(v)) {
        const c = g[v] + Math.hypot(P[v][0] - t.x, P[v][1] - t.z);
        if (c < bestCost) { bestCost = c; best = v; }
      }
      for (const [w, d] of adj[v]) {
        const ng = g[v] + d;
        if (ng < g[w]) { g[w] = ng; from[w] = v; open.push(w, ng + h(w)); }
      }
    }
    if (best < 0) return null;
    const path = [[t.x, t.z]];
    for (let v = best; v >= 0; v = from[v]) path.push(P[v]);
    path.push([s.x, s.z]);
    path.reverse();
    return { path, metres: bestCost };
  }
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(val, key) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= k[i]) break; [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; i = p; }
  }
  pop() {
    const k = this.k, v = this.v, top = [v[0], k[0]];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      k[0] = lk; v[0] = lv; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; i = m;
      }
    }
    return top;
  }
}
