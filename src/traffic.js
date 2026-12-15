import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getNetwork, cumLengths, pointAt } from './streets.js';
import { deckClearance } from './elevated.js';
import { kenneyLoader, KENNEY_SCALE, KENNEY_WIDTH, WHEELS } from './playercar.js';
import { buildScooter } from './vehicle.js';
// Ambient traffic: simplified merged-geometry cars driving the OSM main-road
// graph (network.json), right-hand lanes, signals at junctions where three
// or more main-road arms meet, simple car-following and yielding.
// Each car = 3 meshes (paint merged / glass / wheels) to bound draw calls.
const COLORS=[0xb8bcc0,0x2a2e34,0xe8e8e8,0x7a1f24,0x2456a8,0x3a6a4a,0xf2c618,0x8a8f96];
// Kenney Car Kit (CC0) models for traffic, loaded once by loadTrafficModels();
// every traffic car is a clone (shared geometry and materials; burnObject
// swaps materials per mesh, so burning one clone leaves the others alone).
// Until they load (and in node tests) the procedural boxes below stand in.
const KENNEY_DIR='models/kenney-car-kit/Models/GLB format/';
export const TRAFFIC_MODELS={sedan:'sedan.glb',taxi:'taxi.glb',suv:'suv.glb',hatch:'hatchback-sports.glb',
  van:'van.glb',delivery:'delivery.glb',truck:'truck.glb',police:'police.glb',sport:'sedan-sports.glb',lux:'suv-luxury.glb',
  ambulance:'ambulance.glb',fire:'firetruck.glb',garbage:'garbage-truck.glb',flatbed:'truck-flat.glb',pickup:'delivery-flat.glb'};
// how often each kind turns up on the road. Taipei streets are mostly
// scooters, taxis and small cars; buses are the self-made city bus below,
// scooters the self-made scooter (src/vehicle.js) with a rider.
export const MIX=['scooter','sedan','scooter','taxi','scooter','suv','scooter2','sedan','bus','scooter','hatch','taxi',
  'scooter','van','delivery','scooter2','sedan','truck','scooter','lux','bus','sport','scooter','pickup','taxi','scooter',
  'flatbed','suv','scooter2','garbage','sedan','scooter','police','ambulance','scooter','fire'];
export const isScooter=t=>t==='scooter'||t==='scooter2';
// Chinese names for the vehicle prompt
export const TRAFFIC_NAMES={sedan:'轎車',taxi:'計程車',suv:'休旅車',hatch:'小鋼砲',van:'廂型車',delivery:'貨車',truck:'卡車',
  police:'警車',sport:'跑車',lux:'豪華休旅車',ambulance:'救護車',fire:'消防車',garbage:'垃圾車',flatbed:'平板貨車',pickup:'小貨車',
  bus:'公車',scooter:'機車',scooter2:'機車'};
let models=null;
export async function loadTrafficModels(){
  if(models) return models;
  const loader=kenneyLoader(), out={};
  await Promise.all(Object.entries(TRAFFIC_MODELS).map(async([k,file])=>{
    try{
      const obj=(await loader.loadAsync(KENNEY_DIR+file)).scene;
      // the drivable car's proportions, so a car taken from traffic matches its physics
      obj.scale.set(KENNEY_SCALE*KENNEY_WIDTH,KENNEY_SCALE,KENNEY_SCALE);
      obj.updateMatrixWorld(true);
      const box=new THREE.Box3().setFromObject(obj), size=box.getSize(new THREE.Vector3());
      obj.position.y=-box.min.y;
      obj.traverse(o=>{ if(o.isMesh){ o.castShadow=true; o.receiveShadow=false; o.userData.shared=true; } });
      out[k]={obj,length:size.z,width:size.x};
    }catch(e){ console.warn('traffic model failed',file,e); }
  }));
  models=out; return out;
}
export const randomKind=()=>MIX[Math.floor(Math.random()*MIX.length)];
function kenneyCar(type){
  const m=models&&models[type]; if(!m) return null;
  const g=new THREE.Group(), model=m.obj.clone(true); g.add(model);
  const v={group:g,length:m.length,width:m.width,model,kenney:type,
    wheels:WHEELS.map(n=>model.getObjectByName(n)).filter(Boolean)};
  mergeVehicleVisual(v);   // body/grill/spare wheel -> one mesh, wheels stay nodes
  return v;
}
// --- merged vehicle visuals -------------------------------------------------
// A procedural scooter is ~126 small meshes (chain links, tread blocks,
// cooling fins); at spawn the Taipei traffic alone was ~400 draw calls.
// mergeVehicleVisual bakes every static mesh into a handful of
// vertex-coloured buckets (matte / paint / chrome / emissive / glass, plus
// one bucket per textured material), keeping the wheel and steering groups
// as nodes (merged inside themselves) so a vehicle taken by the player
// still rolls and steers, and the rider as its own mesh so it can get off.
// Geometry and colours are unchanged; only the material response is
// bucketed. Exported for main.js: the player's own scooter and the parked
// scooters are built there straight from src/vehicle.js.
const BUCKET_MATS={};
function bucketMaterial(kind,src){
  if(kind.startsWith('map:')) return src;   // textured (Kenney colormap): keep as is
  if(BUCKET_MATS[kind]) return BUCKET_MATS[kind];
  const defs={
    matte:{roughness:0.85,metalness:0.05},
    paint:{roughness:0.35,metalness:0.5,envMapIntensity:0.9},
    chrome:{roughness:0.18,metalness:0.9},
    wheel:{roughness:0.55,metalness:0.35},   // tyre+hub+spokes in one mesh
    emissive:{roughness:0.4,metalness:0,emissive:0xffffff,emissiveIntensity:0.32},
    glass:{color:0x9fc8dd,roughness:0.08,metalness:0.4,transparent:true,opacity:0.55},
  };
  const m=new THREE.MeshStandardMaterial({vertexColors:kind!=='glass',...defs[kind]});
  if(kind==='emissive'){
    // lens colour rides in the vertex colour; make it glow with that colour
    m.onBeforeCompile=sh=>{ sh.fragmentShader=sh.fragmentShader.replace(
      '#include <emissivemap_fragment>','#include <emissivemap_fragment>\n totalEmissiveRadiance *= vColor;'); };
    m.customProgramCacheKey=()=>'vehicle-emissive-vcolor';
  }
  BUCKET_MATS[kind]=m; return m;
}
function bucketOf(mat){
  if(mat.map) return 'map:'+mat.map.uuid;
  if(mat.transparent) return 'glass';
  if(mat.emissive&&mat.emissiveIntensity>0&&mat.emissive.getHex()!==0) return 'emissive';
  if(mat.metalness>=0.85) return 'chrome';
  if(mat.metalness>=0.35) return 'paint';
  return 'matte';
}
function mergeInto(parent,meshes,inv,cast,forceKind=null){
  const by=new Map();
  for(const m of meshes){
    const mat=Array.isArray(m.material)?m.material[0]:m.material;
    const kind=forceKind&&!mat.map&&!mat.transparent?forceKind:bucketOf(mat);
    let g=m.geometry.index?m.geometry.toNonIndexed():m.geometry.clone();
    for(const k of Object.keys(g.attributes))
      if(!['position','normal','uv','color'].includes(k)) g.deleteAttribute(k);
    if(!g.attributes.uv)
      g.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(g.attributes.position.count*2),2));
    // diffuse colour -> vertex colour (existing vertex colours multiplied in)
    const col=mat.color||new THREE.Color(0xffffff), n=g.attributes.position.count;
    const c=new Float32Array(n*3), old=g.attributes.color;
    for(let i=0;i<n;i++){
      const r=old&&mat.vertexColors?old.getX(i):1,
            gg=old&&mat.vertexColors?old.getY(i):1,
            b=old&&mat.vertexColors?old.getZ(i):1;
      c[i*3]=r*col.r; c[i*3+1]=gg*col.g; c[i*3+2]=b*col.b;
    }
    g.setAttribute('color',new THREE.BufferAttribute(c,3));
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv,m.matrixWorld));
    if(!by.has(kind)) by.set(kind,{mat,geos:[]});
    by.get(kind).geos.push(g);
    if(m.parent) m.parent.remove(m);
    if(!m.userData.shared) m.geometry.dispose();
  }
  for(const [kind,{mat,geos}] of by){
    const mesh=new THREE.Mesh(geos.length>1?mergeGeometries(geos,false):geos[0],
      bucketMaterial(kind,mat));
    mesh.castShadow=cast&&kind!=='glass'&&kind!=='emissive';
    mesh.receiveShadow=kind==='matte'||kind==='paint';
    parent.add(mesh);
  }
}
export function mergeVehicleVisual(v){
  const root=v.group||v;
  root.updateMatrixWorld(true);
  const keep=new Set([...(v.wheels||[]),v.steering].filter(Boolean));
  const underKeep=o=>{ for(let p=o;p;p=p.parent) if(keep.has(p)) return true; return false; };
  const statics=[];
  root.traverse(o=>{ if(o.isMesh&&o!==v.rider&&!underKeep(o)) statics.push(o); });
  if(statics.length>1) mergeInto(root,statics,root.matrixWorld.clone().invert(),true);
  for(const node of keep){
    const meshes=[]; node.traverse(o=>{ if(o.isMesh) meshes.push(o); });
    if(meshes.length<2) continue;
    node.updateMatrixWorld(true);
    mergeInto(node,meshes,node.matrixWorld.clone().invert(),false,'wheel');
  }
  return v;
}
// a rider sitting on a traffic scooter: merged boxes, shared by every scooter
let riderGeo=null;
const RIDER_SHIRTS=[0x2e5f8a,0x8a2f35,0x3f7a55,0x24272c,0xd9b44a,0xe8e8e8,0x5a4a8a];
const HELMETS=[0xf2f2f0,0xd23a2a,0x2456a8,0x1b1d20,0xf2c618,0xe07ab0];
function riderGeometry(){
  if(riderGeo) return riderGeo;
  const parts=[], col=new THREE.Color();
  // [w,h,d, x,y,z, rotX, colour slot]: 0 shirt, 1 trousers, 2 skin, 3 helmet
  const P=[[0.38,0.58,0.24,0,1.40,-0.30,-0.12,0],[0.17,0.16,0.48,-0.11,1.02,-0.12,0,1],[0.17,0.16,0.48,0.11,1.02,-0.12,0,1],
    [0.14,0.48,0.14,-0.13,0.74,0.13,0.15,1],[0.14,0.48,0.14,0.13,0.74,0.13,0.15,1],
    [0.11,0.11,0.52,-0.24,1.42,0.02,-0.45,0],[0.11,0.11,0.52,0.24,1.42,0.02,-0.45,0],
    [0.2,0.2,0.22,0,1.80,-0.27,0,2],[0.29,0.27,0.31,0,1.86,-0.27,0,3]];
  const slots=[[0.75,0.75,0.75],[0.13,0.14,0.17],[0.79,0.55,0.39],[1,1,1]];
  for(const [w,h,d,x,y,z,rx,k] of P){
    const g=new THREE.BoxGeometry(w,h,d).toNonIndexed();
    g.applyMatrix4(new THREE.Matrix4().makeRotationX(rx).setPosition(x,y,z));
    const c=new Float32Array(g.attributes.position.count*3), [r,gg,b]=slots[k];
    for(let i=0;i<c.length;i+=3){ c[i]=r; c[i+1]=gg; c[i+2]=b; }
    g.setAttribute('color',new THREE.BufferAttribute(c,3));
    g.setAttribute('slot',new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(k),1));
    parts.push(g);
  }
  riderGeo=mergeGeometries(parts,false); return riderGeo;
}
let riderMat=null;
const riderMaterial=()=>riderMat||(riderMat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:0.8}));
function trafficScooter(type,i){
  const color=[0xe8e8e8,0x2a2e34,0x7a1f24,0x2456a8,0x8a8f96,0x3a6a4a,0xf2c618][i%7];
  const v=buildScooter({color,sport:type==='scooter2'});
  // the rider: shirt / helmet colours per scooter (vertex colours tinted in place)
  const g=riderGeometry().clone(), c=g.attributes.color, sl=g.attributes.slot;
  const shirt=new THREE.Color(RIDER_SHIRTS[i%RIDER_SHIRTS.length]), helm=new THREE.Color(HELMETS[(i*3+1)%HELMETS.length]);
  for(let k=0;k<sl.count;k++){ const s=sl.getX(k); if(s===0) c.setXYZ(k,shirt.r,shirt.g,shirt.b); else if(s===3) c.setXYZ(k,helm.r,helm.g,helm.b); }
  const rider=new THREE.Mesh(g,riderMaterial());
  rider.name='rider'; rider.castShadow=true; v.group.add(rider);
  const out={group:v.group,length:1.9,width:0.7,scooter:true,wheels:v.wheels,steering:v.steering,rider};
  mergeVehicleVisual(out);   // ~126 meshes -> ~8 (ambient.js re-merge is then a no-op)
  return out;
}
// Taipei city bus (self-made): white body, coloured band, dark window band,
// amber destination sign, two doors on the right side
const BUS_LIVERY=[[0xf2f2ee,0x2f8a4a],[0xf2f2ee,0x2456a8],[0xf2f2ee,0xd2342a],[0x3f7a55,0xf2f2ee]];
function trafficBus(i){
  const g=new THREE.Group(), L=11.2, W=2.5, H=3.05, [base,band]=BUS_LIVERY[i%BUS_LIVERY.length];
  const lists={base:[],band:[],glass:[],dark:[],sign:[],light:[]};
  const box=(k,w,h,d,x,y,z)=>{ const geo=new THREE.BoxGeometry(w,h,d).toNonIndexed(); geo.translate(x,y,z); lists[k].push(geo); };
  box('base',W,H-0.45,L,0,0.45+(H-0.45)/2,0);              // body
  box('band',W+0.02,0.28,L+0.02,0,1.2,0);                   // stripe, above the wheel arches
  box('band',W+0.02,0.12,L+0.02,0,H-0.2,0);                 // roof line
  box('glass',W+0.04,1.05,L-2.4,0,2.0,-0.55);               // side windows
  box('glass',W-0.2,1.45,0.06,0,1.85,L/2+0.01);             // windscreen
  box('glass',W-0.4,0.8,0.06,0,2.1,-L/2-0.01);              // rear window
  box('sign',W-0.6,0.26,0.07,0,2.78,L/2+0.02);              // destination LED
  // doors on the bus's own right: it faces +z, so right is -x (the kerb
  // side in right-hand traffic; r15 the service bus opens this door)
  box('dark',0.05,2.1,1.1,-W/2-0.01,1.4,L/2-1.6);           // front door
  box('dark',0.05,2.1,1.1,-W/2-0.01,1.4,0.2);               // middle door
  box('dark',W+0.03,0.35,0.2,0,0.42,L/2);                   // bumpers
  box('dark',W+0.03,0.35,0.2,0,0.42,-L/2);
  box('base',W*0.7,0.3,2.2,0,H+0.12,-1.5);                  // roof air conditioner
  box('light',0.35,0.16,0.05,-W/2+0.35,0.75,L/2+0.11); box('light',0.35,0.16,0.05,W/2-0.35,0.75,L/2+0.11);
  // dark wheel arches on the body side, wheels standing a little proud of it
  for(const z of [L/2-2.3,-L/2+2.6]) for(const sx of [-1,1]) box('dark',0.03,1.0,1.3,sx*(W/2+0.01),0.6,z);
  const mats={base:new THREE.MeshStandardMaterial({color:base,roughness:0.45,metalness:0.2}),
    band:new THREE.MeshStandardMaterial({color:band,roughness:0.45,metalness:0.2}),
    glass:new THREE.MeshStandardMaterial({color:0x1d2a33,roughness:0.12,metalness:0.6}),
    dark:new THREE.MeshStandardMaterial({color:0x1b1d20,roughness:0.6}),
    sign:new THREE.MeshStandardMaterial({color:0xffa020,emissive:0xff8a00,emissiveIntensity:0.9}),
    light:new THREE.MeshStandardMaterial({color:0xfff6d8,emissive:0xfff0c0,emissiveIntensity:0.4})};
  for(const [k,l] of Object.entries(lists)){ if(!l.length) continue;
    const m=new THREE.Mesh(l.length>1?mergeGeometries(l,false):l[0],mats[k]); m.castShadow=k==='base'; g.add(m); }
  const wg=[];
  for(const [x,z] of [[-W/2+0.1,L/2-2.3],[W/2-0.1,L/2-2.3],[-W/2+0.1,-L/2+2.6],[W/2-0.1,-L/2+2.6]]){
    const c=new THREE.CylinderGeometry(0.5,0.5,0.32,14).toNonIndexed(); c.applyMatrix4(new THREE.Matrix4().makeRotationZ(Math.PI/2).setPosition(x,0.5,z)); wg.push(c); }
  g.add(new THREE.Mesh(mergeGeometries(wg,false),new THREE.MeshStandardMaterial({color:0x17191c,roughness:0.9})));
  const out={group:g,length:L,width:W,bus:true};
  mergeVehicleVisual(out);   // 7 meshes -> matte / glass / emissive
  return out;
}
export function trafficCar(color,type,i=Math.floor(Math.random()*997)){
  if(isScooter(type)) return trafficScooter(type,i);
  if(type==='bus') return trafficBus(i);
  const k=kenneyCar(type);
  if(k) return k;
  const g=new THREE.Group();
  const L=type==='bus'?10:4.6,W=type==='bus'?2.5:1.85;
  const paintGeos=[],darkGeos=[];
  const box=(list,w,h,d,x,y,z)=>{ const geo=new THREE.BoxGeometry(w,h,d);
    geo.applyMatrix4(new THREE.Matrix4().setPosition(x,y,z)); list.push(geo); };
  box(paintGeos,W,type==='bus'?2.4:0.62,L,0,type==='bus'?1.5:0.62,0);
  if(type!=='bus') box(paintGeos,W*0.92,0.34,0.7,0,0.48,L/2-0.2);
  box(darkGeos,W,0.2,0.16,0,0.36,L/2+0.04);
  box(darkGeos,W,0.2,0.16,0,0.38,-L/2-0.04);
  const paint=new THREE.Mesh(mergeGeometries(paintGeos.map(x=>x.toNonIndexed()),false),
    new THREE.MeshStandardMaterial({color,roughness:0.35,metalness:0.5}));
  paint.castShadow=true; g.add(paint);
  const glass=new THREE.Mesh(new THREE.BoxGeometry(W*0.88,type==='bus'?0.9:0.56,
    type==='bus'?L*0.85:L*0.48),
    new THREE.MeshStandardMaterial({color:0x8fb8cc,roughness:0.1,metalness:0.4,
      transparent:true,opacity:0.6}));
  glass.position.set(0,type==='bus'?1.95:1.17,type==='bus'?0:-0.15); g.add(glass);
  const wheelGeos=[];
  for(const [x,z] of [[-W/2+0.06,L/2-0.85],[W/2-0.06,L/2-0.85],[-W/2+0.06,-L/2+0.85],[W/2-0.06,-L/2+0.85]]){
    const wg=new THREE.CylinderGeometry(0.34,0.34,0.24,12);
    wg.applyMatrix4(new THREE.Matrix4().makeRotationZ(Math.PI/2).setPosition(x,0.34,z));
    wheelGeos.push(wg);
  }
  const wheels=new THREE.Mesh(mergeGeometries(wheelGeos.map(x=>x.toNonIndexed()),false),
    new THREE.MeshStandardMaterial({color:0x17191c,roughness:0.9}));
  g.add(wheels);
  const out={group:g,length:L};
  mergeVehicleVisual(out);
  return out;
}
// ---- road graph ------------------------------------------------------------
// Main ground roads are split into edges at every vertex shared with another
// main road. Edge = {pts, cum, len, a, b (node ids), road, oneway}.
// Deck heights of an elevated road at its OSM vertices, from the drivable
// middle line elevated.js built (net.deckLanes: id -> [[x,z,y,ox,oz]...]).
export function laneHeight(lane,x,z){
  let best=1e18,y=0;
  for(let i=1;i<lane.length;i++){
    const a=lane[i-1],b=lane[i], ex=b[3]-a[3], ez=b[4]-a[4], l2=ex*ex+ez*ez||1e-9;
    const t=Math.max(0,Math.min(1,((x-a[3])*ex+(z-a[4])*ez)/l2));
    const d=(a[3]+ex*t-x)**2+(a[4]+ez*t-z)**2;
    if(d<best){ best=d; y=a[2]+(b[2]-a[2])*t; }
  }
  return Math.max(0,y);
}
const deckHeights=(r,lane)=>r.pts.map(([x,z])=>laneHeight(lane,x,z));
export function buildGraph(net){
  const nodeId=new Map(), nodes=[], edges=[];
  const key=(x,z)=>Math.round(x*10)+','+Math.round(z*10);
  const getNode=(x,z,y)=>{ const k=key(x,z); let id=nodeId.get(k);
    if(id===undefined){ id=nodes.length; nodeId.set(k,id); nodes.push({x,z,y,out:[],deg:0}); } return id; };
  // ground main roads, plus the elevated ones (市民大道高架, 建國高架, 新生高架
  // and their ramps) on their deck heights
  const lanes=net.deckLanes||null;
  const roads=net.roads.filter(r=>r.main&&r.pts.length>=2&&(!r.bridge||(lanes&&lanes.has(r.id))));
  const ys=new Map(roads.map(r=>[r,r.bridge?deckHeights(r,lanes.get(r.id)):null]));
  // vertices used by 2+ main roads are junctions
  const use=new Map();
  for(const r of roads) for(const p of r.pts){ const k=key(p[0],p[1]); use.set(k,(use.get(k)||0)+1); }
  for(const r of roads){
    let start=0;
    for(let i=1;i<r.pts.length;i++){
      const last=i===r.pts.length-1;
      if(!last&&use.get(key(r.pts[i][0],r.pts[i][1]))<2) continue;
      const pts=r.pts.slice(start,i+1), Y=ys.get(r), hs=Y?Y.slice(start,i+1):null;
      const cum=cumLengths(pts), len=cum[cum.length-1];
      if(len>0.5){
        const a=getNode(pts[0][0],pts[0][1],hs?hs[0]:0), b=getNode(pts[pts.length-1][0],pts[pts.length-1][1],hs?hs[hs.length-1]:0);
        const e={id:edges.length,pts,cum,len,a,b,road:r,oneway:r.oneway,ys:hs&&hs.some(h=>h>0.05)?hs:null};
        // the deck's own height line (densified, blended where decks merge)
        if(e.ys) e.lane=lanes.get(r.id);
        edges.push(e);
        nodes[a].out.push({e,dir:1}); nodes[a].deg++;
        if(!r.oneway) nodes[b].out.push({e,dir:-1});
        nodes[b].deg++;
      }
      start=i;
    }
  }
  // signals: junctions with 3+ arms; nodes closer than 30 m form one cluster
  // (dual carriageways), so a car already inside a junction never stops.
  let cl=0;
  // a one-way ramp whose far end leads nowhere (the OSM extract ends there):
  // cars don't turn into it
  for(const e of edges) e.deadRamp=e.oneway&&/_link$/.test(e.road.highway)&&!nodes[e.b].out.some(o=>o.e!==e);
  // no signals up on a deck (ramps merge there)
  for(const n of nodes){ n.signal=n.deg>=3&&!(n.y>0.5); n.cluster=-1; }
  for(const n of nodes){
    if(!n.signal||n.cluster>=0) continue;
    const stack=[n]; n.cluster=cl;
    while(stack.length){ const m=stack.pop();
      for(const o of nodes) if(o.signal&&o.cluster<0&&Math.hypot(o.x-m.x,o.z-m.z)<30){ o.cluster=cl; stack.push(o); } }
    cl++;
  }
  return {nodes,edges};
}
const laneOffset=(road,lane,scooter=false)=>{
  // scooters ride near the kerb (Taipei's 機車優先道 / outer lane)
  if(scooter) return road.oneway?(road.w/2-1.1)*(lane%2?1:-1)*(road.w<6.4?0.3:1):Math.max(1.6,road.w/2-1.1);
  // right-hand traffic: two-way roads use the right half, one-way the whole width
  const w=road.w;
  if(road.oneway) return w<6.4?0:(lane%2?1:-1)*Math.min(1.7,w/2-1.6);
  return Math.max(1.4,Math.min(w/4,w/2-1.6));
};

export class Traffic{
  constructor(scene,count=14,center={x:0,z:0},opts={}){
    this.keepClear=opts.keepClear||null;   // e.g. metro exit kiosks: no signal pole inside
    this.scene=scene; this.wreckTime=opts.wreckTime||30;
    this.cars=[]; this.phase=0; this.phaseT=0;
    const net=getNetwork();
    this.graph=net?buildGraph(net):{nodes:[],edges:[]};
    const {nodes,edges}=this.graph;
    // spawn on edges near the centre, spread out
    const cand=edges.filter(e=>e.len>40).map(e=>{
      const m=pointAt(e.pts,e.cum,e.len/2);
      return {e,d:Math.hypot(m.x-center.x,m.z-center.z)};
    }).sort((p,q)=>p.d-q.d).slice(0,Math.max(count*2,24));
    // a share of the cars start up on the elevated roads
    this.deckEdges=edges.filter(e=>e.ys&&e.len>30&&Math.max(...e.ys)>3);
    const onDeck=this.deckEdges.length?(opts.deckCars??6):0;
    const deckPick=[...this.deckEdges].sort((p,q)=>{ const a=pointAt(p.pts,p.cum,p.len/2), b=pointAt(q.pts,q.cum,q.len/2);
      return Math.hypot(a.x-center.x,a.z-center.z)-Math.hypot(b.x-center.x,b.z-center.z); }).slice(0,onDeck*3);
    for(let i=0;i<count+onDeck&&cand.length;i++){
      const {e}=i<count?cand[Math.floor(i*cand.length/count)]:{e:deckPick[Math.floor((i-count)*deckPick.length/onDeck)]};
      const type=MIX[(i*7)%MIX.length];
      const v=trafficCar(type==='taxi'?0xf2c618:COLORS[i%COLORS.length],type,i);
      scene.add(v.group);
      const dir=e.oneway?1:(i%2?1:-1);
      const car={v,type,edge:e,dir,s:e.len*(0.2+0.6*((i*0.37)%1)),speed:0,cruise:8.5+(i%4)*1.6,
        lane:i,horiz:true,x:0,z:0,hx:1,hz:0,stopUntil:0,hp:100,panic:0,dead:false,gone:false};
      v.group.userData.owner={kind:'traffic',ref:car};
      this.place(car); this.cars.push(car);
    }
    this.lights=scene&&scene.add?this.buildLights(scene):null;
  }
  // phase: 0 EW green, 1 EW yellow, 2 NS green, 3 NS yellow
  lightFor(axis){
    if(axis==='ew') return this.phase===0?'green':this.phase===1?'yellow':'red';
    return this.phase===2?'green':this.phase===3?'yellow':'red';
  }
  // distance along travel to the end of the current edge
  remaining(car){ return car.dir>0?car.edge.len-car.s:car.s; }
  endNode(car){ return this.graph.nodes[car.dir>0?car.edge.b:car.edge.a]; }
  startNode(car){ return this.graph.nodes[car.dir>0?car.edge.a:car.edge.b]; }
  place(car){
    const p=pointAt(car.edge.pts,car.edge.cum,car.s);
    const hx=p.dx*car.dir, hz=p.dz*car.dir;
    // up on a deck everyone keeps to the deck's own lanes
    const off=laneOffset(car.edge.road,car.lane,isScooter(car.type)&&!car.edge.lane);
    // right of heading = (-hz, hx)
    car.x=p.x-hz*off; car.z=p.z+hx*off; car.hx=hx; car.hz=hz;
    car.horiz=Math.abs(hx)>=Math.abs(hz);
    const e=car.edge; let y=0, slope=0;
    if(e.lane){ y=laneHeight(e.lane,p.x,p.z);
      const q=pointAt(e.pts,e.cum,car.s+car.dir*2), s2=Math.abs(car.s+car.dir*2-car.s)||2;
      slope=(laneHeight(e.lane,q.x,q.z)-y)/Math.max(0.5,Math.hypot(q.x-p.x,q.z-p.z)||s2); }
    car.y=y;
    const g=car.v.group; g.rotation.order='YXZ';
    g.position.set(car.x,0.02+y,car.z);
    g.rotation.y=Math.atan2(hx,hz); g.rotation.x=-Math.atan(slope);
  }
  nextEdge(car){
    const node=this.endNode(car);
    let outs=node.out.filter(o=>o.e!==car.edge);
    if(outs.some(o=>!o.e.deadRamp)) outs=outs.filter(o=>!o.e.deadRamp);
    const choice=outs.length?outs[(car.lane*3+node.out.length+Math.floor(car.s))%outs.length]
                            :node.out.find(o=>o.e===car.edge);
    // a one-way end (where the street data stops, often up on a deck):
    // the car is taken off and comes back elsewhere
    if(!choice){ car.lost=true; return; }
    car.edge=choice.e; car.dir=choice.dir; car.s=choice.dir>0?0:choice.e.len;
  }
  // a fresh car on a main road 180-450 m from the player (out of sight)
  respawn(car,playerPos,keepVisual=false){
    const p=playerPos||{x:0,z:0};
    const deck=this.deckEdges&&this.deckEdges.length&&Math.random()<0.3;
    let cand=(deck?this.deckEdges:this.graph.edges).filter(e=>{ if(e.len<(deck?30:40)) return false;
      const m=pointAt(e.pts,e.cum,e.len/2), d=Math.hypot(m.x-p.x,m.z-p.z); return d>180&&d<(deck?900:450); });
    if(!cand.length) cand=this.graph.edges.filter(e=>e.len>40);
    if(!cand.length) return;
    const e=cand[Math.floor(Math.random()*cand.length)];
    if(!keepVisual) this.newVisual(car,randomKind());
    car.edge=e; car.dir=e.oneway?1:(Math.random()<0.5?1:-1); car.s=e.len*0.5; car.speed=0;
    car.hp=100; car.panic=0; car.dead=false; car.gone=false; car.pop=null; car.deadT=0;
    car.v.group.rotation.set(0,0,0);
    this.place(car);
  }
  // the player takes this car: its body becomes the player's car, a new
  // one appears elsewhere. Returns the old visual {group,length}.
  take(car,playerPos){
    const old=car.v;
    if(old.group.parent) old.group.parent.remove(old.group);
    old.group.userData.owner=null;
    car.v=null; this.newVisual(car,randomKind(),false);
    this.respawn(car,playerPos,true);
    return old;
  }
  // the player's car skin for a visual taken from traffic (wheels that turn)
  static skinOf(v,type){
    if(v.model){
      const wheels=WHEELS.map(n=>v.model.getObjectByName(n)), ok=wheels.every(Boolean);
      return {wheels:ok?wheels:[],wheelBaseY:ok?wheels.map(w=>w.position.y):null,type:type||'kenney',
        length:v.length,width:v.width};
    }
    return {wheels:[],length:v.length,width:1.85,type:type||'sedan'};
  }
  // replace a car's visual (old procedural geometry is disposed; Kenney
  // clones share theirs, so it stays)
  newVisual(car,type,dispose=true){
    if(car.v){
      if(car.v.group.parent) car.v.group.parent.remove(car.v.group);
      if(dispose) car.v.group.traverse(o=>{ if(o.isMesh&&!o.userData.isHole&&!o.userData.shared) o.geometry.dispose(); });
    }
    car.type=type;
    car.v=trafficCar(type==='taxi'?0xf2c618:COLORS[Math.floor(Math.random()*COLORS.length)],type);
    car.v.group.userData.owner={kind:'traffic',ref:car};
    this.scene.add(car.v.group);
  }
  // once the models load: every live car gets its Kenney body
  useModels(){
    for(const car of this.cars){
      if(car.dead||car.v.kenney) continue;
      if(isScooter(car.type)||car.type==='bus') continue;
      this.newVisual(car,car.type);
      this.place(car);
    }
  }
  update(dt,playerPos){
    this.phaseT+=dt;
    const durations=[16,3,16,3];
    if(this.phaseT>durations[this.phase]){ this.phaseT=0; this.phase=(this.phase+1)%4; }
    for(const car of this.cars){
      // past the fog a car is invisible but still costs its draw calls
      // (the graph spans the whole Taipei data area). Only undo our own
      // hiding, so main.js's low-quality half-traffic toggle still wins.
      if(playerPos&&car.v){
        const far=Math.hypot(car.x-playerPos.x,car.z-playerPos.z)>850;
        if(far&&car.v.group.visible){ car.v.group.visible=false; car._farHidden=true; }
        else if(!far&&car._farHidden){ car.v.group.visible=true; car._farHidden=false; }
      }
      if(car.dead){
        car.deadT+=dt;
        if(car.pop){ const q=car.pop; q.vy-=9.8*dt; q.y+=q.vy*dt;
          if(q.y<=0){ q.y=0; q.vy=Math.abs(q.vy)>1.5?-q.vy*0.3:0; }
          car.v.group.position.y=0.02+(car.y||0)+q.y; car.v.group.rotation.z=q.rx*Math.min(1,car.deadT*3); }
        if(car.deadT>this.wreckTime) this.respawn(car,playerPos);
        continue;
      }
      if(car.panic>0) car.panic-=dt;
      let target=car.cruise*(car.panic>0?1.9:1);
      const axis=car.horiz?'ew':'ns';
      // stop line before a signalised junction on red/yellow
      const end=this.endNode(car), start=this.startNode(car);
      const ahead=this.remaining(car);
      const inside=start.signal&&start.cluster===end.cluster&&car.edge.len<30;
      if(end.signal&&!inside&&ahead>1&&ahead<34&&!(car.panic>0)){
        const light=this.lightFor(axis);
        if(light==='red'||(light==='yellow'&&ahead>14))
          target=Math.min(target,Math.max(0,(ahead-6)*0.55));
      }
      // car following (same edge + direction, and the car just past the end)
      for(const o of this.cars){
        if(o===car) continue;
        let gap;
        if(o.edge===car.edge&&o.dir===car.dir) gap=(o.s-car.s)*car.dir;
        else { if(Math.abs((o.y||0)-(car.y||0))>3) continue;
          const dx=o.x-car.x, dz=o.z-car.z, f=dx*car.hx+dz*car.hz;
          if(f<=0||f>16||Math.abs(dx*car.hz-dz*car.hx)>1.6||o.hx*car.hx+o.hz*car.hz<0.3) continue; gap=f; }
        gap-=(o.v.length+car.v.length)/2;
        if(gap>-1&&gap<13) target=Math.min(target,Math.max(0,o.speed*(Math.max(0,gap)/13)));
      }
      // yield to a player standing in the lane ahead
      if(playerPos&&Math.abs((playerPos.y??0)-(car.y||0)-1)<4){
        const dx=playerPos.x-car.x, dz=playerPos.z-car.z;
        const f=dx*car.hx+dz*car.hz, side=Math.abs(dx*car.hz-dz*car.hx);
        if(f>3&&f<20&&side<2.2) target=Math.min(target,Math.max(0,(f-6)*0.5));
      }
      const accel=target>car.speed?(car.panic>0?5:2.6):6.5;
      car.speed+=THREE.MathUtils.clamp(target-car.speed,-accel*dt,accel*dt);
      car.s+=car.dir*car.speed*dt;
      if(car.s>car.edge.len||car.s<0){
        const over=car.dir>0?car.s-car.edge.len:-car.s;
        this.nextEdge(car);
        if(car.lost){ car.lost=false; this.respawn(car,playerPos,true); continue; }
        car.s=THREE.MathUtils.clamp(car.s+car.dir*over,0,car.edge.len);
      }
      this.place(car);
    }
  }
  // signal heads at signalised junction clusters: one pole per arm, two
  // instanced sets (arms facing E/W traffic vs N/S traffic) so phases differ
  buildLights(scene){
    const {nodes,edges}=this.graph; const ew=[],ns=[];
    const approach=(e,atEnd)=>{
      const s=atEnd?e.len-Math.min(12,e.len*0.5):Math.min(12,e.len*0.5);
      const p=pointAt(e.pts,e.cum,s);
      const dx=atEnd?p.dx:-p.dx, dz=atEnd?p.dz:-p.dz;   // heading into the node
      const off=e.road.oneway?e.road.w/2+1.2:e.road.w/2+1.2;
      const x=p.x-dz*off, z=p.z+dx*off;
      if(e.road.bridge||deckClearance(x,z,0.5)<6.6) return; // no pole through a deck
      if(this.keepClear&&this.keepClear(x,z,0.3)) return;
      (Math.abs(dx)>=Math.abs(dz)?ew:ns).push([x,0.15,z,Math.atan2(-dx,-dz)]);
    };
    for(const e of edges){
      if(nodes[e.b].signal) approach(e,true);
      if(!e.oneway&&nodes[e.a].signal) approach(e,false);
    }
    if(ew.length+ns.length>600){ ew.length=Math.min(ew.length,300); ns.length=Math.min(ns.length,300); }
    const group=new THREE.Group(); scene.add(group);
    const dummy=new THREE.Object3D();
    const inst=(geo,mat,list)=>{ const im=new THREE.InstancedMesh(geo,mat,Math.max(1,list.length));
      im.count=list.length;
      list.forEach((p,i)=>{ dummy.position.set(p[0],p[1],p[2]); dummy.rotation.set(0,p[3],0);
        dummy.updateMatrix(); im.setMatrixAt(i,dummy.matrix); });
      im.castShadow=true; group.add(im); return im; };
    const pole=new THREE.CylinderGeometry(0.09,0.11,5.6,6); pole.translate(0,2.8,0);
    const box=new THREE.BoxGeometry(0.42,1.15,0.34); box.translate(0,5.5,0);
    const lamp=new THREE.SphereGeometry(0.14,6,5); lamp.translate(0,5.5,0.2);   // ~600 instanced: keep tris down
    const poleMat=new THREE.MeshStandardMaterial({color:0x3f454d,metalness:0.6,roughness:0.5});
    const boxMat=new THREE.MeshStandardMaterial({color:0x22262b,roughness:0.7});
    const lampMat=()=>new THREE.MeshStandardMaterial({color:0x33dd66,emissive:0x18aa44,emissiveIntensity:1.6});
    const ewMat=lampMat(), nsMat=lampMat();
    // One instanced mesh per kind spanning all of Taipei is never
    // frustum-culled (~600 poles drawn every frame); splitting into cells
    // was measured and cost more draw calls (+26) than the triangles it
    // saved, so the segment counts above are the compromise.
    const all=[...ew,...ns];
    inst(pole,poleMat,all);
    inst(box,boxMat,all);
    return {ew:inst(lamp,ewMat,ew),ns:inst(lamp,nsMat,ns),count:all.length};
  }
}
export function applyTrafficLights(lights,traffic){
  if(!lights) return;
  const set=(mesh,state)=>{
    const c=state==='green'?0x33dd66:state==='yellow'?0xffcc33:0xff4444;
    mesh.material.color.set(c); mesh.material.emissive.set(c);
  };
  for(const m of [].concat(lights.ew)) set(m,traffic.lightFor('ew'));
  for(const m of [].concat(lights.ns)) set(m,traffic.lightFor('ns'));
}
