import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildingAtlas, atlasTileUV, ARCHETYPES, roofTexture, roadTexture,
         sidewalkTexture, grassTexture, signTexture, signAtlas, shopTexture,
         treeTexture, glowTexture, facadeTexture } from './textures.js';
import { decodeChunk } from './chunkbin.js';
import { mergeByMaterial } from './geomerge.js';
// Self-made procedural city streamed from OSM binary chunks (TGC1).
// Buildings: OSM footprint extruded, archetype (20) x variant (4) chosen by
// OSM type / levels / area / street frontage, all sharing ONE atlas material.
// LOD: near = facade+roof+arcade+details, mid = facade+roof,
// far = merged impostor boxes (single flat material). Chunks load/unload
// around the player; colliders are only created for near chunks.
let seed=1234; const rnd=()=>{ seed=(seed*16807)%2147483647; return seed/2147483647; };
const hash=n=>{ let x=(n^0x9e3779b9)>>>0; x=Math.imul(x^(x>>>16),0x45d9f3b);
  x=Math.imul(x^(x>>>16),0x45d9f3b); return ((x^(x>>>16))>>>0)/4294967296; };

export const MAIN_ROADS=[
  {name:'忠孝東路三段',x1:-520,z1:0,x2:520,z2:0,w:34,axis:'ew'},
  {name:'新生南路一段',x1:-95,z1:-520,x2:-95,z2:520,w:30,axis:'ns'},
  {name:'復興南路一段',x1:300,z1:-520,x2:300,z2:520,w:30,axis:'ns'},
  {name:'仁愛路三段',x1:-520,z1:300,x2:520,z2:300,w:32,axis:'ew'},
  {name:'長安東路二段',x1:-520,z1:-420,x2:520,z2:-420,w:26,axis:'ew'},
  {name:'建國南路一段',x1:150,z1:-520,x2:150,z2:520,w:30,axis:'ns'},
  {name:'市民大道三段',x1:-520,z1:-150,x2:520,z2:-150,w:28,axis:'ew'},
  {name:'濟南路三段',x1:-520,z1:130,x2:520,z2:130,w:18,axis:'ew'},
  {name:'臨沂街',x1:40,z1:-420,x2:40,z2:300,w:10,axis:'ns'},
  {name:'金山南路一段',x1:-260,z1:-520,x2:-260,z2:520,w:24,axis:'ns'},
];
export function distToMainRoad(x,z){
  let best=1e9,road=null;
  for(const r of MAIN_ROADS){
    const d=r.axis==='ew'?Math.abs(z-r.z1):Math.abs(x-r.x1);
    if(d<best){ best=d; road=r; }
  }
  return {dist:best,road};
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
    this.radii={near:430,mid:760,far:1250}; // metres, quality-scaled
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
    this.roadMat=new THREE.MeshStandardMaterial({color:0x3a3d42,roughness:0.97});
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
    if(q==='low'){ this.radii={near:300,mid:520,far:800}; this.detailScale=0.45; }
    else if(q==='medium'){ this.radii={near:380,mid:680,far:1050}; this.detailScale=0.75; }
    else { this.radii={near:430,mid:760,far:1250}; this.detailScale=1; }
    // force LOD re-evaluation next update
    for(const e of this.loaded.values()) e.lod=-1;
  }
  setNight(night){
    this.facadeMat.emissiveIntensity=night?0.85:0;
    this.signMat.emissiveIntensity=night?0.55:0;
  }
  chunkKey(cx,cz){ return cx+','+cz; }
  async update(px,pz){
    if(!this.index) return;
    const want=new Map();
    for(const c of this.index.chunks){
      const cx=(c.bounds.minX+c.bounds.maxX)/2, cz=(c.bounds.minZ+c.bounds.maxZ)/2;
      const d=Math.hypot(cx-px,cz-pz);
      const lod=d<this.radii.near?0:d<this.radii.mid?1:d<this.radii.far?2:-1;
      if(lod>=0) want.set(this.chunkKey(c.cx,c.cz),{meta:c,lod,center:[cx,cz]});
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
      if(cur&&cur.lod===w.lod) continue;
      if(builds>=3) break;
      if(this.loading.has(key)) continue;
      builds++;
      this.loading.add(key);
      this.buildChunk(w.meta,w.lod).then(entry=>{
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
  async buildChunk(meta,lod){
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
      return {group,lod,colliders,buildingCount:buildings.length,arcadeCount:0};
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
          const horiz=road.axis==='ew';
          const side=horiz?Math.sign(bb.cz-road.z1)||1:Math.sign(bb.cx-road.x1)||1;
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
    // OSM minor roads
    for(const r of data.roads){
      if(!r.polyline||r.polyline.length<2||r.tunnel) continue;
      const w=r.highway==='primary'?15:r.highway==='secondary'?11.5:r.highway==='tertiary'?8.5:
              r.highway==='residential'||r.highway==='unclassified'?6.5:3.8;
      roadGeos.push(ribbon(r.polyline,w,0.028));
    }
    addMerged(roadGeos,this.roadMat,false);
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
    // green areas as flat tinted polygons
    const greenGeos=[];
    for(const gn of data.green){
      if(!gn.polygon||gn.polygon.length<3) continue;
      try{ const g=extrudeFootprint(gn.polygon,0.06,atlasTileUV(2,0)); greenGeos.push(g); }catch(e){}
    }
    if(greenGeos.length){
      const m=new THREE.Mesh(mergeGeometries(greenGeos.map(g=>g.index?g.toNonIndexed():g),false),
        new THREE.MeshStandardMaterial({color:0x4d7038,roughness:1}));
      m.receiveShadow=true; group.add(m);
    }
    return {group,lod,colliders,buildingCount:buildings.length,arcadeCount};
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

// Static base: ground, main roads, landmarks, props (always loaded, few calls)
export function buildBase(scene){
  const colliders=[]; const stats={props:0};
  const ground=new THREE.Mesh(new THREE.PlaneGeometry(2400,2400),
    new THREE.MeshStandardMaterial({map:grassTexture(),roughness:1}));
  ground.material.map.repeat.set(160,160); ground.rotation.x=-Math.PI/2;
  ground.receiveShadow=true; scene.add(ground);
  const roadMat=new THREE.MeshStandardMaterial({map:roadTexture(),roughness:0.96});
  const walkMat=new THREE.MeshStandardMaterial({map:sidewalkTexture(),roughness:0.98});
  walkMat.map.repeat.set(30,30);
  const walkGeos=[],roadGeos=[];
  for(const r of MAIN_ROADS){
    walkGeos.push(ribbon([[r.x1,r.z1],[r.x2,r.z2]],r.w+7,0.015));
    roadGeos.push(ribbon([[r.x1,r.z1],[r.x2,r.z2]],r.w,0.035));
  }
  const walk=new THREE.Mesh(mergeGeometries(walkGeos.map(g=>g.toNonIndexed()),false),walkMat);
  walk.receiveShadow=true; scene.add(walk);
  const road=new THREE.Mesh(mergeGeometries(roadGeos.map(g=>g.toNonIndexed()),false),roadMat);
  road.receiveShadow=true; scene.add(road);
  buildLandmarks(scene,colliders);
  const props=buildProps(scene);
  stats.props=props.count;
  return {colliders,stats,lampHeads:props.lampHeads,trafficLights:props.trafficLights,
          lampGlow:props.lampGlow,propGroup:props.group};
}
function buildLandmarks(scene,colliders){
  const g=new THREE.Group();
  const stone=new THREE.MeshStandardMaterial({color:0xb8b0a0,roughness:0.9});
  const darkStone=new THREE.MeshStandardMaterial({color:0x5a564e,roughness:0.9});
  for(const sx of [-7,7]){ const p=new THREE.Mesh(new THREE.BoxGeometry(1.4,6.5,1.4),stone);
    p.position.set(sx,3.25,26); p.castShadow=true; g.add(p);
    colliders.push({x:sx,z:26,hx:0.7,hz:0.7,h:6.5}); }
  const beam=new THREE.Mesh(new THREE.BoxGeometry(17,1.5,1.6),darkStone);
  beam.position.set(0,6.6,26); beam.castShadow=true; g.add(beam);
  const sign=new THREE.Mesh(new THREE.BoxGeometry(12,1.15,0.18),
    new THREE.MeshStandardMaterial({map:signTexture('國立臺北科技大學','#24304a','#f5eeda')}));
  sign.rotation.z=Math.PI/2; sign.scale.set(0.24,2.6,1); sign.position.set(0,6.6,25.05); g.add(sign);
  const campus=new THREE.Mesh(new THREE.BoxGeometry(64,26,34),
    new THREE.MeshStandardMaterial({map:facadeTexture(8,8),roughness:0.92}));
  campus.position.set(0,13,58); campus.castShadow=true; campus.receiveShadow=true; g.add(campus);
  colliders.push({x:0,z:58,hx:32,hz:17,h:26});
  const shop=new THREE.Mesh(new THREE.BoxGeometry(16,5.5,11),
    new THREE.MeshStandardMaterial({map:shopTexture(),roughness:0.85}));
  shop.position.set(34,2.75,20); shop.castShadow=true; g.add(shop);
  colliders.push({x:34,z:20,hx:8,hz:5.5,h:5.5});
  for(let i=0;i<5;i++){ const col=new THREE.Mesh(new THREE.CylinderGeometry(0.28,0.28,3.6,10),stone);
    col.position.set(27+i*3.6,1.8,13.6); col.castShadow=true; g.add(col); }
  const arcadeRoof=new THREE.Mesh(new THREE.BoxGeometry(16.5,0.35,2.6),darkStone);
  arcadeRoof.position.set(34,3.75,13.8); g.add(arcadeRoof);
  const signs=[['牛肉麵','#b03030',-30,15],['檳榔','#1d7a3a',52,14],['機車行','#2456a8',-52,-16],
               ['藥局','#1d8a5f',70,-16],['早餐店','#e07a1d',-70,15],['旅館','#6a3a8a',92,15]];
  for(const [text,bg,x,z] of signs){
    const s=new THREE.Mesh(new THREE.BoxGeometry(1.05,4.6,0.16),
      new THREE.MeshStandardMaterial({map:signTexture(text,bg),roughness:0.7}));
    s.position.set(x,4.6,z); s.castShadow=true; g.add(s);
    const pole=new THREE.Mesh(new THREE.CylinderGeometry(0.07,0.07,4.6,6),darkStone);
    pole.position.set(x,2.3,z); g.add(pole);
  }
  const stall=new THREE.Mesh(new THREE.BoxGeometry(2.6,2.5,2.2),
    new THREE.MeshStandardMaterial({color:0xd8e6ea,roughness:0.4,transparent:true,opacity:0.8}));
  stall.position.set(52,1.25,17); stall.castShadow=true; g.add(stall);
  const stallRoof=new THREE.Mesh(new THREE.BoxGeometry(3,0.14,2.6),
    new THREE.MeshStandardMaterial({color:0x1d7a3a,roughness:0.8}));
  stallRoof.position.set(52,2.65,17); g.add(stallRoof);
  colliders.push({x:52,z:17,hx:1.3,hz:1.1,h:2.6});
  const temple=new THREE.Group(); temple.position.set(-150,0,86);
  const hall=new THREE.Mesh(new THREE.BoxGeometry(15,6,11),
    new THREE.MeshStandardMaterial({color:0x9a4a38,roughness:0.9}));
  hall.position.y=3; hall.castShadow=true; temple.add(hall);
  for(const [y,s] of [[7.1,1],[8.5,0.66]]){
    const roof=new THREE.Mesh(new THREE.ConeGeometry(11*s,2.6,4),
      new THREE.MeshStandardMaterial({color:0xc46a24,roughness:0.85,flatShading:true}));
    roof.position.y=y; roof.rotation.y=Math.PI/4; roof.scale.set(1.25,1,0.85);
    roof.castShadow=true; temple.add(roof);
  }
  g.add(temple); colliders.push({x:-150,z:86,hx:7.5,hz:5.5,h:9});
  scene.add(g);
}
function buildProps(scene){
  const group=new THREE.Group(); scene.add(group);
  let count=0;
  const dummy=new THREE.Object3D();
  const addInstanced=(geo,mat,positions,ryFn)=>{
    const im=new THREE.InstancedMesh(geo,mat,positions.length);
    positions.forEach((p,i)=>{ dummy.position.set(p[0],p[1],p[2]);
      dummy.rotation.set(0,ryFn?ryFn(i):0,0); dummy.scale.setScalar(1);
      dummy.updateMatrix(); im.setMatrixAt(i,dummy.matrix); });
    im.castShadow=true; im.receiveShadow=true; group.add(im); count+=positions.length; return im;
  };
  const treePos=[],lampPos=[],polePos=[],binPos=[],hydrantPos=[],scooterBayPos=[];
  for(const r of MAIN_ROADS){
    const horiz=r.axis==='ew';
    for(let d=-500;d<520;d+=26){
      const off=r.w/2+3.2;
      if(horiz){ treePos.push([d,0,r.z1-off],[d+13,0,r.z1+off]);
        if(d%78===0){ lampPos.push([d,0,r.z1-off+1]); polePos.push([d+30,0,r.z1+off+1]); } }
      else { treePos.push([r.x1-off,0,d],[r.x1+off,0,d+13]);
        if(d%78===0){ lampPos.push([r.x1-off+1,0,d]); polePos.push([r.x1+off+1,0,d+30]); } }
    }
  }
  for(let i=0;i<70;i++) binPos.push([-480+rnd()*960,0,(rnd()<0.5?-1:1)*(20+rnd()*260)]);
  for(let i=0;i<26;i++) hydrantPos.push([-420+rnd()*840,0,(rnd()<0.5?-1:1)*(19+rnd()*120)]);
  for(let i=0;i<60;i++) scooterBayPos.push([-240+i*4.2,0.045,20.5]);
  const trunkGeo=new THREE.CylinderGeometry(0.16,0.24,3.2,7); trunkGeo.translate(0,1.6,0);
  addInstanced(trunkGeo,new THREE.MeshStandardMaterial({color:0x5a4632,roughness:1}),treePos);
  const leafMat=new THREE.MeshStandardMaterial({map:treeTexture(),transparent:true,alphaTest:0.35,
    side:THREE.DoubleSide,roughness:1});
  for(const ry of [0,Math.PI/2,Math.PI/4]){
    const leafGeo=new THREE.PlaneGeometry(5.6,5.2); leafGeo.translate(0,5.4,0);
    addInstanced(leafGeo,leafMat,treePos,()=>ry);
  }
  const lampGeo=new THREE.CylinderGeometry(0.09,0.12,7.5,7); lampGeo.translate(0,3.75,0);
  addInstanced(lampGeo,new THREE.MeshStandardMaterial({color:0x4a5058,roughness:0.6,metalness:0.6}),lampPos);
  const lampHeadGeo=new THREE.SphereGeometry(0.3,10,8); lampHeadGeo.translate(0,7.6,0);
  const lampHeads=addInstanced(lampHeadGeo,
    new THREE.MeshStandardMaterial({color:0xfff2cc,emissive:0xffd98a,emissiveIntensity:0}),lampPos);
  // night glow points (one draw call)
  const glowGeo=new THREE.BufferGeometry();
  glowGeo.setAttribute('position',new THREE.Float32BufferAttribute(
    lampPos.flatMap(p=>[p[0],7.6,p[2]]),3));
  const lampGlow=new THREE.Points(glowGeo,new THREE.PointsMaterial({map:glowTexture(),
    size:7,transparent:true,opacity:0,depthWrite:false,blending:THREE.AdditiveBlending,
    sizeAttenuation:true}));
  group.add(lampGlow);
  const poleGeo=new THREE.CylinderGeometry(0.14,0.18,10.5,7); poleGeo.translate(0,5.25,0);
  addInstanced(poleGeo,new THREE.MeshStandardMaterial({color:0x6a625a,roughness:0.95}),polePos);
  const crossGeo=new THREE.BoxGeometry(2.4,0.12,0.12); crossGeo.translate(0,9.8,0);
  addInstanced(crossGeo,new THREE.MeshStandardMaterial({color:0x55504a,roughness:0.95}),polePos);
  const binGeo=new THREE.CylinderGeometry(0.34,0.3,0.85,10); binGeo.translate(0,0.43,0);
  addInstanced(binGeo,new THREE.MeshStandardMaterial({color:0x2e6a4a,roughness:0.8}),binPos);
  const hydGeo=new THREE.CylinderGeometry(0.17,0.2,0.62,9); hydGeo.translate(0,0.31,0);
  addInstanced(hydGeo,new THREE.MeshStandardMaterial({color:0xc23a2a,roughness:0.6}),hydrantPos);
  const bayGeo=new THREE.PlaneGeometry(1.1,2.2); bayGeo.rotateX(-Math.PI/2);
  addInstanced(bayGeo,new THREE.MeshStandardMaterial({color:0xe8e8e8,transparent:true,opacity:0.5}),scooterBayPos);
  // traffic lights: two instanced sets (EW-facing / NS-facing) so phases differ
  const tlEW=[],tlNS=[];
  for(const x of [-95,40,150,300]) for(const z of [0,130,300,-150]){
    tlEW.push([x+16,0,z+16],[x-16,0,z-16]);
    tlNS.push([x+16,0,z-16],[x-16,0,z+16]);
  }
  const tlPole=new THREE.CylinderGeometry(0.09,0.11,5.6,7); tlPole.translate(0,2.8,0);
  addInstanced(tlPole,new THREE.MeshStandardMaterial({color:0x3f454d,metalness:0.6,roughness:0.5}),[...tlEW,...tlNS]);
  const tlBox=new THREE.BoxGeometry(0.42,1.15,0.34); tlBox.translate(0,5.5,0);
  addInstanced(tlBox,new THREE.MeshStandardMaterial({color:0x22262b,roughness:0.7}),[...tlEW,...tlNS]);
  const mkLights=pos=>{
    const g=new THREE.SphereGeometry(0.14,8,8); g.translate(0,5.5,0);
    return addInstanced(g,new THREE.MeshStandardMaterial({color:0x33dd66,
      emissive:0x18aa44,emissiveIntensity:1.6}),pos);
  };
  const trafficLights={ew:mkLights(tlEW),ns:mkLights(tlNS)};
  return {count,lampHeads,trafficLights,lampGlow,group};
}
