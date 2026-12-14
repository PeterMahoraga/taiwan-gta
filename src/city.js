import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildingAtlas, atlasTileUV, ARCHETYPES, roofTexture, roadTexture,
         sidewalkTexture, grassTexture, signTexture, signAtlas, shopTexture,
         treeTexture, glowTexture, facadeTexture, concreteTexture } from './textures.js';
import { decodeChunk } from './chunkbin.js';
import { mergeByMaterial } from './geomerge.js';
import { getNetwork, loadSurfaces, flatSurface, raisedSurface, cumLengths, pointAt } from './streets.js';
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
export function extrudeFootprint(poly,height,tile){
  const shape=new THREE.Shape();
  poly.forEach((p,i)=>{ if(i===0) shape.moveTo(p[0],-p[1]); else shape.lineTo(p[0],-p[1]); });
  const uvGen={
    generateTopUV:(g,v,a,b,c)=>[a,b,c].map(i=>new THREE.Vector2(v[i*3]/16,v[i*3+1]/16)),
    generateSideWallUV:(g,v,a,b,c,d)=>[a,b,c,d].map(i=>{
      const u=((v[i*3]+v[i*3+1])/15)%1, vv=Math.min(1,Math.max(0,v[i*3+2]/height));
      return new THREE.Vector2(tile.u0+u*(tile.u1-tile.u0), tile.v0+vv*(tile.v1-tile.v0));
    }),
  };
  const g=new THREE.ExtrudeGeometry(shape,{depth:height,bevelEnabled:false,UVGenerator:uvGen});
  g.rotateX(-Math.PI/2);
  return g;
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
    this.facadeMat=new THREE.MeshStandardMaterial({map:atlas.map,
      emissiveMap:atlas.emissiveMap,emissive:0xffffff,emissiveIntensity:0,roughness:0.92});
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
      asphalt:new THREE.MeshStandardMaterial({map:roadTexture(),vertexColors:true,roughness:0.95,...off(4)}),
      paving:new THREE.MeshStandardMaterial({map:sidewalkTexture(),vertexColors:true,roughness:0.95,...off(2)}),
      grass:new THREE.MeshStandardMaterial({map:grassTexture(),roughness:1,...off(3)}),
      sidewalk:new THREE.MeshStandardMaterial({map:sidewalkTexture(),roughness:0.93}),
    };
    // kind -> [material, y, uv metres per repeat, tint]
    this.surfKinds={
      paving:  ['paving',-0.09,3,0xc9c4ba],
      campus:  ['paving',-0.08,3,0xc7ae92],
      plaza:   ['paving',-0.07,2.5,0xe6dccb],
      parking: ['asphalt',-0.06,6,0xb4b4b4],
      grass:   ['grass',-0.05,4,0xffffff],
      path:    ['paving',-0.03,2,0xd9cbb2],
      carriage:['asphalt',0,10,0xffffff],
    };
    this.uvSidewalk=2.4;
    this.surfFarMat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:0.95,...off(3)});
    // street furniture (instanced per chunk), shared materials
    this.propMats={
      leaf:new THREE.MeshStandardMaterial({map:treeTexture(),transparent:true,alphaTest:0.35,
        side:THREE.DoubleSide,roughness:1}),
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
    return this.index;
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
  // Trees, lamps, bins, hydrants along OSM roads that have sidewalks.
  // A segment belongs to the chunk holding its midpoint (no duplicates).
  buildStreetProps(meta,group,lod){
    const net=getNetwork(); if(!net) return;
    const b=meta.bounds;
    const trees=[],lamps=[],bins=[],hydrants=[];
    const dens=this.detailScale*(lod===0?1:0.5);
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
      for(let s=step*0.5;s<L-2;s+=step){
        const p=pointAt(r.pts,cum,s);
        if(p.x<b.minX||p.x>=b.maxX||p.z<b.minZ||p.z>=b.maxZ) continue;
        // skip near junctions: another road's carriageway close by
        const nx=-p.dz, nz=p.dx;
        for(const side of [-1,1]){
          const x=p.x+nx*off*side, z=p.z+nz*off*side;
          if(net.roadAt(x,z)) continue;
          const k=Math.round(s/step);
          const ry=Math.atan2(p.dx,p.dz);
          if(r.main&&k%3===0) lamps.push([x,0.15,z,ry]);
          else trees.push([x,0.15,z,ry]);
          if(k%7===3) bins.push([x+p.dx*2,0.15,z+p.dz*2,ry]);
          if(k%11===5) hydrants.push([x-p.dx*2,0.15,z-p.dz*2,ry]);
        }
      }
    }
    // 4 draw calls per chunk: every pole/trunk/bin/hydrant is one scaled
    // unit cylinder with a per-instance colour, plus leaves, lamp heads, glow.
    const dummy=new THREE.Object3D();
    const G=this.propGeos||(this.propGeos=makePropGeos());
    const cyl=[]; // [x,y,z,radius,height,color]
    for(const t of trees) cyl.push([t[0],t[1],t[2],0.2,3.2,0x5a4632]);
    for(const l of lamps) cyl.push([l[0],l[1],l[2],0.11,7.8,0x4a5058]);
    for(const b2 of bins) cyl.push([b2[0],b2[1],b2[2],0.32,0.85,0x2e6a4a]);
    for(const h of hydrants) cyl.push([h[0],h[1],h[2],0.18,0.62,0xc23a2a]);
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
    inst(G.leaves,this.propMats.leaf,trees);
    inst(G.lampHead,this.propMats.lampHead,lamps,false);
    if(lamps.length){
      const pg=new THREE.BufferGeometry();
      pg.setAttribute('position',new THREE.Float32BufferAttribute(
        lamps.flatMap(p=>[p[0]+Math.sin(p[3])*1.4,7.7,p[2]+Math.cos(p[3])*1.4]),3));
      group.add(new THREE.Points(pg,this.propMats.glow));
    }
    this.propCount=(this.propCount||0)+trees.length+lamps.length+bins.length+hydrants.length;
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
    const bGeos=[],detailGeos=[],arcadeGeos=[],signGeos=[],roadGeos=[];
    for(const b of buildings){
      const bb=bbox(b.polygon); if(!bb||bb.w<2||bb.d<2) continue;
      const levels=b.levels||Math.max(2,Math.round((b.height||15)/3.2));
      const height=buildingHeight(b);
      const area=bb.w*bb.d;
      const {dist:frontage,road}=distToMainRoad(bb.cx,bb.cz);
      const {archetype,variant}=classifyBuilding(b,levels,area,frontage);
      const tile=atlasTileUV(archetype,variant);
      let geo; try{ geo=extrudeFootprint(b.polygon,height,tile); }catch(e){ continue; }
      bGeos.push(geo);
      if(lod===0){
        colliders.push({x:bb.cx,z:bb.cz,hx:bb.w/2,hz:bb.d/2,h:height});
        const arch=ARCHETYPES[archetype], h1=hash(b.id*13+5);
        // parapet (女兒牆) along bbox top edge
        if(bb.w<95&&bb.d<95){
          const pw=0.28,ph=0.85;
          detailGeos.push(boxGeo(bb.w,ph,pw,bb.cx,height+ph/2,bb.cz-bb.d/2+pw/2));
          detailGeos.push(boxGeo(bb.w,ph,pw,bb.cx,height+ph/2,bb.cz+bb.d/2-pw/2));
          detailGeos.push(boxGeo(pw,ph,bb.d,bb.cx-bb.w/2+pw/2,height+ph/2,bb.cz));
          detailGeos.push(boxGeo(pw,ph,bb.d,bb.cx+bb.w/2-pw/2,height+ph/2,bb.cz));
          // roof water tank (水塔)
          if(h1<0.78) detailGeos.push(cylGeo(1.05,1.7,
            bb.cx+(h1-0.39)*bb.w*0.7,height+0.9,bb.cz+(hash(b.id*3)-0.5)*bb.d*0.55));
          // rooftop iron shed (頂樓加蓋)
          if(arch.roofshed||h1>0.62)
            detailGeos.push(boxGeo(bb.w*0.46,2.3,bb.d*0.42,bb.cx,height+1.15,bb.cz));
          // AC outdoor units + rain canopies (雨遮) on street facade
          const nAC=Math.round(arch.ac*6*this.detailScale);
          for(let i=0;i<nAC;i++){
            const fy=3.4+hash(b.id+i*31)*(height-4.5);
            if(fy<3.2||fy>height-1) continue;
            const fx=bb.cx+(hash(b.id+i*17)-0.5)*bb.w*0.8;
            detailGeos.push(boxGeo(0.85,0.62,0.3,fx,fy,bb.cz-bb.d/2-0.16));
            if(i%2===0) detailGeos.push(boxGeo(1.5,0.07,0.62,fx,fy+0.85,bb.cz-bb.d/2-0.32));
          }
        }
        // 騎樓 arcade: street-facing low-rise, columns + 2F slab one structure
        if(arch.arcade&&frontage<46&&levels<=8&&bb.w>7&&bb.d>7&&road){
          const nr=distToMainRoad(bb.cx,bb.cz);
          const horiz=Math.abs(nr.dirX)>=Math.abs(nr.dirZ);
          const side=horiz?Math.sign(bb.cz-nr.pz)||1:Math.sign(bb.cx-nr.px)||1;
          const depth=3.4, slabY=3.65;
          const front=horiz?bb.cz-side*(bb.d/2):bb.cx-side*(bb.w/2);
          const span=horiz?bb.w:bb.d;
          const nCol=Math.max(2,Math.round(span/4.2));
          for(let i=0;i<=nCol;i++){
            const t=-span/2+span*i/nCol;
            const cxp=horiz?bb.cx+t:front-side*depth;
            const czp=horiz?front-side*depth:bb.cz+t;
            arcadeGeos.push(cylGeo(0.3,slabY,cxp,slabY/2,czp,9));
          }
          // slab + beam connecting columns to building body
          if(horiz){
            arcadeGeos.push(boxGeo(span+0.4,0.42,depth+0.5,bb.cx,slabY+0.2,front-side*depth/2));
            arcadeGeos.push(boxGeo(span+0.4,0.7,0.4,bb.cx,slabY-0.15,front-side*(depth-0.1)));
          }else{
            arcadeGeos.push(boxGeo(depth+0.5,0.42,span+0.4,front-side*depth/2,slabY+0.2,bb.cz));
            arcadeGeos.push(boxGeo(0.4,0.7,span+0.4,front-side*(depth-0.1),slabY-0.15,bb.cz));
          }
          arcadeCount++;
          // vertical sign (直立招牌) on arcade corner
          if(hash(b.id*29)<arch.sign){
            const sx=horiz?bb.cx+span/2-0.6:front-side*(depth+0.5);
            const sz=horiz?front-side*(depth+0.5):bb.cz+span/2-0.6;
            const sg=new THREE.BoxGeometry(1.0,4.4,0.16);
            // remap +z/-z face UVs to one sign tile
            const uv=sg.attributes.uv, tileIdx=Math.floor(hash(b.id*41)*12);
            for(let vi=0;vi<uv.count;vi++)
              uv.setX(vi,(tileIdx+uv.getX(vi))/12);
            sg.applyMatrix4(new THREE.Matrix4()
              .makeRotationY(horiz?0:Math.PI/2).setPosition(sx,4.4,sz));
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
    if(lod===0&&props) this.buildStreetProps(meta,group,lod);
    // water: OSM polygons/polylines only (no global plane, city cannot flood)
    const waterGeos=[];
    for(const w of data.water){
      if(w.polygon&&w.polygon.length>=3){
        try{ waterGeos.push(extrudeFootprint(w.polygon,0.05,atlasTileUV(2,0))); }catch(e){}
        if(lod===0&&this.waterBodies.length<400) this.waterBodies.push({polygon:w.polygon,surfaceY:0.05});
      }else if(w.polyline&&w.polyline.length>=2){
        waterGeos.push(ribbon(w.polyline,5,0.045));
        if(lod===0&&this.waterBodies.length<400) this.waterBodies.push({polyline:w.polyline,width:5,surfaceY:0.045});
      }
    }
    if(waterGeos.length){
      const m=new THREE.Mesh(mergeGeometries(waterGeos.map(g=>g.index?g.toNonIndexed():g),false),
        new THREE.MeshStandardMaterial({color:0x2a6a9a,roughness:0.15,metalness:0.3,
          transparent:true,opacity:0.82}));
      group.add(m);
    }
    return {group,lod,props,colliders,buildingCount:buildings.length,arcadeCount};
  }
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
  const leafParts=[0,Math.PI/2,Math.PI/4].map(ry=>{
    const g=new THREE.PlaneGeometry(5.6,5.2); g.translate(0,5.4,0); g.rotateY(ry); return g; });
  const leaves=mergeGeometries(leafParts,false);
  const arm=new THREE.BoxGeometry(0.08,0.08,1.5); arm.translate(0,7.75,0.7);
  const head=new THREE.BoxGeometry(0.34,0.14,0.7); head.translate(0,7.65,1.4);
  const lampHead=mergeGeometries([arm,head],false);
  return {cyl,leaves,lampHead};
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
  const baseMat=new THREE.MeshStandardMaterial({map:concreteTexture(),roughness:0.97,color:0xb9b6ae});
  if(baseMat.map) baseMat.map.repeat.set(size/6,size/6);
  const ground=new THREE.Mesh(new THREE.PlaneGeometry(size,size),baseMat);
  ground.rotation.x=-Math.PI/2; ground.position.set(cx,-0.12,cz);
  ground.receiveShadow=true; scene.add(ground);
  buildLandmarks(scene,colliders);
  if(net) stats.bridges=buildBridges(scene,net);
  return {colliders,stats,lampHeads:null,trafficLights:null,lampGlow:null,propGroup:null};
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
  const deckGeos=[],wallGeos=[],pierGeos=[];
  let count=0;
  for(const r of net.roads){
    if(!r.bridge||!r.h||r.pts.length<2) continue;
    const H=r.h; if(Math.max(...H)<2.5) continue;
    count++;
    const hw=r.w/2+0.6;
    const pos=[],uv=[],idx=[],wpos=[],widx=[];
    let dist=0;
    for(let i=0;i<r.pts.length;i++){
      const p=r.pts[i], q=r.pts[Math.min(i+1,r.pts.length-1)], o=r.pts[Math.max(i-1,0)];
      let dx=q[0]-o[0], dz=q[1]-o[1]; const L=Math.hypot(dx,dz)||1; dx/=L; dz/=L;
      const nx=-dz, nz=dx, y=H[i]??H[H.length-1];
      if(i>0) dist+=Math.hypot(p[0]-r.pts[i-1][0],p[1]-r.pts[i-1][1]);
      // deck top + underside
      pos.push(p[0]+nx*hw,y,p[1]+nz*hw, p[0]-nx*hw,y,p[1]-nz*hw,
               p[0]+nx*hw,y-1.2,p[1]+nz*hw, p[0]-nx*hw,y-1.2,p[1]-nz*hw);
      uv.push(0,dist/10,1,dist/10,0,dist/10,1,dist/10);
      // parapets (two thin walls, 1 m)
      for(const sd of [1,-1]) wpos.push(p[0]+nx*hw*sd,y,p[1]+nz*hw*sd, p[0]+nx*hw*sd,y+1,p[1]+nz*hw*sd);
      if(i>0){
        const a=(i-1)*4, c=i*4;
        idx.push(a,a+1,c, a+1,c+1,c, a+2,c+2,a+3, a+3,c+2,c+3,   // top, bottom
                 a,c,a+2, a+2,c,c+2, a+1,a+3,c+1, a+3,c+3,c+1);   // sides
        const wa=(i-1)*4, wc=i*4;
        widx.push(wa,wc,wa+1, wa+1,wc,wc+1, wa+2,wa+3,wc+2, wa+3,wc+3,wc+2,
                  wa,wa+1,wc, wa+1,wc+1,wc, wa+2,wc+2,wa+3, wa+3,wc+2,wc+3);
      }
    }
    const dg=new THREE.BufferGeometry();
    dg.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    dg.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    dg.setIndex(idx); dg.computeVertexNormals(); deckGeos.push(dg.toNonIndexed());
    const wg=new THREE.BufferGeometry();
    wg.setAttribute('position',new THREE.Float32BufferAttribute(wpos,3));
    wg.setIndex(widx); wg.computeVertexNormals(); wallGeos.push(wg.toNonIndexed());
    // piers
    const cum=cumLengths(r.pts), L=cum[cum.length-1];
    for(let s=12;s<L-6;s+=24){
      const p=pointAt(r.pts,cum,s);
      const i=p.i, t=(s-cum[i-1])/((cum[i]-cum[i-1])||1);
      const y=(H[i-1]??0)*(1-t)+(H[i]??0)*t;
      if(y<4) continue;
      const pg=new THREE.CylinderGeometry(0.9,1.0,y-1.2,10);
      pg.translate(p.x,(y-1.2)/2,p.z); pierGeos.push(pg.toNonIndexed());
    }
  }
  const deckMat=new THREE.MeshStandardMaterial({map:roadTexture(),color:0x9a9a9a,roughness:0.95,side:THREE.DoubleSide});
  const conc=new THREE.MeshStandardMaterial({color:0x9c9890,roughness:0.92,side:THREE.DoubleSide});
  const add=(geos,mat)=>{ if(!geos.length) return;
    const m=new THREE.Mesh(mergeGeometries(geos,false),mat); m.castShadow=true; m.receiveShadow=true; scene.add(m); };
  for(const gg of deckGeos) gg.deleteAttribute('normal'), gg.computeVertexNormals();
  add(deckGeos,deckMat); add(wallGeos,conc); add(pierGeos,conc);
  return count;
}
