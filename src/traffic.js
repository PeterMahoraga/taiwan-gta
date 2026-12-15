import * as THREE from 'three';
import { edgeHeight } from './islandTraffic.js';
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
  return {group:g,length:m.length,width:m.width,model,kenney:type};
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
function trafficScooter(type,i){
  const color=[0xe8e8e8,0x2a2e34,0x7a1f24,0x2456a8,0x8a8f96,0x3a6a4a,0xf2c618][i%7];
  const v=buildScooter({color,sport:type==='scooter2'});
  // the rider: shirt / helmet colours per scooter (vertex colours tinted in place)
  const g=riderGeometry().clone(), c=g.attributes.color, sl=g.attributes.slot;
  const shirt=new THREE.Color(RIDER_SHIRTS[i%RIDER_SHIRTS.length]), helm=new THREE.Color(HELMETS[(i*3+1)%HELMETS.length]);
  for(let k=0;k<sl.count;k++){ const s=sl.getX(k); if(s===0) c.setXYZ(k,shirt.r,shirt.g,shirt.b); else if(s===3) c.setXYZ(k,helm.r,helm.g,helm.b); }
  const rider=new THREE.Mesh(g,new THREE.MeshStandardMaterial({vertexColors:true,roughness:0.8}));
  rider.name='rider'; rider.castShadow=true; v.group.add(rider);
  return {group:v.group,length:1.9,width:0.7,scooter:true,wheels:v.wheels,steering:v.steering,rider};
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
  box('dark',0.05,2.1,1.1,W/2+0.01,1.4,L/2-1.6);            // front door (right side)
  box('dark',0.05,2.1,1.1,W/2+0.01,1.4,0.2);                // middle door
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
  return {group:g,length:L,width:W,bus:true};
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
  // headlight glow sprites toggled at night
  return {group:g,length:L};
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

// a road picked in proportion to its length and class: main roads carry
// most of the cars, lanes and alleys a few
const busy=list=>{
  let sum=0; const w=list.map(e=>{ const r=e.road.rank||(e.road.main?3:1), v=Math.min(e.len,200)*(1+r*r*0.6); sum+=v; return v; });
  let x=Math.random()*sum; for(let i=0;i<list.length;i++){ x-=w[i]; if(x<=0) return list[i]; }
  return list[list.length-1];
};
export class Traffic{
  constructor(scene,count=14,center={x:0,z:0},opts={}){
    this.keepClear=opts.keepClear||null;
    this.farAway=opts.farAway||560; this.island=null; this.view=null;   // e.g. metro exit kiosks: no signal pole inside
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
  endNode(car){ return (car.edge.g||this.graph).nodes[car.dir>0?car.edge.b:car.edge.a]; }
  startNode(car){ return (car.edge.g||this.graph).nodes[car.dir>0?car.edge.a:car.edge.b]; }
  // the island roads around the player (src/islandTraffic.js), where cars
  // come back when they are far away or the city roads are out of reach
  setIsland(graph){ this.island=graph; }
  place(car){
    const p=pointAt(car.edge.pts,car.edge.cum,car.s);
    const hx=p.dx*car.dir, hz=p.dz*car.dir;
    // up on a deck everyone keeps to the deck's own lanes
    const off=laneOffset(car.edge.road,car.lane,isScooter(car.type)&&!car.edge.lane);
    // right of heading = (-hz, hx)
    car.x=p.x-hz*off; car.z=p.z+hx*off; car.hx=hx; car.hz=hz;
    car.horiz=Math.abs(hx)>=Math.abs(hz);
    const e=car.edge; let y=0, slope=0;
    if(e.terrain){ y=edgeHeight(e,car.s); slope=(edgeHeight(e,car.s+car.dir*2)-y)/2; }
    else if(e.lane){ y=laneHeight(e.lane,p.x,p.z);
      const q=pointAt(e.pts,e.cum,car.s+car.dir*2), s2=Math.abs(car.s+car.dir*2-car.s)||2;
      slope=(laneHeight(e.lane,q.x,q.z)-y)/Math.max(0.5,Math.hypot(q.x-p.x,q.z-p.z)||s2); }
    car.y=y;
    const g=car.v.group; g.rotation.order='YXZ';
    g.position.set(car.x,(e.terrain?0:0.02)+y,car.z);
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
  // a fresh car on a road 150-420 m from the player, out of view where it can
  // be: city main roads (a share up on the elevated roads) or island roads.
  // With no road in reach the car waits hidden and tries again.
  spawnEdge(p,fill=false){
    const near=(list,min,max,minLen)=>list.filter(e=>{ if(e.len<minLen||e.deadRamp) return false;
      const m=e.mid||(e.mid=pointAt(e.pts,e.cum,e.len/2)), d=Math.hypot(m.x-p.x,m.z-p.z); return d>min&&d<max; });
    const isl=this.island?this.island.edges:[];
    // arriving somewhere new (a fast move, or the roads there just loaded):
    // the streets around the player fill up at once, in view too
    if(fill){ const c=near(this.graph.edges,35,330,25).concat(near(isl,35,330,15)); return c.length?busy(c):null; }
    let cand=this.deckEdges&&this.deckEdges.length&&Math.random()<0.3?near(this.deckEdges,180,900,30):[];
    if(!cand.length) cand=near(this.graph.edges,150,420,40).concat(near(isl,150,420,25));
    if(!cand.length) cand=near(this.graph.edges,60,600,30).concat(near(isl,60,600,15));
    if(!cand.length) return null;
    const v=this.view;
    if(v){ const back=cand.filter(e=>{ const m=e.mid, dx=m.x-p.x, dz=m.z-p.z; return (dx*v.x+dz*v.z)/(Math.hypot(dx,dz)||1)<0.25; });
      if(back.length) cand=back; }
    return busy(cand);
  }
  respawn(car,playerPos,keepVisual=false,fill=false){
    const p=playerPos||{x:0,z:0};
    const e=this.spawnEdge(p,fill);
    if(!keepVisual) this.newVisual(car,randomKind());
    if(!e){ car.idle=true; car.idleT=0; car.dead=false; car.gone=false; car.v.group.visible=false; car.v.group.position.set(0,-1000,0); return; }
    car.idle=false; car.v.group.visible=!this.lowHidden||!this.lowHidden(car);
    car.edge=e; car.dir=e.oneway?1:(Math.random()<0.5?1:-1); car.s=e.len*(fill?0.15+0.7*Math.random():0.5); car.speed=fill?car.cruise*0.6:0;
    car.hp=100; car.panic=0; car.dead=false; car.gone=false; car.pop=null; car.deadT=0;
    car.v.group.rotation.set(0,0,0);
    this.place(car);
  }
  // the player arrived where most cars are far away: bring those onto the
  // roads around the player at once (returns how many moved)
  populate(p){
    const far=this.cars.filter(c=>!c.dead&&(c.idle||Math.hypot(c.x-p.x,c.z-p.z)>380));
    if(far.length<this.cars.length*0.6) return 0;
    let k=0; for(const c of far){ this.respawn(c,p,true,true); if(!c.idle) k++; }
    return k;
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
      return {wheels:ok?wheels:[],wheelBaseY:ok?wheels.map(w=>w.position.y):null,type:type==='taxi'?'taxi':'kenney',
        length:v.length,width:v.width};
    }
    if(v.bus) return {wheels:[],length:v.length,width:v.width,type:'bus'};
    return {wheels:[],length:v.length,width:1.85,type:type==='taxi'?'taxi':'sedan'};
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
    this.clock=(this.clock||0)+dt;
    const now=this.clock;
    for(const car of this.cars){
      if(car.idle){ car.idleT+=dt; if(car.idleT>1) this.respawn(car,playerPos,true); continue; }
      // far behind the player: comes back on a road near the player
      if(playerPos&&!car.dead&&Math.hypot(car.x-playerPos.x,car.z-playerPos.z)>this.farAway){ this.respawn(car,playerPos,true); continue; }
      if(car.dead){
        car.deadT+=dt;
        if(car.pop){ const q=car.pop; q.vy-=9.8*dt; q.y+=q.vy*dt;
          if(q.y<=0){ q.y=0; q.vy=Math.abs(q.vy)>1.5?-q.vy*0.3:0; }
          car.v.group.position.y=0.02+(car.y||0)+q.y; car.v.group.rotation.z=q.rx*Math.min(1,car.deadT*3); }
        if(car.deadT>this.wreckTime) this.respawn(car,playerPos);
        continue;
      }
      if(car.panic>0) car.panic-=dt;
      let target=car.cruise*(car.panic>0?1.9:1)*(car.edge.speed||1)*(isScooter(car.type)&&car.edge.speed>1.5?0.7:1);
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
      // island junctions have no signals: one car at a time crosses (the
      // first to come within 10 m takes the junction for a few seconds)
      if(car.edge.terrain&&end.deg>=3&&ahead<16&&!(car.panic>0)){
        if(end.res&&end.res!==car&&end.resT>now&&!end.res.dead) target=Math.min(target,Math.max(0,(ahead-7)*0.6));
        else if(ahead<10){ end.res=car; end.resT=now+3.5; }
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
    const pole=new THREE.CylinderGeometry(0.09,0.11,5.6,7); pole.translate(0,2.8,0);
    const box=new THREE.BoxGeometry(0.42,1.15,0.34); box.translate(0,5.5,0);
    const all=[...ew,...ns];
    inst(pole,new THREE.MeshStandardMaterial({color:0x3f454d,metalness:0.6,roughness:0.5}),all);
    inst(box,new THREE.MeshStandardMaterial({color:0x22262b,roughness:0.7}),all);
    const lamp=()=>{ const g=new THREE.SphereGeometry(0.14,8,8); g.translate(0,5.5,0.2); return g; };
    const mk=list=>inst(lamp(),new THREE.MeshStandardMaterial({color:0x33dd66,emissive:0x18aa44,emissiveIntensity:1.6}),list);
    return {ew:mk(ew),ns:mk(ns),count:all.length};
  }
}
export function applyTrafficLights(lights,traffic){
  if(!lights) return;
  const set=(mesh,state)=>{
    const c=state==='green'?0x33dd66:state==='yellow'?0xffcc33:0xff4444;
    mesh.material.color.set(c); mesh.material.emissive.set(c);
  };
  set(lights.ew,traffic.lightFor('ew'));
  set(lights.ns,traffic.lightFor('ns'));
}
