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
        h:r.h ?? null, pts, main:MAIN_CLASSES.has(r.hw), drivable:DRIVABLE.has(r.hw) };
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
