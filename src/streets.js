import * as THREE from 'three';
// OSM street network (public/data/network.json, made by tools/build-streets.mjs).
// Replaces the old hand-placed MAIN_ROADS: nearest-road queries (location bar,
// arcade frontage), minimap, traffic graph and road markings all read this.
export const MAIN_CLASSES = new Set(['trunk','primary','secondary','tertiary',
  'trunk_link','primary_link','secondary_link','tertiary_link']);
export const DRIVABLE = new Set([...MAIN_CLASSES,'motorway','motorway_link','residential',
  'unclassified','living_street','service']);
const CELL = 64;

export class StreetNetwork{
  constructor(data){
    this.data = data;
    this.roads = data.roads.map((r, i) => {
      const pts = [];
      for(let k = 0; k < r.p.length; k += 2) pts.push([r.p[k], r.p[k+1]]);
      return { idx:i, id:r.id, name:r.name, highway:r.hw, lanes:r.lanes ?? null, w:r.w,
        sw:r.sw ?? 0, oneway:!!r.oneway, bridge:!!r.bridge, layer:r.layer ?? 0,
        h:r.h ?? null, kind:r.kind ?? null, stairs:!!r.stairs, pts, main:MAIN_CLASSES.has(r.hw), drivable:DRIVABLE.has(r.hw) };
    });
    this.nodes = data.nodes.map(n => ({ x:n.x, z:n.z, a:n.a }));
    this.surfaces = new Map((data.surfaces || []).map(s => [s.cx + ',' + s.cz, s.file]));
    // spatial grid of segments: key -> [roadIdx, segIdx]
    this.grid = new Map();
    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
    for(const r of this.roads){
      for(let i = 1; i < r.pts.length; i++){
        const a = r.pts[i-1], b = r.pts[i];
        minX = Math.min(minX, a[0], b[0]); maxX = Math.max(maxX, a[0], b[0]);
        minZ = Math.min(minZ, a[1], b[1]); maxZ = Math.max(maxZ, a[1], b[1]);
        const pad = r.w / 2 + r.sw;
        const x0 = Math.floor((Math.min(a[0], b[0]) - pad) / CELL), x1 = Math.floor((Math.max(a[0], b[0]) + pad) / CELL);
        const z0 = Math.floor((Math.min(a[1], b[1]) - pad) / CELL), z1 = Math.floor((Math.max(a[1], b[1]) + pad) / CELL);
        for(let gx = x0; gx <= x1; gx++) for(let gz = z0; gz <= z1; gz++){
          const k = gx + ',' + gz;
          if(!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push([r.idx, i]);
        }
      }
    }
    this.bounds = { minX, maxX, minZ, maxZ };
  }
  // Nearest road segment. filter(road) -> bool. Searches rings of grid cells.
  nearest(x, z, filter = r => r.main && !r.bridge, maxDist = 600){
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL);
    let best = null;
    const seen = new Set();
    for(let ring = 0; ring * CELL <= maxDist + CELL; ring++){
      for(let dx = -ring; dx <= ring; dx++) for(let dz = -ring; dz <= ring; dz++){
        if(Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
        const list = this.grid.get((gx + dx) + ',' + (gz + dz));
        if(!list) continue;
        for(const [ri, si] of list){
          const sk = ri * 4096 + si;
          if(seen.has(sk)) continue; seen.add(sk);
          const r = this.roads[ri];
          if(!filter(r)) continue;
          const a = r.pts[si-1], b = r.pts[si];
          const ex = b[0] - a[0], ez = b[1] - a[1], len2 = ex*ex + ez*ez || 1e-9;
          const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / len2));
          const px = a[0] + ex * t, pz = a[1] + ez * t;
          const d = Math.hypot(x - px, z - pz);
          if(!best || d < best.dist){
            const L = Math.sqrt(len2);
            best = { dist:d, road:r, px, pz, dirX:ex / L, dirZ:ez / L, seg:si, t };
          }
        }
      }
      // once something is found, one more ring guarantees correctness
      if(best && best.dist < ring * CELL) break;
    }
    return best || { dist:1e9, road:null, px:x, pz:z, dirX:1, dirZ:0 };
  }
  // Is (x,z) on the carriageway of a road that runs across direction
  // (dx,dz)? Parallel roads (the other half of a dual carriageway) don't count.
  crossingAt(x, z, dx, dz, exclude){
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL);
    for(let ox = -1; ox <= 1; ox++) for(let oz = -1; oz <= 1; oz++){
      const list = this.grid.get((gx + ox) + ',' + (gz + oz));
      if(!list) continue;
      for(const [ri, si] of list){
        const r = this.roads[ri];
        if(r === exclude || !r.drivable || r.bridge) continue;
        const a = r.pts[si-1], b = r.pts[si];
        const ex = b[0] - a[0], ez = b[1] - a[1], L = Math.hypot(ex, ez) || 1e-9;
        if(Math.abs((ex * dx + ez * dz) / L) > 0.8) continue;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / (L * L)));
        if(Math.hypot(x - a[0] - ex * t, z - a[1] - ez * t) <= r.w / 2 + 0.3) return true;
      }
    }
    return false;
  }
  // Is (x,z) on a carriageway? Returns the road or null.
  roadAt(x, z){
    const n = this.nearest(x, z, r => r.drivable && !r.bridge, 40);
    return n.road && n.dist <= n.road.w / 2 ? n.road : null;
  }
}

let current = null;
export const setNetwork = net => { current = net; };
export const getNetwork = () => current;
export async function loadNetwork(url = 'data/network.json'){
  const data = await (await fetch(url)).json();
  current = new StreetNetwork(data);
  return current;
}

// Point + tangent at arc length s along a polyline (cumulative lengths given).
export function pointAt(pts, cum, s){
  s = Math.max(0, Math.min(cum[cum.length-1], s));
  let i = 1;
  while(i < cum.length - 1 && cum[i] < s) i++;
  const a = pts[i-1], b = pts[i];
  const seg = cum[i] - cum[i-1] || 1e-6, t = (s - cum[i-1]) / seg;
  const dx = (b[0] - a[0]) / seg, dz = (b[1] - a[1]) / seg;
  return { x:a[0] + (b[0] - a[0]) * t, z:a[1] + (b[1] - a[1]) * t, dx, dz, i };
}
export function cumLengths(pts){
  const c = [0];
  for(let i = 1; i < pts.length; i++) c.push(c[i-1] + Math.hypot(pts[i][0] - pts[i-1][0], pts[i][1] - pts[i-1][1]));
  return c;
}

// ---- placement helpers (parked cars, pedestrians) ---------------------------
// Kerb-side parking spots along OSM drivable roads near (x0,z0): right-hand
// side faces the road direction, left-hand side faces against it. Skips the
// first/last 14 m of each road (junctions) and anything on another carriageway.
export function curbSpots(x0,z0,radius,max,spacing=7.5){
  const net=current; if(!net) return [];
  const out=[];
  const roads=net.roads.filter(r=>r.drivable&&!r.bridge&&r.sw>0&&r.w>=6&&r.highway!=='service')
    .map(r=>({r,d:Math.min(...r.pts.map(p=>Math.hypot(p[0]-x0,p[1]-z0)))}))
    .filter(o=>o.d<radius).sort((a,b)=>a.d-b.d);
  for(const {r} of roads){
    const cum=cumLengths(r.pts), L=cum[cum.length-1];
    for(let s=14;s<L-14&&out.length<max*4;s+=spacing){
      const p=pointAt(r.pts,cum,s);
      if(Math.hypot(p.x-x0,p.z-z0)>radius) continue;
      for(const side of r.oneway?[1]:[1,-1]){
        const off=r.w/2-1.15;
        const x=p.x-p.dz*off*side, z=p.z+p.dx*off*side;
        const other=net.nearest(x,z,o=>o.drivable&&!o.bridge&&o!==r,30);
        if(other.road&&other.dist<other.road.w/2+3) continue;
        out.push({x,z,ry:Math.atan2(p.dx*side,p.dz*side),d:Math.hypot(x-x0,z-z0),road:r});
      }
    }
  }
  return out.sort((a,b)=>a.d-b.d);
}
// Sidewalk walking lines: centre line of the sidewalk on each side of the
// named roads that have one, near (x0,z0).
export function sidewalkLines(x0,z0,radius){
  const net=current; if(!net) return [];
  const lines=[];
  for(const r of net.roads){
    if(r.sw<1.5||r.bridge||!r.drivable) continue;
    if(Math.min(...r.pts.map(p=>Math.hypot(p[0]-x0,p[1]-z0)))>radius) continue;
    const cum=cumLengths(r.pts);
    for(const side of [1,-1]) lines.push({road:r,cum,len:cum[cum.length-1],off:(r.w/2+r.sw/2)*side});
  }
  return lines;
}

// ---- surfaces (per-chunk paving polygons) -----------------------------------
// ring = [x,z,x,z,...]; polygon = [outer, hole...]. Shape plane uses (x,-z)
// then rotateX(-PI/2) so it lies on the ground (same as building footprints).
function ringToPath(ring, path){
  for(let i = 0; i < ring.length; i += 2){
    if(i === 0) path.moveTo(ring[0], -ring[1]); else path.lineTo(ring[i], -ring[i+1]);
  }
  return path;
}
export function polygonShapes(polys){
  const shapes = [];
  for(const poly of polys){
    if(!poly[0] || poly[0].length < 6) continue;
    const s = ringToPath(poly[0], new THREE.Shape());
    for(let h = 1; h < poly.length; h++) if(poly[h].length >= 6) s.holes.push(ringToPath(poly[h], new THREE.Path()));
    shapes.push(s);
  }
  return shapes;
}
// Flat ground layer at height y, world-space planar UVs (metres / uvScale).
export function flatSurface(polys, y, uvScale = 1){
  const shapes = polygonShapes(polys);
  if(!shapes.length) return null;
  const g = new THREE.ShapeGeometry(shapes, 1);
  g.rotateX(-Math.PI / 2);
  g.translate(0, y, 0);
  worldUV(g, uvScale);
  return g;
}
// Raised slab (sidewalk) from y0 to y0+h: top + curb faces, world UVs on top,
// curb faces get u = along-edge distance, v = height.
export function raisedSurface(polys, y0, h, uvScale = 1){
  const shapes = polygonShapes(polys);
  if(!shapes.length) return null;
  const g = new THREE.ExtrudeGeometry(shapes, { depth:h, bevelEnabled:false, curveSegments:1 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, y0, 0);
  worldUV(g, uvScale);
  return g;
}
function worldUV(g, s){
  const p = g.attributes.position, n = g.attributes.normal;
  const uv = new Float32Array(p.count * 2);
  for(let i = 0; i < p.count; i++){
    const ny = n ? Math.abs(n.getY(i)) : 1;
    if(ny > 0.5){ uv[i*2] = p.getX(i) / s; uv[i*2+1] = p.getZ(i) / s; }
    else { uv[i*2] = (p.getX(i) + p.getZ(i)) / s; uv[i*2+1] = p.getY(i) / s; }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
export async function loadSurfaces(net, cx, cz){
  const file = net && net.surfaces.get(cx + ',' + cz);
  if(!file) return null;
  return (await fetch('data/surfaces/' + file)).json();
}

// ---- road markings (per chunk, one vertex-coloured mesh) ---------------------
// Lane lines from OSM width/lanes/oneway; at junctions of 3+ arms: zebra
// crossing, stop line on the approach half and a 機車待轉區 box. Only
// markings whose start lies inside `b` are emitted (chunk ownership).
const WHITE = [0.92, 0.92, 0.9], YELLOW = [0.95, 0.75, 0.15];
let junctionCache = null;
function junctions(net){
  if(junctionCache && junctionCache.net === net) return junctionCache.map;
  const map = new Map(); // roadIdx -> [{i, s, clear, arms}]
  for(const n of net.nodes){
    const arms = n.a.reduce((k, [ri, vi]) => { const r = net.roads[ri];
      if(!r || !r.drivable || r.bridge) return k;
      return k + (vi === 0 || vi === r.pts.length - 1 ? 1 : 2); }, 0);
    if(arms < 3) continue;
    for(const [ri, vi] of n.a){
      const others = n.a.filter(([o]) => o !== ri).map(([o]) => net.roads[o]).filter(r => r && r.drivable && !r.bridge);
      const clear = Math.max(3, ...others.map(r => r.w / 2 + (r.sw ? 1.5 : 1)));
      if(!map.has(ri)) map.set(ri, []);
      map.get(ri).push({ i:vi, clear, arms, main:others.some(r => r.main) });
    }
  }
  junctionCache = { net, map };
  return map;
}
export function buildMarkings(net, b){
  const pos = [], col = [];
  const inB = (x, z) => x >= b.minX && x < b.maxX && z >= b.minZ && z < b.maxZ;
  const quad = (p, q, offA, offB, c) => {        // p,q = pointAt results; offsets across
    const nA = [-p.dz, p.dx], nB = [-q.dz, q.dx];
    const v = [[p.x + nA[0]*offA, p.z + nA[1]*offA], [p.x + nA[0]*offB, p.z + nA[1]*offB],
               [q.x + nB[0]*offB, q.z + nB[1]*offB], [q.x + nB[0]*offA, q.z + nB[1]*offA]];
    for(const k of [0, 1, 2, 0, 2, 3]){ pos.push(v[k][0], 0.012, v[k][1]); col.push(...c); }
  };
  const J = junctions(net);
  for(const r of net.roads){
    if(!r.drivable || r.bridge || r.w < 5.5 || r.highway === 'service') continue;
    const cum = r.cum || (r.cum = cumLengths(r.pts)), L = cum[cum.length - 1];
    let any = false;
    for(const p of r.pts) if(p[0] >= b.minX - 40 && p[0] < b.maxX + 40 && p[1] >= b.minZ - 40 && p[1] < b.maxZ + 40){ any = true; break; }
    if(!any) continue;
    const js = (J.get(r.idx) || []).map(j => ({ ...j, s:cum[j.i] }));
    const half0 = r.w / 2;
    // true when a cross-section of this road at s touches another carriageway
    const crossesOther = s => {
      if(s < 0 || s > L) return true;
      const p = pointAt(r.pts, cum, s);
      for(const o of [-half0, 0, half0]){
        if(net.crossingAt(p.x - p.dz * o, p.z + p.dx * o, p.dx, p.dz, r)) return true;
      }
      return false;
    };
    const blocked = s => js.some(j => Math.abs(s - j.s) < j.clear + 4) || crossesOther(s);
    // longitudinal lines
    const lines = [];
    const half = r.w / 2;
    if(r.oneway){
      const n = Math.max(1, Math.round(r.w / 3.3));
      for(let k = 1; k < n; k++) lines.push({ off:-half + k * r.w / n, w:0.12, dash:4, gap:6, c:WHITE });
    }else if(r.w >= 7){
      lines.push({ off:-0.12, w:0.12, dash:0, c:YELLOW }, { off:0.12, w:0.12, dash:0, c:YELLOW });
      const per = Math.max(1, Math.round(half / 3.3));
      for(let k = 1; k < per; k++) for(const sd of [1, -1])
        lines.push({ off:sd * k * half / per, w:0.12, dash:4, gap:6, c:WHITE });
    }
    if(r.main) for(const sd of [1, -1]) lines.push({ off:sd * (half - 0.35), w:0.15, dash:0, c:WHITE });
    for(const ln of lines){
      const step = ln.dash ? ln.dash + ln.gap : 6;
      for(let s = 0; s < L - 0.5; s += step){
        const e = Math.min(L, s + (ln.dash || step));
        if(blocked(s) || blocked(e)) continue;
        const p = pointAt(r.pts, cum, s);
        if(!inB(p.x, p.z)) continue;
        quad(p, pointAt(r.pts, cum, e), ln.off - ln.w / 2, ln.off + ln.w / 2, ln.c);
      }
    }
    // junction furniture on each arm of this road
    for(const j of js){
      for(const dir of [1, -1]){
        if((dir < 0 && j.i === 0) || (dir > 0 && j.i === r.pts.length - 1)) continue;
        // zebra band: first 3 m stretch past the junction box that touches
        // no other carriageway (dual carriageways make big boxes)
        let sz0 = j.s + dir * Math.min(j.clear, 4);
        while(Math.abs(sz0 - j.s) < 40 && (crossesOther(sz0) || crossesOther(sz0 + dir * 3))) sz0 += dir;
        const sz1 = sz0 + dir * 3;
        if(Math.abs(sz0 - j.s) >= 40 || sz1 < 0 || sz1 > L || sz0 < 0 || sz0 > L) continue;
        const jClear = Math.abs(sz0 - j.s);
        const a = pointAt(r.pts, cum, Math.min(sz0, sz1)), c2 = pointAt(r.pts, cum, Math.max(sz0, sz1));
        if(!inB(a.x, a.z)) continue;
        if(r.w >= 6){
          for(let o = -half + 0.5; o < half - 0.4; o += 1.0) quad(a, c2, o, o + 0.5, WHITE);
          // stop line across the approach half (cars head toward the node)
          const st = j.s + dir * (jClear + 4.5);
          if(st > 0 && st < L){
            const ps = pointAt(r.pts, cum, st), ps2 = pointAt(r.pts, cum, st + dir * 0.4);
            const [o0, o1] = r.oneway ? (dir > 0 ? [0, 0] : [-half, half]) : (dir > 0 ? [-half, 0] : [0, half]);
            if(o1 > o0) quad(dir > 0 ? ps : ps2, dir > 0 ? ps2 : ps, o0 + 0.2, o1 - 0.2, WHITE);
          }
        }
        // 機車待轉區: box just inside the junction on the outgoing right side
        // 機車待轉區: box for traffic waiting to cross, on the approach side
        // between the zebra and the junction core, at the right curb.
        if(j.main && r.main && r.w >= 7 && !(r.oneway && dir > 0)){
          const s0 = j.s + dir * (jClear - 3.2), s1 = j.s + dir * (jClear - 0.4);
          if(s0 < 0 || s1 < 0 || s0 > L || s1 > L) continue;
          const oc = -dir * (half - 2.2), o0 = oc - 1.5, o1 = oc + 1.5;
          const pm = pointAt(r.pts, cum, (s0 + s1) / 2);
          if(net.crossingAt(pm.x - pm.dz * oc, pm.z + pm.dx * oc, pm.dx, pm.dz, r)) continue;
          const p0 = pointAt(r.pts, cum, Math.min(s0, s1)), p1 = pointAt(r.pts, cum, Math.max(s0, s1));
          quad(p0, p1, o0, o0 + 0.15, WHITE); quad(p0, p1, o1 - 0.15, o1, WHITE);
          const e0 = pointAt(r.pts, cum, Math.min(s0, s1) + 0.15), e1 = pointAt(r.pts, cum, Math.max(s0, s1) - 0.15);
          quad(p0, e0, o0, o1, WHITE); quad(e1, p1, o0, o1, WHITE);
          // scooter glyph: two short bars inside the box
          const g0 = pointAt(r.pts, cum, (s0 + s1) / 2 - 0.6), g1 = pointAt(r.pts, cum, (s0 + s1) / 2 + 0.6);
          quad(g0, g1, oc - 0.08, oc + 0.08, WHITE);
        }
      }
    }
  }
  return { pos, col };
}
