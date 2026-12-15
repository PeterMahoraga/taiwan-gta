import * as THREE from 'three';
import { FACADE } from './config/buildings.js';
// Facade UVs that repeat per storey and per window bay instead of stretching
// one atlas tile over the whole building.
//  - uv.x = window bays / tileBays along each straight wall run, rounded so a
//    run holds a whole number of bays (windows end at the corners)
//  - uv.y = storeys counted from the ground (whole number at the roof line)
//  - tileRect (vec4 u0,v0,u1,v1) = the atlas tile of this building
// The facade material's shader wraps uv into the tile: ground floor uses the
// tile's bottom row once, upper floors repeat rows 2..6.

// Remove repeated points, the closing duplicate and collinear points.
// Returns null when fewer than 3 points or less than minArea remain.
export function cleanPolygon(poly){
  if(!poly||poly.length<3) return null;
  let pts=[];
  for(const p of poly){
    if(!Number.isFinite(p[0])||!Number.isFinite(p[1])) return null;
    const q=pts[pts.length-1];
    if(!q||Math.hypot(p[0]-q[0],p[1]-q[1])>FACADE.minEdge) pts.push([p[0],p[1]]);
  }
  while(pts.length>2){
    const a=pts[0], b=pts[pts.length-1];
    if(Math.hypot(a[0]-b[0],a[1]-b[1])<=FACADE.minEdge) pts.pop(); else break;
  }
  // drop collinear / spike points (repeat until stable)
  let changed=true;
  while(changed&&pts.length>=3){
    changed=false;
    for(let i=0;i<pts.length;i++){
      const a=pts[(i+pts.length-1)%pts.length], b=pts[i], c=pts[(i+1)%pts.length];
      const abx=b[0]-a[0], abz=b[1]-a[1], bcx=c[0]-b[0], bcz=c[1]-b[1];
      const cross=abx*bcz-abz*bcx, lab=Math.hypot(abx,abz), lbc=Math.hypot(bcx,bcz);
      // collinear (straight through) or a spike (doubles back): drop b
      if(Math.abs(cross)<=0.02*lab*lbc){ pts.splice(i,1); changed=true; break; }
    }
  }
  if(pts.length<3) return null;
  if(Math.abs(polyArea(pts))<FACADE.minArea) return null;
  return pts;
}
export function polyArea(p){
  let A=0; for(let i=0;i<p.length;i++){ const a=p[i], b=p[(i+1)%p.length]; A+=a[0]*b[1]-b[0]*a[1]; }
  return A/2;
}
// Per-edge facade u range. Edge i goes from point i to point i+1.
// Consecutive edges that turn less than runAngle form one wall run.
export function edgeURanges(pts){
  const n=pts.length, edges=[];
  for(let i=0;i<n;i++){
    const a=pts[i], b=pts[(i+1)%n];
    edges.push({len:Math.hypot(b[0]-a[0],b[1]-a[1]),ang:Math.atan2(b[1]-a[1],b[0]-a[0])});
  }
  const turn=(i)=>{ let d=edges[i].ang-edges[(i+n-1)%n].ang; while(d>Math.PI) d-=2*Math.PI; while(d<-Math.PI) d+=2*Math.PI; return Math.abs(d); };
  // start at a real corner so a run never wraps past index 0
  let start=0; for(let i=0;i<n;i++) if(turn(i)>=FACADE.runAngle){ start=i; break; }
  const ranges=new Array(n);
  let run=[];
  const flush=()=>{
    if(!run.length) return;
    const L=run.reduce((s,i)=>s+edges[i].len,0);
    const bays=Math.max(1,Math.round(L/FACADE.bayW)), k=bays/(L||1)/FACADE.tileBays;
    let s=0; for(const i of run){ ranges[i]=[s*k,(s+edges[i].len)*k]; s+=edges[i].len; }
    run=[];
  };
  for(let t=0;t<n;t++){
    const i=(start+t)%n;
    if(t>0&&turn(i)>=FACADE.runAngle) flush();
    run.push(i);
  }
  flush();
  return ranges;
}
export function storeys(height){
  return height>=2.5?Math.max(1,Math.round(height/FACADE.floorH)):height/FACADE.floorH;
}
export function setTileRect(g,tile){
  const n=g.attributes.position.count, a=new Float32Array(n*4);
  for(let i=0;i<n;i++){ a[i*4]=tile.u0; a[i*4+1]=tile.v0; a[i*4+2]=tile.u1; a[i*4+3]=tile.v1; }
  g.setAttribute('tileRect',new THREE.BufferAttribute(a,4));
  return g;
}
// GLSL: wrap (bays, storeys) into the building's atlas tile. textureGrad with
// the unwrapped derivatives keeps mipmaps continuous across the wrap seams.
const FRAG_HEAD = /* glsl */`
varying vec4 vTileRect;
vec2 facadeUV(vec2 t){
  float fu = fract(t.x);
  float f = max(t.y, 0.0);
  float row = f < 1.0 ? f : 1.0 + mod(f - 1.0, ${(FACADE.tileFloors-1).toFixed(1)});
  return vec2(mix(vTileRect.x, vTileRect.z, fu), mix(vTileRect.y, vTileRect.w, row / ${FACADE.tileFloors.toFixed(1)}));
}
vec2 facadeGradScale(){ return vec2(vTileRect.z - vTileRect.x, (vTileRect.w - vTileRect.y) / ${FACADE.tileFloors.toFixed(1)}); }
`;
// Gradients are scaled by 0.75 (a mip bias of about -0.4): explicit-gradient
// sampling gets no anisotropic filtering on some drivers, so grazing-angle
// walls picked a mip level too coarse and smeared (r14). The scale keeps
// the seam continuity textureGrad was chosen for.
const MAP_FRAG = /* glsl */`
#ifdef USE_MAP
  vec4 sampledDiffuseColor = textureGrad( map, facadeUV( vMapUv ), dFdx( vMapUv ) * facadeGradScale() * 0.75, dFdy( vMapUv ) * facadeGradScale() * 0.75 );
  diffuseColor *= sampledDiffuseColor;
#endif
`;
const EMIT_FRAG = /* glsl */`
#ifdef USE_EMISSIVEMAP
  vec4 emissiveColor = textureGrad( emissiveMap, facadeUV( vEmissiveMapUv ), dFdx( vEmissiveMapUv ) * facadeGradScale() * 0.75, dFdy( vEmissiveMapUv ) * facadeGradScale() * 0.75 );
  totalEmissiveRadiance *= emissiveColor.rgb;
#endif
`;
export function patchFacadeShader(shader){
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec4 tileRect;\nvarying vec4 vTileRect;')
    .replace('#include <uv_vertex>', '#include <uv_vertex>\nvTileRect = tileRect;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\n' + FRAG_HEAD)
    .replace('#include <map_fragment>', MAP_FRAG)
    .replace('#include <emissivemap_fragment>', EMIT_FRAG);
  return shader;
}
export function makeFacadeMaterial(params){
  const m = new THREE.MeshStandardMaterial(params);
  m.onBeforeCompile = patchFacadeShader;
  m.customProgramCacheKey = () => 'facade-v1';
  return m;
}
