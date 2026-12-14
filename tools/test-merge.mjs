// Unit test: merging building geometries must keep materialIndex in {0,1}.
// Regression for the invisible-buildings bug (mergeGeometries useGroups=true
// gave materialIndex 0..N-1, so only 2 buildings per chunk had a material).
import * as THREE from 'three';
import { mergeByMaterial } from '../src/geomerge.js';
let fail = 0;
const check = (name, ok, detail='') => { console.log(`${ok?'PASS':'FAIL'}  ${name}${detail?'  — '+detail:''}`); if(!ok) fail++; };
const geos = [];
let wallVerts = 0, capVerts = 0;
for(let i=0;i<10;i++){
  const s = new THREE.Shape();
  const w = 8+i, d = 6+i%3;
  s.moveTo(0,0); s.lineTo(w,0); s.lineTo(w,d); s.lineTo(0,d);
  const g = new THREE.ExtrudeGeometry(s, { depth:10+i*3, bevelEnabled:false });
  g.rotateX(-Math.PI/2); g.translate(i*30,0,0);
  for(const gr of g.groups) (gr.materialIndex===0 ? (capVerts+=gr.count) : (wallVerts+=gr.count));
  geos.push(g);
}
const merged = mergeByMaterial(geos, 2);
const mis = merged.groups.map(g => g.materialIndex);
check('merge 10 buildings: every group materialIndex ∈ {0,1}', mis.every(m => m===0||m===1), 'groups='+JSON.stringify(mis));
check('exactly 2 groups (roof, facade)', merged.groups.length===2);
const total = merged.attributes.position.count;
const covered = merged.groups.reduce((a,g)=>a+g.count,0);
check('groups cover every vertex', covered===total, `${covered}/${total}`);
const g0 = merged.groups.find(g=>g.materialIndex===0), g1 = merged.groups.find(g=>g.materialIndex===1);
check('roof group keeps all cap vertices', g0 && g0.count===capVerts, `${g0&&g0.count}/${capVerts}`);
check('facade group keeps all wall vertices', g1 && g1.count===wallVerts, `${g1&&g1.count}/${wallVerts}`);
// all 10 buildings present: bounding box spans x from 0 to last building
merged.computeBoundingBox();
check('all 10 buildings in merged geometry', merged.boundingBox.max.x > 270, 'maxX='+merged.boundingBox.max.x.toFixed(1));
// real OSM chunk: every building of chunk_0_0 must end up in group 0 or 1
{
  const { readFileSync } = await import('node:fs');
  const { decodeChunk } = await import('../src/chunkbin.js');
  const { extrudeFootprint } = await import('../src/city.js');
  const buf = readFileSync(new URL('../public/data/chunks/chunk_0_0.bin', import.meta.url));
  const data = decodeChunk(buf.buffer.slice(buf.byteOffset, buf.byteOffset+buf.byteLength));
  const tile = { u0:0, u1:1, v0:0, v1:1 };
  const list = []; let verts = 0;
  for(const b of data.buildings){
    if(!b.polygon || b.polygon.length<3) continue;
    try{ const g = extrudeFootprint(b.polygon, 12, tile); list.push(g); verts += g.attributes.position.count; }catch(e){}
  }
  const m = mergeByMaterial(list, 2);
  check(`real chunk_0_0: ${list.length} buildings merged, groups ∈ {0,1}`,
    m.groups.every(g => g.materialIndex===0||g.materialIndex===1) && m.groups.length===2,
    JSON.stringify(m.groups.map(g=>g.materialIndex)));
  check('real chunk_0_0: no vertex lost', m.attributes.position.count===verts, `${m.attributes.position.count}/${verts}`);
}
console.log(fail ? `\n${fail} FAIL` : '\nall PASS');
process.exit(fail?1:0);
