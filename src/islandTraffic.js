import { cumLengths } from './streets.js';
import { along } from './islandNet.js';
import { ISLAND_LOOK } from './config/island.js';
// The island roads around the player as a traffic graph (same shape as
// src/traffic.js buildGraph): the tile nets (src/islandNet.js) of the island
// tiles built in detail within radius m, joined across tile borders. Rebuilt
// when that set of tiles changes.
//
// Edge: { id, pts [[x,z]], cum, len, a, b, road, oneway, ys (height per
// point: ground or deck, plus the road lift), terrain: true, g (its graph),
// speed (factor on the car's cruise) }.
// Node: { x, z, y, out: [{e, dir}], deg, signal: false, cluster: -1, arms }.

const STEP = 8;
const SPEED = { motorway: 2.3, trunk: 1.8, primary: 1.25, secondary: 1.1, tertiary: 1, residential: 0.8, unclassified: 0.8, living_street: 0.55 };
const RANK = { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, residential: 1, unclassified: 1 };

export class IslandRoads {
  constructor(island, heightAt, radius = 1100){
    this.island = island; this.heightAt = heightAt; this.radius = radius;
    this.graph = { nodes: [], edges: [] }; this.sig = '';
  }
  // rebuild when the tiles near p change; returns true when it did
  update(){
    const want = [];
    for (const e of this.island.tiles.values()) if (e.d && e.d.net && e.detail && e.dist <= this.radius) want.push(e);
    const sig = want.map(e => e.k).sort().join('|');
    if (sig === this.sig) return false;
    this.sig = sig; this.graph = this.build(want);
    return true;
  }
  build(tiles){
    const H = this.heightAt, lift = ISLAND_LOOK.roadLift;
    const nodes = [], edges = [], G = { nodes, edges };
    const border = new Map();   // world key (0.5 m) -> node id
    const bkey = (x, z) => Math.round(x * 2) + ',' + Math.round(z * 2);
    const borderNode = (x, z) => {
      const i = Math.round(x * 2), j = Math.round(z * 2);
      for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) { const id = border.get(a + ',' + b); if (id !== undefined) return id; }
      const id = nodes.length; nodes.push({ x, z, y: 0, out: [], deg: 0, signal: false, cluster: -1, arms: 0 }); border.set(bkey(x, z), id); return id;
    };
    for (const e of tiles) {
      const t = e.d, cx = t.cx, cz = t.cz, net = t.net, local = new Map();
      const nodeOf = i => {
        let id = local.get(i); if (id !== undefined) return id;
        const N = net.nodes[i], x = cx + N.x, z = cz + N.z;
        if (N.border) id = borderNode(x, z);
        else { id = nodes.length; nodes.push({ x, z, y: 0, out: [], deg: 0, signal: false, cluster: -1, arms: N.arms }); }
        local.set(i, id); return id;
      };
      for (const L of net.lines) {
        const road = { w: L.w, oneway: L.oneway, highway: L.type + (L.link ? '_link' : ''), main: true, bridge: L.bridge, rank: RANK[L.type] || 0 };
        for (let c = 0; c + 1 < L.cuts.length; c++) {
          const s0 = L.cuts[c].s, s1 = L.cuts[c + 1].s; if (s1 - s0 < 1) continue;
          const m = Math.max(1, Math.ceil((s1 - s0) / STEP)), pts = [], ys = [];
          for (let i = 0; i <= m; i++) {
            const s = s0 + (s1 - s0) * i / m, a = along(L.pts, L.cum, s), x = cx + a.x, z = cz + a.z;
            let y = H(x, z);
            if (L.dk) y = Math.max(y, L.dk[a.k] + (L.dk[a.k + 1] - L.dk[a.k]) * a.f);
            pts.push([x, z]); ys.push(y + lift + (road.rank || 0) * 0.012);
          }
          const cum = cumLengths(pts), len = cum[cum.length - 1];
          const ea = nodeOf(L.cuts[c].n), eb = nodeOf(L.cuts[c + 1].n);
          const ed = { id: edges.length, pts, cum, len, a: ea, b: eb, road, oneway: L.oneway, ys, terrain: true, g: G, speed: SPEED[L.type] || 1 };
          edges.push(ed);
          nodes[ea].out.push({ e: ed, dir: 1 }); nodes[ea].deg++;
          if (!L.oneway) nodes[eb].out.push({ e: ed, dir: -1 });
          nodes[eb].deg++;
          nodes[ea].y = ys[0]; nodes[eb].y = ys[ys.length - 1];
        }
      }
    }
    for (const ed of edges) ed.deadRamp = ed.oneway && /_link$/.test(ed.road.highway) && !nodes[ed.b].out.some(o => o.e !== ed);
    return G;
  }
}
// height of an island edge at distance s
export function edgeHeight(e, s){
  const c = e.cum, n = c.length; if (s <= 0) return e.ys[0]; if (s >= c[n - 1]) return e.ys[n - 1];
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= s) lo = m; else hi = m; }
  const f = (s - c[lo]) / (c[hi] - c[lo] || 1e-9); return e.ys[lo] + (e.ys[hi] - e.ys[lo]) * f;
}
