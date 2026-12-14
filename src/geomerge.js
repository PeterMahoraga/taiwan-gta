import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
// mergeGeometries(list, true) makes ONE group per input geometry
// (materialIndex 0,1,2,... by input order) and drops each input's own groups.
// With a 2-material array [roof, facade] only the first two buildings of a
// chunk rendered. This helper keeps each input's own material groups instead:
// every input is split by its groups, pieces are merged per materialIndex,
// and the result has exactly one group per material (index 0..nMaterials-1).

// Slice vertices [start, start+count) of a non-indexed geometry.
function sliceRange(geo, start, count){
  const out = new THREE.BufferGeometry();
  for(const name of Object.keys(geo.attributes)){
    const a = geo.attributes[name], s = a.itemSize;
    out.setAttribute(name, new THREE.BufferAttribute(
      a.array.slice(start*s, (start+count)*s), s, a.normalized));
  }
  return out;
}

// Split one geometry into per-material pieces: returns Map(materialIndex -> geometry[]).
export function splitByGroups(geo, nMaterials){
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pieces = new Map();
  const total = g.attributes.position.count;
  const groups = g.groups.length ? g.groups : [{ start:0, count:total, materialIndex:0 }];
  for(const gr of groups){
    const mi = Math.min(nMaterials-1, Math.max(0, gr.materialIndex ?? 0));
    const count = Math.min(gr.count, total - gr.start);
    if(count <= 0) continue;
    if(!pieces.has(mi)) pieces.set(mi, []);
    pieces.get(mi).push(sliceRange(g, gr.start, count));
  }
  return pieces;
}

// Merge many multi-material geometries into one geometry whose groups map
// 1:1 to the material array: group k has materialIndex k (empty ones skipped).
export function mergeByMaterial(geos, nMaterials){
  const buckets = Array.from({ length:nMaterials }, () => []);
  for(const geo of geos){
    for(const [mi, list] of splitByGroups(geo, nMaterials)) buckets[mi].push(...list);
  }
  const merged = new THREE.BufferGeometry();
  const parts = [];
  for(let mi=0; mi<nMaterials; mi++){
    if(!buckets[mi].length) continue;
    const m = mergeGeometries(buckets[mi], false);
    if(m) parts.push({ mi, geo:m });
  }
  if(!parts.length) return null;
  const all = mergeGeometries(parts.map(p => p.geo), false);
  let start = 0;
  for(const p of parts){
    const n = p.geo.attributes.position.count;
    merged.addGroup(start, n, p.mi);
    start += n;
  }
  for(const name of Object.keys(all.attributes)) merged.setAttribute(name, all.attributes[name]);
  merged.computeBoundingSphere();
  return merged;
}
