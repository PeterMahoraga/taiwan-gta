import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getNetwork, cumLengths, pointAt } from './streets.js';
import { deckClearance } from './elevated.js';
// Ambient traffic: simplified merged-geometry cars driving the OSM main-road
// graph (network.json), right-hand lanes, signals at junctions where three
// or more main-road arms meet, simple car-following and yielding.
// Each car = 3 meshes (paint merged / glass / wheels) to bound draw calls.
const COLORS=[0xb8bcc0,0x2a2e34,0xe8e8e8,0x7a1f24,0x2456a8,0x3a6a4a,0xf2c618,0x8a8f96];
function trafficCar(color,type){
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
function buildGraph(net){
  const nodeId=new Map(), nodes=[], edges=[];
  const key=(x,z)=>Math.round(x*10)+','+Math.round(z*10);
  const getNode=(x,z)=>{ const k=key(x,z); let id=nodeId.get(k);
    if(id===undefined){ id=nodes.length; nodeId.set(k,id); nodes.push({x,z,out:[],deg:0}); } return id; };
  const roads=net.roads.filter(r=>r.main&&!r.bridge&&r.pts.length>=2);
  // vertices used by 2+ main roads are junctions
  const use=new Map();
  for(const r of roads) for(const p of r.pts){ const k=key(p[0],p[1]); use.set(k,(use.get(k)||0)+1); }
  for(const r of roads){
    let start=0;
    for(let i=1;i<r.pts.length;i++){
      const last=i===r.pts.length-1;
      if(!last&&use.get(key(r.pts[i][0],r.pts[i][1]))<2) continue;
      const pts=r.pts.slice(start,i+1);
      const cum=cumLengths(pts), len=cum[cum.length-1];
      if(len>0.5){
        const a=getNode(pts[0][0],pts[0][1]), b=getNode(pts[pts.length-1][0],pts[pts.length-1][1]);
        const e={id:edges.length,pts,cum,len,a,b,road:r,oneway:r.oneway};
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
  for(const n of nodes){ n.signal=n.deg>=3; n.cluster=-1; }
  for(const n of nodes){
    if(!n.signal||n.cluster>=0) continue;
    const stack=[n]; n.cluster=cl;
    while(stack.length){ const m=stack.pop();
      for(const o of nodes) if(o.signal&&o.cluster<0&&Math.hypot(o.x-m.x,o.z-m.z)<30){ o.cluster=cl; stack.push(o); } }
    cl++;
  }
  return {nodes,edges};
}
const laneOffset=(road,lane)=>{
  // right-hand traffic: two-way roads use the right half, one-way the whole width
  const w=road.w;
  if(road.oneway) return w<6.4?0:(lane%2?1:-1)*Math.min(1.7,w/2-1.6);
  return Math.max(1.4,Math.min(w/4,w/2-1.6));
};

export class Traffic{
  constructor(scene,count=14,center={x:0,z:0},opts={}){
    this.keepClear=opts.keepClear||null;   // e.g. metro exit kiosks: no signal pole inside
    this.cars=[]; this.phase=0; this.phaseT=0;
    const net=getNetwork();
    this.graph=net?buildGraph(net):{nodes:[],edges:[]};
    const {nodes,edges}=this.graph;
    // spawn on edges near the centre, spread out
    const cand=edges.filter(e=>e.len>40).map(e=>{
      const m=pointAt(e.pts,e.cum,e.len/2);
      return {e,d:Math.hypot(m.x-center.x,m.z-center.z)};
    }).sort((p,q)=>p.d-q.d).slice(0,Math.max(count*2,24));
    for(let i=0;i<count&&cand.length;i++){
      const {e}=cand[Math.floor(i*cand.length/count)];
      const type=i===5?'bus':i===9?'taxi':'sedan';
      const v=trafficCar(type==='taxi'?0xf2c618:COLORS[i%COLORS.length],type);
      scene.add(v.group);
      const dir=e.oneway?1:(i%2?1:-1);
      const car={v,edge:e,dir,s:e.len*(0.2+0.6*((i*0.37)%1)),speed:0,cruise:8.5+(i%4)*1.6,
        lane:i,horiz:true,x:0,z:0,hx:1,hz:0,stopUntil:0};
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
    const off=laneOffset(car.edge.road,car.lane);
    // right of heading = (-hz, hx)
    car.x=p.x-hz*off; car.z=p.z+hx*off; car.hx=hx; car.hz=hz;
    car.horiz=Math.abs(hx)>=Math.abs(hz);
    car.v.group.position.set(car.x,0.02,car.z);
    car.v.group.rotation.y=Math.atan2(hx,hz);
  }
  nextEdge(car){
    const node=this.endNode(car);
    const outs=node.out.filter(o=>o.e!==car.edge);
    const choice=outs.length?outs[(car.lane*3+node.out.length+Math.floor(car.s))%outs.length]
                            :node.out.find(o=>o.e===car.edge);
    if(!choice){ car.dir=-car.dir; return; } // one-way dead end: turn around
    car.edge=choice.e; car.dir=choice.dir; car.s=choice.dir>0?0:choice.e.len;
  }
  update(dt,playerPos){
    this.phaseT+=dt;
    const durations=[16,3,16,3];
    if(this.phaseT>durations[this.phase]){ this.phaseT=0; this.phase=(this.phase+1)%4; }
    for(const car of this.cars){
      let target=car.cruise;
      const axis=car.horiz?'ew':'ns';
      // stop line before a signalised junction on red/yellow
      const end=this.endNode(car), start=this.startNode(car);
      const ahead=this.remaining(car);
      const inside=start.signal&&start.cluster===end.cluster&&car.edge.len<30;
      if(end.signal&&!inside&&ahead>1&&ahead<34){
        const light=this.lightFor(axis);
        if(light==='red'||(light==='yellow'&&ahead>14))
          target=Math.min(target,Math.max(0,(ahead-6)*0.55));
      }
      // car following (same edge + direction, and the car just past the end)
      for(const o of this.cars){
        if(o===car) continue;
        let gap;
        if(o.edge===car.edge&&o.dir===car.dir) gap=(o.s-car.s)*car.dir;
        else { const dx=o.x-car.x, dz=o.z-car.z, f=dx*car.hx+dz*car.hz;
          if(f<=0||f>16||Math.abs(dx*car.hz-dz*car.hx)>1.6||o.hx*car.hx+o.hz*car.hz<0.3) continue; gap=f; }
        gap-=(o.v.length+car.v.length)/2;
        if(gap>-1&&gap<13) target=Math.min(target,Math.max(0,o.speed*(Math.max(0,gap)/13)));
      }
      // yield to a player standing in the lane ahead
      if(playerPos){
        const dx=playerPos.x-car.x, dz=playerPos.z-car.z;
        const f=dx*car.hx+dz*car.hz, side=Math.abs(dx*car.hz-dz*car.hx);
        if(f>3&&f<20&&side<2.2) target=Math.min(target,Math.max(0,(f-6)*0.5));
      }
      const accel=target>car.speed?2.6:6.5;
      car.speed+=THREE.MathUtils.clamp(target-car.speed,-accel*dt,accel*dt);
      car.s+=car.dir*car.speed*dt;
      if(car.s>car.edge.len||car.s<0){
        const over=car.dir>0?car.s-car.edge.len:-car.s;
        this.nextEdge(car);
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
