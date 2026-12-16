import * as THREE from 'three';
// Self-made procedural low-poly vehicles (no GTA assets).
const paint=c=>new THREE.MeshStandardMaterial({color:c,roughness:0.32,metalness:0.55,envMapIntensity:0.9});
const glass=new THREE.MeshStandardMaterial({color:0x9fc8dd,roughness:0.08,metalness:0.4,transparent:true,opacity:0.55});
const dark=new THREE.MeshStandardMaterial({color:0x17191c,roughness:0.9});
const chrome=new THREE.MeshStandardMaterial({color:0xd8dde2,roughness:0.15,metalness:0.95});
function box(w,h,d,m,x=0,y=0,z=0){ const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);
  o.position.set(x,y,z); o.castShadow=true; o.receiveShadow=true; return o; }
function wheel(r=0.34,w=0.24){
  const g=new THREE.Group();
  const tire=new THREE.Mesh(new THREE.CylinderGeometry(r,r,w,20),dark);
  tire.rotation.z=Math.PI/2; tire.castShadow=true; g.add(tire);
  const hub=new THREE.Mesh(new THREE.CylinderGeometry(r*0.55,r*0.55,w+0.02,12),chrome);
  hub.rotation.z=Math.PI/2; g.add(hub);
  for(let i=0;i<5;i++){ const sp=box(w+0.03,r*0.16,r*0.8,chrome);
    sp.rotation.x=i*Math.PI/5; g.add(sp); }
  // tyre tread blocks (visible detail, raises tri count into SA range)
  for(let i=0;i<22;i++){ const a=i/22*Math.PI*2;
    const tb=box(w*0.92,r*0.09,r*0.22,dark,0,Math.sin(a)*r*0.99,Math.cos(a)*r*0.99);
    tb.rotation.x=-a; g.add(tb); }
  // brake disc + caliper
  const disc=new THREE.Mesh(new THREE.CylinderGeometry(r*0.42,r*0.42,0.03,18),chrome);
  disc.rotation.z=Math.PI/2; g.add(disc);
  return g;
}
const wr0=t=>t==='bus'?0.48:0.34;
export function buildCar({type='sedan',color=0x8a1f2d}={}){
  const root=new THREE.Group(); root.name='vehicle-'+type;
  const L=type==='bus'?10.5:type==='van'?5.2:type==='sports'?4.5:4.7;
  const W=type==='bus'?2.5:1.86, bodyY=type==='bus'?1.45:0.62;
  const body=box(W,type==='bus'?2.3:0.62,L,paint(color),0,bodyY,0); body.name='body'; root.add(body);
  const nose=box(W*0.96,0.34,0.7,paint(color),0,0.48,L/2-0.2); nose.rotation.x=0.1; root.add(nose);
  const cabinH=type==='bus'?0.9:type==='sports'?0.42:0.58;
  const cabin=box(W*0.88,cabinH,type==='bus'?L*0.86:L*0.48,glass,0,bodyY+(type==='bus'?0.55:0.55),type==='bus'?0:-0.15);
  root.add(cabin);
  const roof=box(W*0.9,0.07,type==='bus'?L*0.88:L*0.5,paint(color),0,cabin.position.y+cabinH/2+0.03,cabin.position.z);
  root.add(roof);
  // interior: seats, dashboard, steering wheel (independent node)
  const dash=box(W*0.8,0.18,0.4,dark,0,0.98,L*0.2); root.add(dash);
  const steering=new THREE.Group(); steering.position.set(-0.42,1.02,L*0.14); steering.rotation.x=-0.5;
  const rim=new THREE.Mesh(new THREE.TorusGeometry(0.19,0.025,8,20),dark); steering.add(rim); root.add(steering);
  for(const sx of [-0.42,0.42]){ root.add(box(0.55,0.55,0.16,new THREE.MeshStandardMaterial({color:0x3a3f46,roughness:0.95}),sx,0.85,-0.55)); }
  // bumpers, lights, grille, mirrors, plate
  const bumperF=box(W,0.22,0.18,dark,0,0.36,L/2+0.05); bumperF.name='bumperF'; root.add(bumperF);
  const bumperR=box(W,0.22,0.18,dark,0,0.38,-L/2-0.05); bumperR.name='bumperR'; root.add(bumperR);
  for(const sx of [-1,1]){
    const hl=box(0.42,0.16,0.06,new THREE.MeshStandardMaterial({color:0xfff2c0,emissive:0xffdf8a,emissiveIntensity:0.35}),sx*W*0.32,0.66,L/2+0.02);
    root.add(hl);
    root.add(box(0.42,0.14,0.06,new THREE.MeshStandardMaterial({color:0xa01616,emissive:0x660000,emissiveIntensity:0.5}),sx*W*0.32,0.7,-L/2-0.02));
    root.add(box(0.08,0.16,0.24,paint(color),sx*(W/2+0.09),1.12,L*0.18));
    root.add(box(0.03,0.03,L*0.55,chrome,sx*(W/2+0.012),0.52,0));
  }
  root.add(box(0.9,0.2,0.04,dark,0,0.55,L/2+0.03));
  root.add(box(0.44,0.22,0.02,new THREE.MeshStandardMaterial({color:0xf2f2f2}),0,0.42,-L/2-0.15));
  // wheel-arch trim, side skirts, handles, wipers, exhaust, antenna
  for(const sx of [-1,1]) for(const zz of [L/2-0.85,-L/2+0.85]){
    const arch=new THREE.Mesh(new THREE.TorusGeometry(wr0(type)+0.07,0.045,6,14,Math.PI),dark);
    arch.position.set(sx*(W/2+0.01),wr0(type),zz); arch.rotation.y=Math.PI/2;
    root.add(arch);
  }
  for(const sx of [-1,1]){
    root.add(box(0.06,0.16,L*0.52,dark,sx*(W/2+0.01),0.3,0));       // side skirt
    root.add(box(0.04,0.05,0.34,chrome,sx*(W/2+0.03),0.88,0.28));   // door handle
    root.add(box(0.04,0.05,0.34,chrome,sx*(W/2+0.03),0.88,-0.78));  // rear handle
    const wiper=box(0.03,0.02,0.55,dark,sx*0.4,1.16,L*0.235);
    wiper.rotation.y=sx*0.5; root.add(wiper);
  }
  for(let i=0;i<5;i++) root.add(box(0.8,0.03,0.03,chrome,0,0.47+i*0.045,L/2+0.055)); // grille slats
  const exhaust=new THREE.Mesh(new THREE.CylinderGeometry(0.055,0.055,0.3,10),chrome);
  exhaust.rotation.x=Math.PI/2; exhaust.position.set(0.62,0.3,-L/2-0.12); root.add(exhaust);
  const antenna=new THREE.Mesh(new THREE.CylinderGeometry(0.012,0.02,0.55,6),dark);
  antenna.position.set(-W/2+0.15,1.75,-L/2+0.5); antenna.rotation.z=0.18; root.add(antenna);
  for(const sx of [-0.42,0.42]) root.add(box(0.34,0.22,0.1,dark,sx,1.22,-0.62)); // headrests
  // doors (independent pivots, can open / detach)
  const doors=[];
  for(const sx of [-1,1]){
    const pivot=new THREE.Group(); pivot.position.set(sx*W/2,0.72,L*0.16);
    const door=box(0.05,0.72,1.05,paint(color),0,0,-0.52); pivot.add(door);
    const win=box(0.04,0.42,0.95,glass,0,0.55,-0.52); pivot.add(win);
    root.add(pivot); doors.push(pivot);
  }
  if(type==='taxi'){ const s=box(0.72,0.2,0.3,new THREE.MeshStandardMaterial({color:0xfff6cc,emissive:0xaa8833,emissiveIntensity:0.4}),0,1.78,-0.15); root.add(s); }
  if(type==='police'){
    root.add(box(W+0.02,0.3,L*0.7,new THREE.MeshStandardMaterial({color:0xf0f0f0,roughness:0.4}),0,0.72,0));
    const bar=box(1.2,0.14,0.3,dark,0,1.78,-0.15); root.add(bar);
    root.add(box(0.55,0.13,0.28,new THREE.MeshStandardMaterial({color:0x2244ff,emissive:0x1122aa,emissiveIntensity:1}),-0.3,1.8,-0.15));
    root.add(box(0.55,0.13,0.28,new THREE.MeshStandardMaterial({color:0xff2222,emissive:0xaa1111,emissiveIntensity:1}),0.3,1.8,-0.15));
  }
  if(type==='sports'){ root.add(box(W*0.94,0.06,0.4,dark,0,1.02,-L/2+0.15));
    for(const sx of [-0.7,0.7]) root.add(box(0.07,0.28,0.3,dark,sx,0.86,-L/2+0.15)); }
  const wr=type==='bus'?0.48:0.34;
  const wheels=[];
  const wpos=[[-W/2+0.05,wr,L/2-0.85],[W/2-0.05,wr,L/2-0.85],[-W/2+0.05,wr,-L/2+0.85],[W/2-0.05,wr,-L/2+0.85]];
  for(const p of wpos){ const w=wheel(wr,type==='bus'?0.34:0.25); w.position.set(...p); root.add(w); wheels.push(w); }
  let tris=0; root.traverse(o=>{ if(o.geometry){ const g=o.geometry;
    tris+=(g.index?g.index.count:g.attributes.position.count)/3; }});
  return {group:root,wheels,doors,steering,triangles:Math.round(tris),length:L,width:W,wheelRadius:wr,body,bumpers:[bumperF,bumperR]};
}
export function buildScooter({color=0x2a6ab8,sport=false}={}){
  const root=new THREE.Group(); root.name='vehicle-scooter';
  const body=box(0.42,0.5,1.55,paint(color),0,0.62,-0.1); body.rotation.x=0.06; root.add(body);
  root.add(box(0.5,0.14,0.85,dark,0,0.94,-0.42));           // seat
  const shield=box(0.46,0.78,0.1,paint(color),0,0.82,0.62); shield.rotation.x=-0.28; root.add(shield);
  root.add(box(0.34,0.12,0.5,dark,0,0.34,0.28));           // floorboard
  const bar=new THREE.Group(); bar.position.set(0,1.24,0.5);
  const tube=new THREE.Mesh(new THREE.CylinderGeometry(0.028,0.028,0.62,8),chrome);
  tube.rotation.z=Math.PI/2; bar.add(tube);
  for(const sx of [-0.34,0.34]) bar.add(box(0.16,0.1,0.03,dark,sx,0.14,0));
  root.add(bar);
  root.add(box(0.2,0.14,0.05,new THREE.MeshStandardMaterial({color:0xfff2c0,emissive:0xffdf8a,emissiveIntensity:0.4}),0,1.02,0.74));
  root.add(box(0.42,0.34,0.42,dark,0,1.12,-0.92));         // delivery box
  // engine block, exhaust pipe, front fork, swingarm, indicators, chain cover
  root.add(box(0.34,0.34,0.55,chrome,0,0.42,-0.35));
  const pipe=new THREE.Mesh(new THREE.CylinderGeometry(0.05,0.065,0.85,10),chrome);
  pipe.rotation.x=Math.PI/2-0.12; pipe.position.set(0.2,0.34,-0.55); root.add(pipe);
  const muffler=new THREE.Mesh(new THREE.CylinderGeometry(0.085,0.1,0.5,12),chrome);
  muffler.rotation.x=Math.PI/2; muffler.position.set(0.22,0.42,-0.95); root.add(muffler);
  for(const sx of [-0.09,0.09]){
    const fork=new THREE.Mesh(new THREE.CylinderGeometry(0.03,0.03,0.95,8),chrome);
    fork.position.set(sx,0.72,0.66); fork.rotation.x=0.32; root.add(fork);
    const arm=box(0.05,0.09,0.75,dark,sx*1.6,0.34,-0.42); root.add(arm);
    root.add(box(0.1,0.07,0.05,new THREE.MeshStandardMaterial({color:0xff9a26,emissive:0x7a4400,emissiveIntensity:0.5}),sx*2.6,0.98,0.7));
    root.add(box(0.1,0.07,0.05,new THREE.MeshStandardMaterial({color:0xff9a26,emissive:0x7a4400,emissiveIntensity:0.5}),sx*2.2,0.78,-0.98));
  }
  root.add(box(0.3,0.16,0.06,new THREE.MeshStandardMaterial({color:0xa01616,emissive:0x660000,emissiveIntensity:0.6}),0,0.82,-1.02));
  // cooling fins, frame tubes, drive chain links, mirror stalks, foot pegs
  for(let i=0;i<9;i++) root.add(box(0.4,0.02,0.5,dark,0,0.3+i*0.045,-0.35));
  for(const sx of [-0.14,0.14]){
    const tube=new THREE.Mesh(new THREE.CylinderGeometry(0.028,0.028,1.15,8),paint(color));
    tube.position.set(sx,0.78,-0.05); tube.rotation.x=Math.PI/2-0.18; root.add(tube);
    const stalk=new THREE.Mesh(new THREE.CylinderGeometry(0.015,0.015,0.3,6),dark);
    stalk.position.set(sx*2.2,1.32,0.5); stalk.rotation.z=sx*1.4; root.add(stalk);
    root.add(box(0.22,0.05,0.12,dark,sx*1.9,0.3,0.05)); // foot peg
  }
  for(let i=0;i<22;i++) root.add(box(0.03,0.035,0.07,chrome,-0.13,0.3,-0.68+i*0.045));
  root.add(box(0.36,0.3,0.06,dark,0,0.62,0.52)); // radiator
  for(let i=0;i<6;i++) root.add(box(0.34,0.02,0.02,chrome,0,0.5+i*0.05,0.56));
  if(sport){ // sport motorcycle: fairing, windscreen, solo tail, no delivery box
    const fair=box(0.44,0.55,0.9,paint(color),0,0.78,0.42); fair.rotation.x=-0.35; root.add(fair);
    const screen=box(0.36,0.42,0.03,glass,0,1.18,0.62); screen.rotation.x=-0.5; root.add(screen);
    const tail=box(0.34,0.2,0.7,paint(color),0,1.02,-0.72); tail.rotation.x=0.18; root.add(tail);
    root.add(box(0.4,0.1,0.55,dark,0,1.0,-0.35));
  }
  const wheels=[];
  for(const z of [0.72,-0.72]){ const w=wheel(sport?0.32:0.27,0.11); w.position.set(0,sport?0.32:0.27,z); root.add(w); wheels.push(w); }
  let tris=0; root.traverse(o=>{ if(o.geometry){ const g=o.geometry;
    tris+=(g.index?g.index.count:g.attributes.position.count)/3; }});
  return {group:root,wheels,doors:[],steering:bar,triangles:Math.round(tris),length:1.9,width:0.65,wheelRadius:sport?0.32:0.27,sport};
}
export const VEHICLE_TYPES=['scooter','scooter2','sedan','taxi','bus','van','sports','police'];
export function buildVehicleByType(type,color){
  if(type==='scooter') return buildScooter({color});
  if(type==='scooter2') return buildScooter({color,sport:true});
  return buildCar({type,color});
}
// Inventory for docs/acceptance: measured at runtime, not hand-written.
export function vehicleInventory(){
  return VEHICLE_TYPES.map(type=>{
    const v=buildVehicleByType(type,0x8a1f2d);
    let glassTris=0,paintTris=0;
    v.group.traverse(o=>{ if(!o.geometry) return;
      const t=(o.geometry.index?o.geometry.index.count:o.geometry.attributes.position.count)/3;
      if(o.material&&o.material.transparent) glassTris+=t;
      if(o.material&&o.material.metalness>=0.5&&o.material.roughness<=0.4) paintTris+=t;
    });
    return {type,triangles:v.triangles,wheels:v.wheels.length,
      doors:v.doors?v.doors.length:0,hasSteering:!!v.steering,
      glassTriangles:Math.round(glassTris),reflectivePaintTriangles:Math.round(paintTris),
      length:v.length,width:v.width};
  });
}
// Merged-geometry parked car (4 meshes) to bound draw calls.
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
export function buildParkedCar({type='sedan',color=0x8a1f2d}={}){
  const root=new THREE.Group(); root.name='parked-'+type;
  if(type==='tank'){ // r16 cheat tank: hull, tracks, turret, barrel (procedural)
    const olive=paint(0x4a5638);
    const bx=(w,h,d,mat,x,y,z,rx=0)=>{ const m=box(w,h,d,mat,x,y,z); m.rotation.x=rx; root.add(m); return m; };
    bx(0.7,0.85,7.0,dark,-1.25,0.45,0); bx(0.7,0.85,7.0,dark,1.25,0.45,0);   // tracks
    bx(2.5,0.75,6.6,olive,0,1.05,0);                                        // hull
    bx(2.3,0.4,1.4,olive,0,0.85,3.5,-0.5);                                  // glacis
    bx(1.9,0.65,2.6,olive,0,1.75,-0.4);                                     // turret
    const barrel=new THREE.Mesh(new THREE.CylinderGeometry(0.09,0.11,4.6,10),dark);
    barrel.rotation.x=Math.PI/2-0.04; barrel.position.set(0,1.85,2.9);
    barrel.castShadow=true; root.add(barrel);
    bx(0.5,0.3,0.8,dark,0,2.2,-0.9);                                        // hatch/cupola
    return {group:root,length:7.2,width:3.1,wheelRadius:0.45,wheels:[]};
  }
  const L=type==='bus'?10.5:type==='van'?5.2:type==='sports'?4.5:4.7;
  const W=type==='bus'?2.5:1.86;
  const paintGeos=[],darkGeos=[];
  const bx=(list,w,h,d,x,y,z)=>{ const g=new THREE.BoxGeometry(w,h,d);
    g.applyMatrix4(new THREE.Matrix4().setPosition(x,y,z)); list.push(g); };
  bx(paintGeos,W,type==='bus'?2.3:0.62,L,0,type==='bus'?1.45:0.62,0);
  bx(paintGeos,W*0.96,0.34,0.7,0,0.48,L/2-0.2);
  bx(paintGeos,W*0.9,0.07,type==='bus'?L*0.88:L*0.5,0,type==='bus'?2.95:1.5,-0.15);
  if(type==='taxi') bx(paintGeos,0.72,0.2,0.3,0,1.78,-0.15);
  if(type==='sports') bx(darkGeos,W*0.94,0.06,0.4,0,1.02,-L/2+0.15);
  bx(darkGeos,W,0.22,0.18,0,0.36,L/2+0.05);
  bx(darkGeos,W,0.22,0.18,0,0.38,-L/2-0.05);
  const wr=type==='bus'?0.48:0.34;
  for(const [x,z] of [[-W/2+0.05,L/2-0.85],[W/2-0.05,L/2-0.85],[-W/2+0.05,-L/2+0.85],[W/2-0.05,-L/2+0.85]]){
    const wg=new THREE.CylinderGeometry(wr,wr,0.25,14);
    wg.applyMatrix4(new THREE.Matrix4().makeRotationZ(Math.PI/2).setPosition(x,wr,z));
    darkGeos.push(wg);
  }
  const paintMesh=new THREE.Mesh(mergeGeometries(paintGeos.map(g=>g.toNonIndexed()),false),paint(color));
  paintMesh.castShadow=true; paintMesh.receiveShadow=true; root.add(paintMesh);
  const darkMesh=new THREE.Mesh(mergeGeometries(darkGeos.map(g=>g.toNonIndexed()),false),dark);
  darkMesh.castShadow=true; root.add(darkMesh);
  const cabin=new THREE.Mesh(new THREE.BoxGeometry(W*0.88,type==='bus'?0.9:0.58,
    type==='bus'?L*0.86:L*0.48),glass);
  cabin.position.set(0,type==='bus'?2.0:1.17,type==='bus'?0:-0.15); root.add(cabin);
  if(type==='police'){
    const stripe=new THREE.Mesh(new THREE.BoxGeometry(W+0.02,0.3,L*0.7),
      new THREE.MeshStandardMaterial({color:0xf0f0f0,roughness:0.4}));
    stripe.position.y=0.72; root.add(stripe);
  }
  return {group:root,length:L,width:W,wheelRadius:wr};
}
