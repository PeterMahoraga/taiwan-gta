import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MAIN_ROADS } from './city.js';
// Ambient traffic (M3): simplified merged-geometry cars driving the main
// road grid, obeying the shared traffic-light phase, simple car-following.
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
export class Traffic{
  constructor(scene,count=14){
    this.cars=[]; this.phase=0; this.phaseT=0;
    const ew=MAIN_ROADS.filter(r=>r.axis==='ew'&&r.w>=26);
    const ns=MAIN_ROADS.filter(r=>r.axis==='ns'&&r.w>=28);
    for(let i=0;i<count;i++){
      const horiz=i%2===0;
      const road=horiz?ew[i%ew.length]:ns[i%ns.length];
      const dir=i%4<2?1:-1;
      const type=i===5?'bus':i===9?'taxi':'sedan';
      const v=trafficCar(type==='taxi'?0xf2c618:COLORS[i%COLORS.length],type);
      scene.add(v.group);
      this.cars.push({v,road,horiz,dir,
        s:-460+((i*173)%920), speed:0, cruise:8.5+(i%4)*1.6,
        lane:(road.w/2-4.6)*dir});
    }
    this.intersections=[];
    for(const r of ew) for(const c of ns)
      this.intersections.push({x:c.x1,z:r.z1,ewRoad:r,nsRoad:c});
  }
  // phase: 0 EW green, 1 EW yellow, 2 NS green, 3 NS yellow
  lightFor(axis){
    if(axis==='ew') return this.phase===0?'green':this.phase===1?'yellow':'red';
    return this.phase===2?'green':this.phase===3?'yellow':'red';
  }
  update(dt,playerPos){
    this.phaseT+=dt;
    const durations=[16,3,16,3];
    if(this.phaseT>durations[this.phase]){ this.phaseT=0; this.phase=(this.phase+1)%4; }
    for(const car of this.cars){
      let target=car.cruise;
      const axis=car.horiz?'ew':'ns';
      // stop line before next intersection on red/yellow
      for(const ix of this.intersections){
        if(car.horiz&&ix.ewRoad!==car.road) continue;
        if(!car.horiz&&ix.nsRoad!==car.road) continue;
        const cross=car.horiz?ix.x:ix.z;
        const ahead=(cross-car.s)*car.dir;
        if(ahead>4&&ahead<34){
          const light=this.lightFor(axis);
          if(light==='red'||(light==='yellow'&&ahead>14))
            target=Math.min(target,Math.max(0,(ahead-9)*0.55));
        }
      }
      // car following (same road+lane)
      for(const o of this.cars){
        if(o===car||o.road!==car.road||o.dir!==car.dir) continue;
        const gap=(o.s-car.s)*car.dir-(o.v.length+car.v.length)/2;
        if(gap>0&&gap<13) target=Math.min(target,Math.max(0,o.speed*(gap/13)));
      }
      // yield to player standing in the road
      if(playerPos){
        const px=car.horiz?playerPos.x:playerPos.z;
        const pz=car.horiz?playerPos.z:playerPos.x;
        const roadC=car.horiz?car.road.z1:car.road.x1;
        if(Math.abs(pz-roadC)<car.road.w/2){
          const ahead=(px-car.s)*car.dir;
          if(ahead>3&&ahead<20) target=Math.min(target,Math.max(0,(ahead-6)*0.5));
        }
      }
      const accel=target>car.speed?2.6:6.5;
      car.speed+=THREE.MathUtils.clamp(target-car.speed,-accel*dt,accel*dt);
      car.s+=car.dir*car.speed*dt;
      if(car.s>540) car.s=-540; if(car.s<-540) car.s=540;
      const laneOff=car.horiz?-car.lane:car.lane; // right-hand traffic
      if(car.horiz){
        car.v.group.position.set(car.s,0.02,car.road.z1+laneOff);
        car.v.group.rotation.y=car.dir>0?Math.PI/2:-Math.PI/2;
      }else{
        car.v.group.position.set(car.road.x1+laneOff,0.02,car.s);
        car.v.group.rotation.y=car.dir>0?Math.PI:0;
      }
    }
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
