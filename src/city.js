import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildingAtlas, atlasTileUV, ARCHETYPES, roofTexture, roadTexture,
         sidewalkTexture, grassTexture, signTexture, signAtlas, shopTexture,
         glowTexture, facadeTexture, concreteTexture } from './textures.js';
import { decodeChunk } from './chunkbin.js';
import { mergeByMaterial } from './geomerge.js';
import { waterMaterial } from './waterSurface.js';
import { cleanPolygon, edgeURanges, storeys, setTileRect, makeFacadeMaterial } from './facade.js';
import { pbrOptions } from './pbr.js';
import { treeGeometry, treeMaterial, leafColor } from './trees.js';
import { TREES } from './config/trees.js';
import { scooterGeometry, scooterMaterial } from './scooter.js';
import { kenneyLoader } from './playercar.js';
import { getNetwork, loadSurfaces, flatSurface, raisedSurface, cumLengths, pointAt, buildMarkings } from './streets.js';
// Self-made procedural city streamed from OSM binary chunks (TGC1).
// Buildings: OSM footprint extruded, archetype (20) x variant (4) chosen by
// OSM type / levels / area / street frontage, all sharing ONE atlas material.
// LOD: near = facade+roof+arcade+details, mid = facade+roof,
// far = merged impostor boxes (single flat material). Chunks load/unload
// around the player; colliders are only created for near chunks.
let seed=1234; const rnd=()=>{ seed=(seed*16807)%2147483647; return seed/2147483647; };
const hash=n=>{ let x=(n^0x9e3779b9)>>>0; x=Math.imul(x^(x>>>16),0x45d9f3b);
  x=Math.imul(x^(x>>>16),0x45d9f3b); return ((x^(x>>>16))>>>0)/4294967296; };

// Main roads come from OSM (network.json via src/streets.js); the old
// hand-placed MAIN_ROADS grid is gone. distToMainRoad -> nearest
// primary/secondary/tertiary/trunk segment (spatial grid).
export function distToMainRoad(x,z){
  const net=getNetwork();
  if(!net) return {dist:1e9,road:null};
  const n=net.nearest(x,z);
  return {dist:n.dist,road:n.road,px:n.px,pz:n.pz,dirX:n.dirX,dirZ:n.dirZ};
}
function ribbon(points,width,y=0.03){
  const pos=[],uv=[],idx=[]; let dist=0;
  for(let i=0;i<points.length;i++){
    const p=points[i], q=points[Math.min(i+1,points.length-1)], o=points[Math.max(i-1,0)];
    let dx=q[0]-o[0],dz=q[1]-o[1]; const len=Math.hypot(dx,dz)||1; dx/=len; dz/=len;
    if(i>0) dist+=Math.hypot(p[0]-points[i-1][0],p[1]-points[i-1][1]);
    pos.push(p[0]-dz*width/2,y,p[1]+dx*width/2, p[0]+dz*width/2,y,p[1]-dx*width/2);
    uv.push(0,dist/14,1,dist/14);
    if(i>0){ const a=(i-1)*2; idx.push(a,a+1,a+2,a+1,a+3,a+2); }
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx); g.computeVertexNormals(); return g;
}
// Building / slab extrusion. With `tile` the side walls get facade UVs in
// (bays, storeys) plus a tileRect attribute for the facade shader (see
// src/facade.js); without it every face gets planar world UVs (water).
export function extrudeFootprint(poly,height,tile){
  const pts=cleanPolygon(poly);
  if(!pts) throw new Error('degenerate footprint');
  const shape=new THREE.Shape();
  pts.forEach((p,i)=>{ if(i===0) shape.moveTo(p[0],-p[1]); else shape.lineTo(p[0],-p[1]); });
  const n=pts.length, key=(x,y)=>Math.round(x*100)+','+Math.round(y*100);
  const idx=new Map(); pts.forEach((p,i)=>idx.set(key(p[0],-p[1]),i));
  const ranges=tile?edgeURanges(pts):null, floors=storeys(height);
  const uvGen={
    generateTopUV:(g,v,a,b,c)=>[a,b,c].map(i=>new THREE.Vector2(v[i*3]/16,v[i*3+1]/16)),
    generateSideWallUV:(g,v,a,b,c,d)=>{
      if(!ranges) return [a,b,c,d].map(i=>new THREE.Vector2((v[i*3]+v[i*3+1])/16,v[i*3+2]/16));
      // a,d lie on one contour point, b,c on the neighbouring one
      const ia=idx.get(key(v[a*3],v[a*3+1])), ib=idx.get(key(v[b*3],v[b*3+1]));
      let ua=0, ub=1;
      if(ia!==undefined&&ib!==undefined){
        // edge e runs from point e to point e+1
        const fwd=(ia+1)%n===ib, e=fwd?ia:ib, r=ranges[e];
        if(fwd){ ua=r[0]; ub=r[1]; } else { ua=r[1]; ub=r[0]; }
      }
      const fl=i=>Math.max(0,v[i*3+2])/height*floors;
      return [new THREE.Vector2(ua,fl(a)),new THREE.Vector2(ub,fl(b)),
              new THREE.Vector2(ub,fl(c)),new THREE.Vector2(ua,fl(d))];
    },
  };
  const g=new THREE.ExtrudeGeometry(shape,{depth:height,bevelEnabled:false,UVGenerator:uvGen});
  g.rotateX(-Math.PI/2);
  if(tile) setTileRect(g,tile);
  return g;
}
// Vertex-colour ambient occlusion: walls darken toward the ground (0.55 at
// street level, full brightness from 4 m up). Roofs stay 1.
export function addWallAO(g){
  const pos=g.attributes.position, c=new Float32Array(pos.count*3);
  for(let i=0;i<pos.count;i++){
    const t=Math.min(1,Math.max(0,pos.getY(i)/4)), v=0.55+0.45*t*(2-t);
    c[i*3]=c[i*3+1]=c[i*3+2]=v;
  }
  g.setAttribute('color',new THREE.BufferAttribute(c,3)); return g;
}
const boxGeo=(w,h,d,x,y,z,ry=0)=>{ const g=new THREE.BoxGeometry(w,h,d);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry).setPosition(x,y,z)); return g; };
const cylGeo=(r,h,x,y,z,seg=10)=>{ const g=new THREE.CylinderGeometry(r,r,h,seg);
  g.applyMatrix4(new THREE.Matrix4().setPosition(x,y,z)); return g; };

// --- archetype classification: OSM type + levels + area + frontage ---
export function classifyBuilding(b,levels,area,frontage){
  const t=b.building, h=hash(b.id);
  let a;
  if(t==='university'||t==='school'||t==='kindergarten') a=8;
  else if(t==='hospital'||t==='government'||t==='public') a=9;
  else if(t==='hotel') a=10;
  else if(t==='commercial'||t==='retail') a=levels>=10?4:11;
  else if(t==='temple'||t==='church') a=13;
  else if(t==='industrial'||t==='warehouse'||t==='service') a=14;
  else if(t==='parking') a=15;
  else if(t==='train_station'||t==='transportation') a=19;
  else if(t==='house'||t==='bungalow') a=h<0.5?6:18;
  else if(levels>=18) a=h<0.55?4:16;
  else if(levels>=12) a=[3,4,16,2][Math.floor(h*4)];
  else if(levels>=8) a=[2,3,16,0,1][Math.floor(h*5)];
  else if(frontage<42&&levels<=7) a=[7,0,1,12,5][Math.floor(h*5)]; // street-facing: arcade types
  else a=[0,1,2,5,17,18,6][Math.floor(h*7)];
  return {archetype:a, variant:Math.floor(hash(b.id*7+3)*4)};
}

export class CityStreamer{
  constructor(scene,{onColliders=null}={}){
    this.scene=scene; this.onColliders=onColliders;
    this.index=null; this.names={};
    this.loaded=new Map(); // key -> {group,lod,colliders,center}
    this.loading=new Set();
    this.radii={near:430,mid:760,far:1250,props:320}; // metres, quality-scaled
    this.detailScale=1;
    this.stats={buildings:0,chunksLoaded:0,near:0,mid:0,far:0,arcades:0,archetypes:20};
    this.waterBodies=[]; // OSM water polygons/polylines from loaded chunks
    const atlas=buildingAtlas();
    this.facadeMat=makeFacadeMaterial({map:atlas.map,
      emissiveMap:atlas.emissiveMap,emissive:0xffffff,emissiveIntensity:0,roughness:0.92,
      vertexColors:true});
    this.roofMat=new THREE.MeshStandardMaterial({map:roofTexture(),roughness:0.97});
    this.detailMat=new THREE.MeshStandardMaterial({color:0x9aa0a4,roughness:0.65,metalness:0.35});
    this.arcadeMat=new THREE.MeshStandardMaterial({color:0xcabfa8,roughness:0.9});
    this.impostorMat=new THREE.MeshStandardMaterial({color:0xb8b2a4,roughness:0.95});
    // OSM ground: 4 materials per chunk (draw calls stay low). Kinds that
    // share a texture are merged and told apart by vertex colour. Each kind
    // has its own height so overlapping polygons never z-fight; the meshes
    // also use polygonOffset against the city base plane.
    const off=(k)=>({polygonOffset:true,polygonOffsetFactor:-k,polygonOffsetUnits:-k*2});
    this.surfMats={
      // CC0 Poly Haven photo textures (procedural maps only as fallback)
      asphalt:new THREE.MeshStandardMaterial(pbrOptions('asphalt',roadTexture(),{vertexColors:true,roughness:0.95,...off(4)})),
      paving:new THREE.MeshStandardMaterial(pbrOptions('concrete',sidewalkTexture(),{vertexColors:true,roughness:0.95,...off(2)})),
      grass:new THREE.MeshStandardMaterial(pbrOptions('grass',grassTexture(),{roughness:1,...off(3)})),
      sidewalk:new THREE.MeshStandardMaterial(pbrOptions('concrete',sidewalkTexture(),{color:0xe4ddd0,roughness:0.93})),
    };
    // kind -> [material, y, uv metres per repeat, tint]
    this.surfKinds={
      paving:  ['paving',-0.09,2.5,0xd6d1c7],
      campus:  ['paving',-0.08,2.5,0xcac3b6],
      plaza:   ['paving',-0.07,2.5,0xeee3d2],
      parking: ['asphalt',-0.06,4,0xc8c8c8],
      grass:   ['grass',-0.05,3,0xffffff],
      path:    ['paving',-0.03,2,0xd9cfbe],
      carriage:['asphalt',0,4,0xffffff],
    };
    this.uvSidewalk=2;
    // lane lines, zebra crossings, stop lines, 機車待轉區 (vertex colour)
    this.markMat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:0.6,
      polygonOffset:true,polygonOffsetFactor:-4,polygonOffsetUnits:-4});
    this.surfFarMat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:0.95,...off(3)});
    // street furniture (instanced per chunk), shared materials
    this.propMats={
      pole:new THREE.MeshStandardMaterial({color:0xffffff,roughness:0.75,metalness:0.2}),
      lampHead:new THREE.MeshStandardMaterial({color:0xfff2cc,emissive:0xffd98a,emissiveIntensity:0}),
      glow:new THREE.PointsMaterial({map:glowTexture(),size:7,transparent:true,opacity:0,
        depthWrite:false,blending:THREE.AdditiveBlending,sizeAttenuation:true}),
    };
    const sa=signAtlas();
    this.signMat=new THREE.MeshStandardMaterial({map:sa.map,roughness:0.7,
      emissiveMap:sa.map,emissive:0xffffff,emissiveIntensity:0});
  }
  async loadIndex(){
    this.index=await (await fetch('data/chunks/index.json')).json();
    try{ this.names=await (await fetch('data/names.json')).json(); }catch(e){ this.names={}; }
    await this.loadKenneyProps();
    return this.index;
  }
  // Kenney City Kit (Roads), CC0: curved street light, instanced per chunk.
  // Falls back to the procedural pole + head when the GLB can't load.
  async loadKenneyProps(){
    if(typeof window==='undefined') return;
    try{
      const gltf=await kenneyLoader().loadAsync('models/kenney-city-kit-roads/Models/GLB format/light-curved.glb');
      let mesh=null; gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse(o=>{ if(o.isMesh&&!mesh) mesh=o; });
      if(!mesh) throw new Error('no mesh');
      const geo=mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
      geo.scale(11.5,11.5,11.5);       // 0.675 units -> 7.8 m pole, 2.3 m arm toward -z
      geo.rotateY(Math.PI);            // arm toward +z, like the procedural lamp
      this.kenneyLight={geo,mat:mesh.material};
    }catch(e){ console.warn('Kenney street light unavailable, using procedural lamps',e); }
  }
  setQuality(q){
    if(q==='low'){ this.radii={near:300,mid:520,far:800,props:200}; this.detailScale=0.45; }
    else if(q==='medium'){ this.radii={near:380,mid:680,far:1050,props:260}; this.detailScale=0.75; }
    else { this.radii={near:430,mid:760,far:1250,props:320}; this.detailScale=1; }
    // force LOD re-evaluation next update
    for(const e of this.loaded.values()) e.lod=-1;
  }
  setNight(night){
    this.facadeMat.emissiveIntensity=night?0.85:0;
    this.signMat.emissiveIntensity=night?0.55:0;
    this.propMats.lampHead.emissiveIntensity=night?2.4:0;
    this.propMats.glow.opacity=night?0.75:0;
  }
  buildSurfaces(surf,group,colliders,lod){
    if(lod>=1) return this.buildSurfacesFar(surf,group);
    const byMat={asphalt:[],paving:[],grass:[]};
    const col=new THREE.Color();
    for(const [k,[mat,y,uvs,tint]] of Object.entries(this.surfKinds)){
      if(!surf[k]||!surf[k].length) continue;
      let g=null; try{ g=flatSurface(surf[k],y,uvs); }catch(e){ console.warn('surface',k,e); }
      if(!g) continue;
      if(mat!=='grass'){
        col.set(tint).convertSRGBToLinear();
        const c=new Float32Array(g.attributes.position.count*3);
        for(let i=0;i<c.length;i+=3){ c[i]=col.r; c[i+1]=col.g; c[i+2]=col.b; }
        g.setAttribute('color',new THREE.BufferAttribute(c,3));
      }
      byMat[mat].push(g);
    }
    for(const [mat,geos] of Object.entries(byMat)){
      if(!geos.length) continue;
      const g=geos.length===1?geos[0]:mergeGeometries(geos,false);
      const m=new THREE.Mesh(g,this.surfMats[mat]); m.receiveShadow=true; group.add(m);
    }
    if(surf.sidewalk&&surf.sidewalk.length){
      let g=null; try{ g=raisedSurface(surf.sidewalk,0,0.15,this.uvSidewalk); }catch(e){ console.warn('sidewalk',e); }
      if(g){
        const m=new THREE.Mesh(g,this.surfMats.sidewalk); m.receiveShadow=true; group.add(m);
        // 15 cm curb physics: the sidewalk slab as a trimesh (near LOD only)
        if(lod===0){
          const pos=g.attributes.position.array;
          const idx=g.index?g.index.array:Uint32Array.from({length:pos.length/3},(_,i)=>i);
          colliders.push({trimesh:{vertices:new Float32Array(pos),indices:new Uint32Array(idx)}});
        }
      }
    }
  }
  // Trees on OSM parks (grass) and school grounds (campus): jittered grid,
  // never inside a building footprint or within TREES.ground.clear metres of
  // one, never on a carriageway.
  buildGroundTrees(surf,buildings,group){
    const T=TREES.ground, pts=[];
    const rings=k=>(surf[k]||[]).map(poly=>poly.map(r=>{ const a=[]; for(let i=0;i<r.length;i+=2) a.push([r[i],r[i+1]]); return a; }));
    const inPoly=(x,z,poly)=>pointInPoly(x,z,poly[0])&&!poly.slice(1).some(h=>pointInPoly(x,z,h));
    const carriage=rings('carriage');
    const bl=buildings.map(b=>({p:b.polygon,bb:bbox(b.polygon)})).filter(b=>b.bb);
    const nearBuilding=(x,z)=>bl.some(({p,bb})=>{
      if(x<bb.minX-T.clear||x>bb.maxX+T.clear||z<bb.minZ-T.clear||z>bb.maxZ+T.clear) return false;
      if(pointInPoly(x,z,p)) return true;
      for(let i=0,j=p.length-1;i<p.length;j=i++){ if(segDist(x,z,p[j],p[i])<T.clear) return true; }
      return false; });
    const h=(i,j,k)=>{ let v=Math.sin(i*127.1+j*311.7+k*74.7)*43758.5453; return v-Math.floor(v); };
    for(const [kind,cell,cover] of [['grass',T.parkCell,T.parkCover],['campus',T.campusCell,T.campusCover]]){
      for(const poly of rings(kind)){
        const bb=bbox(poly[0]); if(!bb) continue;
        for(let i=Math.floor(bb.minX/cell);i<=Math.floor(bb.maxX/cell);i++)
          for(let j=Math.floor(bb.minZ/cell);j<=Math.floor(bb.maxZ/cell);j++){
            if(h(i,j,1)>cover) continue;
            const x=(i+0.15+0.7*h(i,j,2))*cell, z=(j+0.15+0.7*h(i,j,3))*cell;
            if(!inPoly(x,z,poly)||carriage.some(c=>inPoly(x,z,c))||nearBuilding(x,z)) continue;
            pts.push([x,-0.05,z,h(i,j,4)*6.283,0.8+0.5*h(i,j,5)]);
          }
      }
    }
    if(!pts.length) return;
    const im=new THREE.InstancedMesh(treeGeometry('street'),treeMaterial(),pts.length);
    const d=new THREE.Object3D(), c=new THREE.Color();
    pts.forEach((p,k)=>{ d.position.set(p[0],p[1],p[2]); d.rotation.set(0,p[3],0); d.scale.setScalar(p[4]); d.updateMatrix();
      im.setMatrixAt(k,d.matrix); let r=p[3]/6.283; im.setColorAt(k,leafColor(()=>(r=(r*9.73+0.37)%1),c)); });
    im.name='groundTrees'; im.castShadow=true; im.receiveShadow=true; group.add(im);
    this.propKinds=this.propKinds||{}; this.propKinds.groundTrees=(this.propKinds.groundTrees||0)+pts.length;
  }
  // mid LOD: one untextured mesh, kinds told apart by vertex colour
  buildSurfacesFar(surf,group){
    const geos=[], col=new THREE.Color();
    const flat={...this.surfKinds,sidewalk:['paving',0.15,1,0xb8b2a6]};
    const far={asphalt:0x55585c,paving:null,grass:0x5d7f45};
    for(const [k,[mat,y,,tint]] of Object.entries(flat)){
      if(!surf[k]||!surf[k].length) continue;
      let g=null; try{ g=flatSurface(surf[k],y,1); }catch(e){}
      if(!g) continue;
      g.deleteAttribute('uv');
      col.set(far[mat]??tint).convertSRGBToLinear();
      const c=new Float32Array(g.attributes.position.count*3);
      for(let i=0;i<c.length;i+=3){ c[i]=col.r; c[i+1]=col.g; c[i+2]=col.b; }
      g.setAttribute('color',new THREE.BufferAttribute(c,3)); geos.push(g);
    }
    if(!geos.length) return;
    const m=new THREE.Mesh(geos.length===1?geos[0]:mergeGeometries(geos,false),this.surfFarMat);
    m.receiveShadow=true; group.add(m);
  }
  buildMarkings(meta,group){
    const net=getNetwork(); if(!net) return;
    const {pos,col}=buildMarkings(net,meta.bounds);
    if(!pos.length) return;
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    const c=new Float32Array(col.length), tmp=new THREE.Color();
    for(let i=0;i<col.length;i+=3){ tmp.setRGB(col[i],col[i+1],col[i+2]).convertSRGBToLinear();
      c[i]=tmp.r; c[i+1]=tmp.g; c[i+2]=tmp.b; }
    g.setAttribute('color',new THREE.BufferAttribute(c,3));
    g.computeVertexNormals();
    const m=new THREE.Mesh(g,this.markMat); m.receiveShadow=true; group.add(m);
    this.markTris=(this.markTris||0)+pos.length/9;
  }
  // Trees, lamps, bins, hydrants along OSM roads that have sidewalks.
  // A segment belongs to the chunk holding its midpoint (no duplicates).
  buildStreetProps(meta,group,lod){
    const net=getNetwork(); if(!net) return;
    const b=meta.bounds;
    const trees=[],lamps=[],bins=[],hydrants=[],boxes=[],busPoles=[],scooters=[];
    const dens=this.detailScale*(lod===0?1:0.5);
    const rnd=(a,b)=>hash(a*7919+b*104729);
    for(const r of net.roads){
      if(r.sw<=0||r.bridge) continue;
      const cum=r.cum||(r.cum=cumLengths(r.pts));
      const L=cum[cum.length-1];
      // quick reject: polyline bbox vs chunk
      let inside=false;
      for(const p of r.pts) if(p[0]>=b.minX-30&&p[0]<b.maxX+30&&p[1]>=b.minZ-30&&p[1]<b.maxZ+30){ inside=true; break; }
      if(!inside) continue;
      const off=r.w/2+Math.min(1.1,r.sw*0.35);
      const step=(r.main?11:15)/Math.max(0.3,dens);
      const free=(x,z)=>!net.roadAt(x,z);
      for(let s=step*0.5;s<L-2;s+=step){
        const p=pointAt(r.pts,cum,s);
        if(p.x<b.minX||p.x>=b.maxX||p.z<b.minZ||p.z>=b.maxZ) continue;
        const nx=-p.dz, nz=p.dx, ry=Math.atan2(p.dx,p.dz);
        const k=Math.round(s/step);
        for(const side of [-1,1]){
          const x=p.x+nx*off*side, z=p.z+nz*off*side;
          if(!free(x,z)) continue;   // skip near junctions
          const q=2*k+(side>0?1:0);  // slot index along both kerbs
          if(k%3===0) lamps.push([x,0.15,z,Math.atan2(-nx*side,-nz*side)]); // arm over the road
          else trees.push([x,0.15,z,ry]);
          const at=(d,o=off)=>[p.x+p.dx*d+nx*o*side,0.15,p.z+p.dz*d+nz*o*side];
          // furniture every ~100 m of street (13 slots < 100 m at 15 m steps)
          if(q%6===3){ const [bx,,bz]=at(2); if(free(bx,bz)) bins.push([bx,0.15,bz,ry]); }
          if(q%11===5){ const [hx,,hz]=at(-2); if(free(hx,hz)) hydrants.push([hx,0.15,hz,ry]); }
          const inner=r.w/2+Math.max(0.6,r.sw-0.7); // building side of the sidewalk
          if(r.sw>=1.6){
            if(q%13===3){ const [tx,,tz]=at(3,inner); if(free(tx,tz))   // 變電箱 (pad-mounted transformer)
              boxes.push([tx,0.15+0.65,tz,ry,1.1,1.3,0.62,0x7d8c84]); }
            if(q%13===8){ const [mx,,mz]=at(-3,inner); if(free(mx,mz)){ // 郵筒: red + green pair
              boxes.push([mx-p.dx*0.3,0.15+0.55,mz-p.dz*0.3,ry,0.48,1.1,0.48,0xc8282a]);
              boxes.push([mx+p.dx*0.3,0.15+0.55,mz+p.dz*0.3,ry,0.48,1.1,0.48,0x1f7a3c]); } }
          }
          if(q%13===11){ const [sx,,sz]=at(4.5); if(free(sx,sz)){         // 公車站牌
            busPoles.push([sx,0.15,sz]);
            boxes.push([sx+nx*0.05*side,2.75,sz+nz*0.05*side,ry+Math.PI/2,0.95,0.62,0.06,0x2a5ca8]); } }
        }
        // 機車停車列 in the gap between two trees, every other gap
        if(k%2===1) for(const side of [-1,1]){
          if((k+(side>0?1:0))%4>1) continue;
          let o,y;
          if(r.main){ if(r.sw<3) continue; o=r.w/2+r.sw-0.9; y=0.15; }   // sidewalk, building side
          else{ if(r.w<6) continue; o=r.w/2-0.9; y=0; }                 // roadside bay
          const n=Math.max(3,Math.floor((step-5)/0.78));
          for(let i=0;i<n;i++){
            const d=-(n-1)*0.39+i*0.78-step*0.5;
            const sx=p.x+p.dx*d+nx*o*side, sz=p.z+p.dz*d+nz*o*side;
            if(!free(sx,sz)&&y>0) continue;
            if(sx<b.minX||sx>=b.maxX||sz<b.minZ||sz>=b.maxZ) continue;
            const h=rnd(Math.round(sx*10),Math.round(sz*10));
            if(h<0.15) continue; // gaps in the row
            scooters.push([sx,y,sz,ry+(side>0?Math.PI/2:-Math.PI/2)+(h-0.5)*0.35,h]);
          }
        }
      }
    }
    // 4 draw calls per chunk: every pole/trunk/bin/hydrant is one scaled
    // unit cylinder with a per-instance colour, plus leaves, lamp heads, glow.
    const dummy=new THREE.Object3D();
    const G=this.propGeos||(this.propGeos=makePropGeos());
    const cyl=[]; // [x,y,z,radius,height,color]
    const KL=this.kenneyLight;
    if(!KL) for(const l of lamps) cyl.push([l[0],l[1],l[2],0.11,7.8,0x4a5058]);
    for(const b2 of bins) cyl.push([b2[0],b2[1],b2[2],0.32,0.85,0x2e6a4a]);
    for(const h of hydrants) cyl.push([h[0],h[1],h[2],0.18,0.62,0xc23a2a]);
    for(const p of busPoles) cyl.push([p[0],p[1],p[2],0.05,3.1,0xb9bec4]);
    if(cyl.length){
      const im=new THREE.InstancedMesh(G.cyl,this.propMats.pole,cyl.length);
      const c=new THREE.Color();
      cyl.forEach((p,i)=>{ dummy.position.set(p[0],p[1],p[2]); dummy.rotation.set(0,0,0);
        dummy.scale.set(p[3],p[4],p[3]); dummy.updateMatrix(); im.setMatrixAt(i,dummy.matrix);
        im.setColorAt(i,c.set(p[5])); });
      im.castShadow=true; im.receiveShadow=true; group.add(im);
    }
    const inst=(geo,mat,list,shadow=true)=>{
      if(!list.length) return null;
      const im=new THREE.InstancedMesh(geo,mat,list.length);
      list.forEach((p,i)=>{ dummy.position.set(p[0],p[1],p[2]); dummy.rotation.set(0,p[3]||0,0);
        dummy.scale.set(1,1,1); dummy.updateMatrix(); im.setMatrixAt(i,dummy.matrix); });
      im.castShadow=shadow; im.receiveShadow=true; group.add(im); return im;
    };
    // 行道樹: lumpy low-poly crown + trunk (src/trees.js), one green per tree
    if(trees.length){
      const im=inst(treeGeometry('street'),treeMaterial(),trees), c=new THREE.Color();
      trees.forEach((t,i)=>{ let r=Math.abs(Math.sin(t[0]*12.9898+t[2]*78.233))%1;
        im.setColorAt(i,leafColor(()=>(r=(r*9.73+0.37)%1),c)); });
    }
    // boxes (transformers, mailboxes, bus-stop panels): one unit-box InstancedMesh
    if(boxes.length){
      const im=new THREE.InstancedMesh(G.box,this.propMats.pole,boxes.length), c=new THREE.Color();
      boxes.forEach((p,i)=>{ dummy.position.set(p[0],p[1],p[2]); dummy.rotation.set(0,p[3],0);
        dummy.scale.set(p[4],p[5],p[6]); dummy.updateMatrix(); im.setMatrixAt(i,dummy.matrix);
        im.setColorAt(i,c.set(p[7])); });
      im.castShadow=true; im.receiveShadow=true; group.add(im);
    }
    if(scooters.length){
      const SC=[0xd8d8d8,0x1d1d1f,0xb8202a,0x2d4f8c,0xe8d9b0,0x6f7a80,0xf2f2ee];
      const im=new THREE.InstancedMesh(scooterGeometry(),scooterMaterial(),scooters.length), c=new THREE.Color();
      scooters.forEach((p,i)=>{ dummy.position.set(p[0],p[1],p[2]); dummy.rotation.set(0,p[3],0);
        dummy.scale.set(1,1,1); dummy.updateMatrix(); im.setMatrixAt(i,dummy.matrix);
        im.setColorAt(i,c.set(SC[Math.floor(p[4]*SC.length)%SC.length])); });
      im.castShadow=true; im.receiveShadow=true; group.add(im);
    }
    if(KL) inst(KL.geo,KL.mat,lamps,true);
    else inst(G.lampHead,this.propMats.lampHead,lamps,false);
    if(lamps.length){
      const reach=KL?2.2:1.4, hy=KL?7.5:7.7;
      const pg=new THREE.BufferGeometry();
      pg.setAttribute('position',new THREE.Float32BufferAttribute(
        lamps.flatMap(p=>[p[0]+Math.sin(p[3])*reach,hy,p[2]+Math.cos(p[3])*reach]),3));
      group.add(new THREE.Points(pg,this.propMats.glow));
    }
    this.propCount=(this.propCount||0)+trees.length+lamps.length+bins.length+hydrants.length
      +boxes.length+busPoles.length+scooters.length;
    this.propKinds=this.propKinds||{};
    for(const [k,v] of Object.entries({trees,lamps,bins,hydrants,boxes,busPoles,scooters}))
      this.propKinds[k]=(this.propKinds[k]||0)+v.length;
  }
  chunkKey(cx,cz){ return cx+','+cz; }
  async update(px,pz){
    if(!this.index) return;
    const want=new Map();
    for(const c of this.index.chunks){
      const cx=(c.bounds.minX+c.bounds.maxX)/2, cz=(c.bounds.minZ+c.bounds.maxZ)/2;
      const d=Math.hypot(cx-px,cz-pz);
      const lod=d<this.radii.near?0:d<this.radii.mid?1:d<this.radii.far?2:-1;
      if(lod>=0) want.set(this.chunkKey(c.cx,c.cz),{meta:c,lod,props:lod===0&&d<this.radii.props,center:[cx,cz]});
    }
    // unload
    for(const [key,e] of [...this.loaded]){
      if(!want.has(key)){ this.disposeEntry(key,e); }
    }
    // load / relod (nearest first, max 3 builds per call to avoid hitches)
    let builds=0;
    const sorted=[...want.entries()].sort((a,b)=>
      Math.hypot(a[1].center[0]-px,a[1].center[1]-pz)-
      Math.hypot(b[1].center[0]-px,b[1].center[1]-pz));
    for(const [key,w] of sorted){
      const cur=this.loaded.get(key);
      if(cur&&cur.lod===w.lod&&cur.props===w.props) continue;
      if(builds>=3) break;
      if(this.loading.has(key)) continue;
      builds++;
      this.loading.add(key);
      this.buildChunk(w.meta,w.lod,w.props).then(entry=>{
        this.loading.delete(key);
        const old=this.loaded.get(key);
        if(old) this.disposeEntry(key,old,true);
        this.loaded.set(key,entry);
        this.scene.add(entry.group);
        if(entry.lod===0&&this.onColliders) this.onColliders(key,entry.colliders);
        this.refreshStats();
      }).catch(e=>{ this.loading.delete(key); console.warn('chunk load failed',key,e); });
    }
    this.refreshStats();
  }
  disposeEntry(key,e,keepColliders=false){
    this.scene.remove(e.group);
    e.group.traverse(o=>{ if(o.geometry) o.geometry.dispose(); });
    this.loaded.delete(key);
    if(this.onColliders&&!keepColliders) this.onColliders(key,null);
    else if(this.onColliders&&keepColliders&&e.lod===0) this.onColliders(key,null);
  }
  refreshStats(){
    let b=0,near=0,mid=0,far=0,arc=0;
    for(const e of this.loaded.values()){ b+=e.buildingCount; arc+=e.arcadeCount;
      if(e.lod===0)near++; else if(e.lod===1)mid++; else far++; }
    this.stats={buildings:b,chunksLoaded:this.loaded.size,near,mid,far,
      arcades:arc,archetypes:20,totalChunks:this.index?this.index.chunkCount:0};
  }
  async buildChunk(meta,lod,props=false){
    const buf=await (await fetch('data/chunks/'+meta.file)).arrayBuffer();
    const data=decodeChunk(buf);
    const group=new THREE.Group();
    const colliders=[]; let arcadeCount=0;
    const seen=new Set();
    const buildings=data.buildings.filter(b=>{
      if(seen.has(b.id)||!b.polygon||b.polygon.length<3) return false;
      seen.add(b.id); return true;
    });
    if(lod===2){ // impostor: merged flat boxes from footprint bbox
      const geos=[];
      for(const b of buildings){
        const bb=bbox(b.polygon); if(!bb) continue;
        const h=buildingHeight(b);
        geos.push(boxGeo(Math.max(3,bb.w),h,Math.max(3,bb.d),bb.cx,h/2,bb.cz));
      }
      if(geos.length){ const m=new THREE.Mesh(
        mergeGeometries(geos.map(g=>g.toNonIndexed()),false),this.impostorMat);
        group.add(m); }
      return {group,lod,props:false,colliders,buildingCount:buildings.length,arcadeCount:0};
    }
    const bGeos=[],canopyGeos=[],detailGeos=[],arcadeGeos=[],signGeos=[],roadGeos=[];
    for(const b of buildings){
      // cleaned outline (no repeated / collinear points): walls and roof
      // details are built from the same points
      const poly=cleanPolygon(b.polygon); if(!poly) continue;
      const bb=bbox(poly); if(!bb||bb.w<2||bb.d<2) continue;
      const levels=b.levels||Math.max(2,Math.round((b.height||15)/3.2));
      const height=buildingHeight(b);
      const area=bb.w*bb.d;
      const {dist:frontage,road}=distToMainRoad(bb.cx,bb.cz);
      const {archetype,variant}=classifyBuilding(b,levels,area,frontage);
      const tile=atlasTileUV(archetype,variant);
      // building=roof (鋼架頂棚、加油站頂棚、騎車棚): a raised slab on posts.
      // It is open underneath, so no ground collider: cars drive under it.
      if(b.building==='roof'){
        const top=Math.min(9,Math.max(3.6,b.height||4.2));
        let slab; try{ slab=extrudeFootprint(poly,0.3,tile); }catch(e){ continue; }
        slab.translate(0,top-0.3,0); canopyGeos.push(addWallAO(slab));
        if(lod===0){
          const P=poly; let cx=0,cz=0; for(const q of P){ cx+=q[0]; cz+=q[1]; } cx/=P.length; cz/=P.length;
          const step=Math.max(1,Math.floor(P.length/6));
          for(let i=0;i<P.length;i+=step){ const [px,pz]=P[i], L=Math.hypot(cx-px,cz-pz)||1, k=Math.min(0.4,L*0.3)/L;
            if(pointInPoly(px+(cx-px)*k,pz+(cz-pz)*k,P)) detailGeos.push(cylGeo(0.14,top-0.3,px+(cx-px)*k,(top-0.3)/2,pz+(cz-pz)*k,6)); }
        }
        continue;
      }
      let geo; try{ geo=extrudeFootprint(poly,height,tile); }catch(e){ continue; }
      bGeos.push(addWallAO(geo));
      if(lod===0){
        const arch=ARCHETYPES[archetype], h1=hash(b.id*13+5);
        const fp=footprint(poly);
        // parapet (女兒牆) along the real footprint edges, not the bbox
        if(bb.w<95&&bb.d<95){
          const pw=0.28,ph=0.85;
          for(const e of fp.edges) if(e.len>0.6)
            detailGeos.push(edgeBox(e,pw,ph,height+ph/2,-pw/2,e.len));
          // roof water tank (水塔) and rooftop iron shed (頂樓加蓋): only where
          // they fit inside the footprint, so nothing hangs in the air
          if(h1<0.78){
            const t=fitBox(fp,2.3,2.3,hash(b.id*3));
            if(t) detailGeos.push(cylGeo(Math.min(1.05,t.w/2),1.7,t.x,height+0.9,t.z));
          }
          if(arch.roofshed||h1>0.62){
            const sh=fitBox(fp,Math.min(9,bb.w*0.46),Math.min(9,bb.d*0.42),b.id*7+1);
            if(sh) detailGeos.push(boxGeo(sh.w,2.3,sh.d,sh.x,height+1.15,sh.z,sh.ry));
          }
        }
        // street-facing facade: the footprint edge whose outward normal points
        // at the nearest road (falls back to the longest edge)
        const nr=distToMainRoad(bb.cx,bb.cz);
        const street=road?streetEdge(fp,nr.px,nr.pz):null;
        const acWall=street||(fp.edges.length?fp.edges.reduce((a,c)=>c.len>a.len?c:a):null);
        // AC outdoor units + rain canopies (雨遮) on that facade, flush on the wall
        if(acWall&&acWall.len>3){
          const nAC=Math.round(arch.ac*6*this.detailScale);
          for(let i=0;i<nAC;i++){
            const fy=3.4+hash(b.id+i*31)*(height-4.5);
            if(fy<3.2||fy>height-1) continue;
            const t=0.12+hash(b.id+i*17)*0.76;
            detailGeos.push(edgeBox(acWall,0.3,0.62,fy,0.16,0.85,t));
            if(i%2===0) detailGeos.push(edgeBox(acWall,0.62,0.07,fy+0.85,0.32,1.5,t));
          }
        }
        // 騎樓 arcade: colonnade + beam on the street facade (inside the
        // sidewalk edge), for street-facing low-rise buildings
        if(arch.arcade&&frontage<46&&levels<=8&&street&&street.len>7){
          const slabY=3.65, nCol=Math.max(2,Math.round(street.len/4.2));
          for(let i=0;i<=nCol;i++){
            const t=0.04+0.92*i/nCol;
            const x=street.ax+street.dx*street.len*t+street.nx*0.32;
            const z=street.az+street.dz*street.len*t+street.nz*0.32;
            arcadeGeos.push(cylGeo(0.3,slabY,x,slabY/2,z,9));
          }
          arcadeGeos.push(edgeBox(street,0.45,0.7,slabY-0.15,0.32,street.len*0.96));
          arcadeCount++;
          // vertical sign (直立招牌) sticking out from the facade corner
          if(hash(b.id*29)<arch.sign){
            const t=0.94, x=street.ax+street.dx*street.len*t+street.nx*0.85;
            const z=street.az+street.dz*street.len*t+street.nz*0.85;
            const sg=new THREE.BoxGeometry(1.0,4.4,0.16);
            const uv=sg.attributes.uv, tileIdx=Math.floor(hash(b.id*41)*12);
            for(let vi=0;vi<uv.count;vi++) uv.setX(vi,(tileIdx+uv.getX(vi))/12);
            // sign plane perpendicular to the facade
            sg.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.atan2(street.dx,street.dz))
              .setPosition(x,4.4,z));
            signGeos.push(sg);
          }
        }
      }
    }
    if(bGeos.length){
      // ExtrudeGeometry groups: 0 = caps (roof/floor), 1 = side walls.
      // mergeByMaterial keeps those groups (materialIndex stays 0 or 1).
      const merged=mergeByMaterial(bGeos,2);
      const mesh=new THREE.Mesh(merged,[this.roofMat,this.facadeMat]);
      mesh.castShadow=lod===0; mesh.receiveShadow=true; group.add(mesh);
      // physics: the real extruded footprints as one trimesh (the old bbox
      // boxes reached across alleys and blocked small streets)
      if(lod===0){
        const pos=merged.attributes.position.array;
        const idx=merged.index?merged.index.array:Uint32Array.from({length:pos.length/3},(_,i)=>i);
        colliders.push({trimesh:{vertices:new Float32Array(pos),indices:new Uint32Array(idx)},buildings:true});
      }
    }
    if(canopyGeos.length){ // roofs on posts: drawn like buildings, no collider
      const m=new THREE.Mesh(mergeByMaterial(canopyGeos,2),[this.roofMat,this.facadeMat]);
      m.castShadow=lod===0; m.receiveShadow=true; group.add(m);
    }
    const addMerged=(geos,mat,shadow=true)=>{
      if(!geos.length) return;
      const m=new THREE.Mesh(mergeGeometries(geos.map(g=>g.index?g.toNonIndexed():g),false),mat);
      m.castShadow=shadow; m.receiveShadow=true; group.add(m);
    };
    addMerged(detailGeos,this.detailMat);
    addMerged(arcadeGeos,this.arcadeMat);
    addMerged(signGeos,this.signMat);
    // OSM paving: carriageway union, raised sidewalks (15 cm curb), paths,
    // landuse ground (grass / campus / plaza / parking / paving).
    let surf=null;
    try{ surf=await loadSurfaces(getNetwork(),meta.cx,meta.cz); }catch(e){ console.warn('surface load failed',meta.file,e); }
    if(surf) this.buildSurfaces(surf,group,colliders,lod);
    if(surf&&lod===0&&props) this.buildGroundTrees(surf,buildings,group);
    if(lod===0) this.buildMarkings(meta,group);
    if(lod===0&&props) this.buildStreetProps(meta,group,lod);
    // water: OSM polygons/polylines only (no global plane, city cannot flood)
    const waterGeos=[];
    for(const w of data.water){
      if(w.polygon&&w.polygon.length>=3){
        try{ waterGeos.push(extrudeFootprint(w.polygon,0.05,null)); }catch(e){}
        if(lod===0&&this.waterBodies.length<400) this.waterBodies.push({polygon:w.polygon,surfaceY:0.05});
      }else if(w.polyline&&w.polyline.length>=2){
        waterGeos.push(ribbon(w.polyline,5,0.045));
        if(lod===0&&this.waterBodies.length<400) this.waterBodies.push({polyline:w.polyline,width:5,surfaceY:0.045});
      }
    }
    if(waterGeos.length){
      const m=new THREE.Mesh(mergeGeometries(waterGeos.map(g=>g.index?g.toNonIndexed():g),false),
waterMaterial());
      group.add(m);
    }
    return {group,lod,props,colliders,buildingCount:buildings.length,arcadeCount};
  }
}
// Footprint edges with outward normals (works for either winding).
function footprint(poly){
  let A=0; for(let i=0;i<poly.length;i++){ const p=poly[i],q=poly[(i+1)%poly.length]; A+=p[0]*q[1]-q[0]*p[1]; }
  const sgn=A>0?1:-1, edges=[];
  for(let i=0;i<poly.length;i++){
    const p=poly[i],q=poly[(i+1)%poly.length], ex=q[0]-p[0], ez=q[1]-p[1], len=Math.hypot(ex,ez);
    if(len<1e-3) continue;
    const dx=ex/len, dz=ez/len;
    // for counter-clockwise (A>0 in x,z) the outside is to the right: (dz,-dx)
    edges.push({ax:p[0],az:p[1],dx,dz,len,nx:dz*sgn,nz:-dx*sgn});
  }
  return {poly,edges};
}
function segDist(x,z,a,b){
  const dx=b[0]-a[0], dz=b[1]-a[1], L=dx*dx+dz*dz;
  const t=L>0?Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[1])*dz)/L)):0;
  return Math.hypot(x-a[0]-t*dx,z-a[1]-t*dz);
}
function pointInPoly(x,z,P){
  let c=false;
  for(let i=0,j=P.length-1;i<P.length;j=i++){ const [xi,zi]=P[i],[xj,zj]=P[j];
    if((zi>z)!==(zj>z)&&x<(xj-xi)*(z-zi)/(zj-zi)+xi) c=!c; }
  return c;
}
// Thin box lying along a footprint edge. `out` = offset along the outward
// normal of the box centre line, `along` = box length, `t` = position (0..1).
function edgeBox(e,depth,h,y,out,along,t=0.5){
  const x=e.ax+e.dx*e.len*t+e.nx*out, z=e.az+e.dz*e.len*t+e.nz*out;
  return boxGeo(depth,h,along,x,y,z,Math.atan2(e.dx,e.dz));
}
// A w x d box (aligned with the longest edge) that fits inside the footprint;
// tries a few spots, shrinks once. Returns null if nothing fits.
function fitBox(fp,w,d,seed){
  const P=fp.poly; if(!fp.edges.length) return null;
  const e=fp.edges.reduce((a,b)=>b.len>a.len?b:a);
  const ry=Math.atan2(e.dx,e.dz);
  let cx=0,cz=0; for(const p of P){ cx+=p[0]; cz+=p[1]; } cx/=P.length; cz/=P.length;
  const bb=bbox(P), cand=[[cx,cz],[bb.cx,bb.cz]];
  for(let k=0;k<6;k++){ const a=hash(seed*1e4+k*7), c=hash(seed*1e4+k*13+1);
    cand.push([bb.minX+bb.w*(0.2+0.6*a), bb.minZ+bb.d*(0.2+0.6*c)]); }
  for(const s of [1,0.6]) for(const [x,z] of cand){
    const hw=w*s/2+0.4, hd=d*s/2+0.4, ok=[[-1,-1],[1,-1],[1,1],[-1,1],[0,0]].every(([u,v])=>{
      // local x across the edge (normal), local z along the edge
      const px=x+e.nx*u*hw+e.dx*v*hd, pz=z+e.nz*u*hw+e.dz*v*hd;
      return pointInPoly(px,pz,P);
    })
    // a concave corner can still cut between the box corners: no footprint
    // point may lie inside the (margin-grown) box
    &&P.every(([qx,qz],i)=>{ const rx=qx-x, rz=qz-z;
      // footprint point outside the box, and footprint edge not crossing it
      const [sx,sz]=P[(i+1)%P.length];
      return (Math.abs(rx*e.nx+rz*e.nz)>=hw||Math.abs(rx*e.dx+rz*e.dz)>=hd)
        &&!segHitsBox(qx-x,qz-z,sx-x,sz-z,e,hw,hd); });
    if(ok) return {x,z,w:w*s,d:d*s,ry};
  }
  return null;
}
// Does segment (a->b), given relative to the box centre, cross the box with
// half sizes hw (along normal n) x hd (along edge d)? Slab clipping.
function segHitsBox(ax,az,bx,bz,e,hw,hd){
  const a1=ax*e.nx+az*e.nz, a2=ax*e.dx+az*e.dz, b1=bx*e.nx+bz*e.nz, b2=bx*e.dx+bz*e.dz;
  let t0=0,t1=1;
  for(const [p,q,h] of [[a1,b1,hw],[a2,b2,hd]]){
    const d=q-p;
    if(Math.abs(d)<1e-9){ if(Math.abs(p)>=h) return false; continue; }
    let u=(-h-p)/d, v=(h-p)/d; if(u>v) [u,v]=[v,u];
    t0=Math.max(t0,u); t1=Math.min(t1,v); if(t0>=t1) return false;
  }
  return true;
}
// Footprint edge facing (x,z): outward normal toward the point, longest wins.
function streetEdge(fp,x,z){
  let best=null,score=-1e9;
  for(const e of fp.edges){
    const mx=e.ax+e.dx*e.len/2, mz=e.az+e.dz*e.len/2;
    const tx=x-mx, tz=z-mz, L=Math.hypot(tx,tz)||1;
    const facing=(tx*e.nx+tz*e.nz)/L;
    if(facing<0.5) continue;
    const sc=e.len*facing-L*0.2;
    if(sc>score){ score=sc; best=e; }
  }
  return best;
}
function bbox(poly){
  let minX=1e9,maxX=-1e9,minZ=1e9,maxZ=-1e9;
  for(const p of poly){ minX=Math.min(minX,p[0]);maxX=Math.max(maxX,p[0]);
    minZ=Math.min(minZ,p[1]);maxZ=Math.max(maxZ,p[1]); }
  if(!isFinite(minX)) return null;
  return {minX,maxX,minZ,maxZ,w:maxX-minX,d:maxZ-minZ,cx:(minX+maxX)/2,cz:(minZ+maxZ)/2};
}
function buildingHeight(b){
  const levels=b.levels||Math.max(2,Math.round((b.height||15)/3.2));
  return Math.min(150,Math.max(5.5,b.height||levels*3.2));
}

function makePropGeos(){
  const cyl=new THREE.CylinderGeometry(1,1,1,8); cyl.translate(0,0.5,0);
  const arm=new THREE.BoxGeometry(0.08,0.08,1.5); arm.translate(0,7.75,0.7);
  const head=new THREE.BoxGeometry(0.34,0.14,0.7); head.translate(0,7.65,1.4);
  const lampHead=mergeGeometries([arm,head],false);
  const box=new THREE.BoxGeometry(1,1,1);
  return {cyl,lampHead,box};
}

// Static base (always loaded, few draw calls): city base plane, NTUT gate,
// elevated roads from OSM. Streets, sidewalks, landuse ground and street
// props are per chunk (CityStreamer.buildSurfaces / buildStreetProps).
// Where no OSM ground data exists the city is concrete, never grass.
export function buildBase(scene){
  const colliders=[]; const stats={props:0};
  const net=getNetwork();
  const b=net?net.bounds:{minX:-900,maxX:1130,minZ:-1040,maxZ:630};
  const cx=(b.minX+b.maxX)/2, cz=(b.minZ+b.maxZ)/2;
  const size=Math.max(b.maxX-b.minX,b.maxZ-b.minZ)+1200;
  // one material, own texture copies so the repeat does not leak into the
  // per-chunk paving (which uses world UVs)
  const baseMat=new THREE.MeshStandardMaterial(pbrOptions('concrete',concreteTexture(),{color:0xa9a59d,roughness:0.97}));
  for(const k of ['map','normalMap','roughnessMap']) if(baseMat[k]){
    baseMat[k]=baseMat[k].clone(); baseMat[k].repeat.set(size/3,size/3); baseMat[k].needsUpdate=true; }
  const ground=new THREE.Mesh(new THREE.PlaneGeometry(size,size),baseMat);
  ground.rotation.x=-Math.PI/2; ground.position.set(cx,-0.12,cz);
  ground.receiveShadow=true; scene.add(ground);
  buildLandmarks(scene,colliders);
  if(net) stats.bridges=buildBridges(scene,net);
  return {colliders,stats,ground,lampHeads:null,trafficLights:null,lampGlow:null,propGroup:null};
}
// NTUT main gate on the campus driveway that meets 忠孝東路三段 (OSM: the
// driveway crosses the north sidewalk at x≈0, z≈4..7; the road runs at
// ~9.3° to the x axis here). Origin of the projection = this gate.
function buildLandmarks(scene,colliders){
  const g=new THREE.Group();
  const stone=new THREE.MeshStandardMaterial({color:0xb8b0a0,roughness:0.9});
  const darkStone=new THREE.MeshStandardMaterial({color:0x5a564e,roughness:0.9});
  const gate=new THREE.Group(); gate.position.set(0,0,1.5); gate.rotation.y=-0.163;
  for(const sx of [-5.2,5.2]){ const p=new THREE.Mesh(new THREE.BoxGeometry(1.4,6.5,1.4),stone);
    p.position.set(sx,3.25,0); p.castShadow=true; gate.add(p);
    const wx=sx*Math.cos(0.163), wz=1.5+sx*Math.sin(0.163);
    colliders.push({x:wx,z:wz,hx:0.7,hz:0.7,h:6.5}); }
  const beam=new THREE.Mesh(new THREE.BoxGeometry(12.6,1.5,1.6),darkStone);
  beam.position.set(0,6.6,0); beam.castShadow=true; gate.add(beam);
  const sign=new THREE.Mesh(new THREE.BoxGeometry(9,1.0,0.18),
    new THREE.MeshStandardMaterial({map:signTexture('國立臺北科技大學','#24304a','#f5eeda')}));
  sign.rotation.z=Math.PI/2; sign.scale.set(0.24,2.2,1); sign.position.set(0,6.6,0.85); gate.add(sign);
  g.add(gate);
  scene.add(g);
}
// Elevated roads (OSM bridge=yes): deck at the per-vertex height h[], side
// parapets and round piers every ~24 m. Visual only (no physics): ground
// traffic and the player drive underneath.
function buildBridges(scene,net){
  const deckGeos=[],sideGeos=[],wallGeos=[],pierGeos=[];
  let count=0;
  const geo=(pos,uv,idx)=>{ const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    g.setIndex(idx); const n=g.toNonIndexed(); n.computeVertexNormals(); return n; };
  for(const r of net.roads){
    if(!r.bridge||!r.h||r.pts.length<2) continue;
    const H=r.h; if(Math.max(...H)<2.5) continue;
    count++;
    const hw=r.w/2+0.6, girder=1.4, wallH=1.05, wallT=0.25;
    // deck top: asphalt, u across the width (1 tile = 8 m), v along the road
    const tp=[],tu=[],ti=[], sp=[],su=[],si=[], wp=[],wu=[],wi=[];
    let dist=0;
    for(let i=0;i<r.pts.length;i++){
      const p=r.pts[i], q=r.pts[Math.min(i+1,r.pts.length-1)], o=r.pts[Math.max(i-1,0)];
      let dx=q[0]-o[0], dz=q[1]-o[1]; const L=Math.hypot(dx,dz)||1; dx/=L; dz/=L;
      const nx=-dz, nz=dx, y=H[i]??H[H.length-1];
      if(i>0) dist+=Math.hypot(p[0]-r.pts[i-1][0],p[1]-r.pts[i-1][1]);
      const v=dist/8, L1=[p[0]+nx*hw,p[1]+nz*hw], R1=[p[0]-nx*hw,p[1]-nz*hw];
      tp.push(L1[0],y,L1[1], R1[0],y,R1[1]); tu.push(0,v, 2*hw/8,v);
      // concrete box girder: outer faces + soffit (u along the road in 4 m tiles, v down the face)
      const L2=[p[0]+nx*(hw-0.3),p[1]+nz*(hw-0.3)], R2=[p[0]-nx*(hw-0.3),p[1]-nz*(hw-0.3)], w=dist/4;
      sp.push(L1[0],y+wallH,L1[1], L1[0],y-girder,L1[1], L2[0],y-girder,L2[1],
              R1[0],y+wallH,R1[1], R1[0],y-girder,R1[1], R2[0],y-girder,R2[1]);
      su.push(w,0, w,(wallH+girder)/4, w,(wallH+girder+0.3)/4, w,0, w,(wallH+girder)/4, w,(wallH+girder+0.3)/4);
      // parapet inner faces + top
      const Li=[L1[0]-nx*wallT,L1[1]-nz*wallT], Ri=[R1[0]+nx*wallT,R1[1]+nz*wallT];
      wp.push(Li[0],y,Li[1], Li[0],y+wallH,Li[1], L1[0],y+wallH,L1[1],
              Ri[0],y,Ri[1], Ri[0],y+wallH,Ri[1], R1[0],y+wallH,R1[1]);
      wu.push(w,0.3, w,0, w,0.05, w,0.3, w,0, w,0.05);
      if(i>0){
        const a=(i-1)*2, c=i*2; ti.push(a,c,a+1, a+1,c,c+1);
        const A=(i-1)*6, C=i*6;
        // left face, left soffit, right face, right soffit, centre soffit (L2-R2)
        si.push(A,A+1,C, A+1,C+1,C,  A+1,A+2,C+1, A+2,C+2,C+1,
                A+3,C+3,A+4, A+4,C+3,C+4,  A+4,C+4,A+5, A+5,C+4,C+5,
                A+2,A+5,C+2, A+5,C+5,C+2);
        wi.push(A,C,A+1, A+1,C,C+1, A+1,C+1,A+2, A+2,C+1,C+2,
                A+3,A+4,C+3, A+4,C+4,C+3, A+4,A+5,C+4, A+5,C+5,C+4);
      }
    }
    deckGeos.push(geo(tp,tu,ti)); sideGeos.push(geo(sp,su,si)); wallGeos.push(geo(wp,wu,wi));
    // piers: a column under the centre line every ~30 m with a cross-head beam
    const cum=cumLengths(r.pts), L=cum[cum.length-1];
    for(let s=15;s<L-6;s+=30){
      const p=pointAt(r.pts,cum,s);
      const i=p.i, t=(s-cum[i-1])/((cum[i]-cum[i-1])||1);
      const y=(H[i-1]??0)*(1-t)+(H[i]??0)*t;
      if(y<4) continue;
      const d=r.pts[i], e=r.pts[i-1], ang=Math.atan2(d[0]-e[0],d[1]-e[1]);
      const col=new THREE.BoxGeometry(1.8,y-girder,1.4); col.translate(0,(y-girder)/2,0);
      const cap=new THREE.BoxGeometry(Math.min(2*hw-1,2*hw*0.8),1.0,1.6); cap.translate(0,y-girder-0.5,0);
      for(const g of [col,cap]){ g.rotateY(ang+Math.PI/2); g.translate(p.x,0,p.z); pierGeos.push(g.toNonIndexed()); }
    }
  }
  const deckMat=new THREE.MeshStandardMaterial(pbrOptions('asphalt',roadTexture(),{color:0xb0b0b0,roughness:0.95}));
  const ctex=concreteTexture(); ctex.wrapS=ctex.wrapT=THREE.RepeatWrapping;
  const conc=new THREE.MeshStandardMaterial({map:ctex,color:0xc9c4ba,roughness:0.9,side:THREE.DoubleSide});
  const add=(geos,mat)=>{ if(!geos.length) return;
    const m=new THREE.Mesh(mergeGeometries(geos.map(g=>{ for(const k of Object.keys(g.attributes)) if(!['position','normal','uv'].includes(k)) g.deleteAttribute(k); if(!g.attributes.uv) g.setAttribute('uv',new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count*2),2)); return g; }),false),mat);
    m.castShadow=true; m.receiveShadow=true; scene.add(m); };
  add(deckGeos,deckMat); add(sideGeos,conc); add([...wallGeos,...pierGeos],conc);
  return count;
}
export const _detailGeom={footprint,fitBox,streetEdge,pointInPoly,bbox,buildingHeight};
