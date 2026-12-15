import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
// Self-made procedural articulated low-poly character (no external model).
// Mixamo skeletal animation is a documented gap (needs Adobe login, not
// obtained); procedural keyframe poses with cross-fade blending are used
// instead. States: idle walk run sprint jump land swim enterVehicle ride
// aim shoot hit fall climb aimwalk punch. One-shots (land/shoot/hit/enterVehicle/punch) play for a
// fixed duration then blend back to the locomotion state.
export const ANIM_STATES=['idle','walk','run','sprint','jump','land','swim',
  'enterVehicle','ride','aim','shoot','hit','fall','climb','aimwalk','punch',
  // street-life stationary poses (src/life.js / src/ambient.js behaviour):
  // phone = head down scrolling, chat = face-to-face gesturing, wait = arms
  // crossed looking for the bus, vendor = working a stall counter,
  // browse = customer leaning in at a stall
  'phone','chat','wait','vendor','browse'];
const mat=(c,r=0.85)=>new THREE.MeshStandardMaterial({color:c,roughness:r});
// shared vertex-colour materials, one per roughness bucket (see mergeRigid)
const BUCKET_MATS={};
function bucketMaterial(r){
  const k=Math.round(r*5);
  return BUCKET_MATS[k]||(BUCKET_MATS[k]=
    new THREE.MeshStandardMaterial({vertexColors:true,roughness:k/5}));
}
// Merge the opaque meshes under `node` (not crossing into the excluded
// animated subgroups) into one mesh per roughness bucket, colours baked
// into vertices. The merged meshes are added to `node` itself.
function mergeRigid(node,exclude){
  const skip=new Set(exclude), meshes=[];
  const walk=o=>{ for(const ch of o.children){ if(skip.has(ch)) continue;
    if(ch.isMesh&&!ch.material.transparent) meshes.push(ch); else walk(ch); } };
  walk(node);
  if(meshes.length<2) return;
  node.updateMatrixWorld(true);
  const inv=node.matrixWorld.clone().invert(), by=new Map();
  for(const m of meshes){
    const k=Math.round((m.material.roughness??0.85)*5);
    let g=m.geometry.index?m.geometry.toNonIndexed():m.geometry.clone();
    for(const a of Object.keys(g.attributes))
      if(!['position','normal','uv'].includes(a)) g.deleteAttribute(a);
    const col=m.material.color, n=g.attributes.position.count, c=new Float32Array(n*3);
    for(let i=0;i<n;i++){ c[i*3]=col.r; c[i*3+1]=col.g; c[i*3+2]=col.b; }
    g.setAttribute('color',new THREE.BufferAttribute(c,3));
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv,m.matrixWorld));
    if(!by.has(k)) by.set(k,{geos:[],cast:false});
    const b=by.get(k); b.geos.push(g); b.cast=b.cast||m.castShadow;
    m.parent.remove(m); m.geometry.dispose();
  }
  for(const [k,b] of by){
    const mesh=new THREE.Mesh(b.geos.length>1?mergeGeometries(b.geos,false):b.geos[0],
      bucketMaterial(k/5));
    mesh.castShadow=b.cast;
    node.add(mesh);
  }
}
function limb(w,len,color,r=0.85){
  const g=new THREE.Group();
  const m=new THREE.Mesh(new THREE.CapsuleGeometry(w,len,3,8),mat(color,r));
  m.position.y=-len/2; m.castShadow=true; g.add(m); return g;
}
export function buildCharacter({skin=0xc98d64,shirt=0x2e5f8a,pants=0x333a44,
  shoes=0xe8e8e8,hair=0x1c1a18,hat=null,glasses=false,backpack=null,
  height=1,build=1}={}){
  const root=new THREE.Group(); root.name='character';
  const hips=new THREE.Group(); hips.position.y=0.96; root.add(hips);
  const pelvis=new THREE.Mesh(new THREE.BoxGeometry(0.34,0.22,0.22),mat(pants));
  pelvis.castShadow=true; hips.add(pelvis);
  const torso=new THREE.Group(); torso.position.y=0.1; hips.add(torso);
  const chest=new THREE.Mesh(new THREE.CapsuleGeometry(0.21,0.34,4,10),mat(shirt));
  chest.position.y=0.3; chest.scale.set(1.15*build,1,0.72); chest.castShadow=true; torso.add(chest);
  if(backpack!==null){
    const bp=new THREE.Mesh(new THREE.BoxGeometry(0.34,0.46,0.18),mat(backpack,0.95));
    bp.position.set(0,0.32,-0.24); bp.castShadow=true; torso.add(bp);
    const flap=new THREE.Mesh(new THREE.BoxGeometry(0.3,0.16,0.05),mat(backpack,0.8));
    flap.position.set(0,0.48,-0.34); torso.add(flap);
  }
  const neck=new THREE.Group(); neck.position.y=0.62; torso.add(neck);
  const head=new THREE.Mesh(new THREE.SphereGeometry(0.145,14,12),mat(skin,0.65));
  head.position.y=0.17; head.scale.set(0.92,1.12,0.98); head.castShadow=true; neck.add(head);
  const hairMesh=new THREE.Mesh(new THREE.SphereGeometry(0.152,14,10,0,Math.PI*2,0,Math.PI*0.55),mat(hair,0.95));
  hairMesh.position.set(0,0.2,-0.012); neck.add(hairMesh);
  if(hat==='cap'){
    const cap=new THREE.Mesh(new THREE.SphereGeometry(0.16,12,8,0,Math.PI*2,0,Math.PI*0.5),mat(0x2456a8,0.9));
    cap.position.y=0.22; neck.add(cap);
    const brim=new THREE.Mesh(new THREE.BoxGeometry(0.2,0.02,0.16),mat(0x1c4484,0.9));
    brim.position.set(0,0.24,0.19); neck.add(brim);
  }else if(hat==='helmet'){
    const helm=new THREE.Mesh(new THREE.SphereGeometry(0.175,14,10,0,Math.PI*2,0,Math.PI*0.62),mat(0xf2c618,0.35));
    helm.position.y=0.19; helm.castShadow=true; neck.add(helm);
    const visor=new THREE.Mesh(new THREE.BoxGeometry(0.22,0.09,0.02),
      new THREE.MeshStandardMaterial({color:0x22303a,roughness:0.15,metalness:0.4,transparent:true,opacity:0.75}));
    visor.position.set(0,0.17,0.15); neck.add(visor);
  }else if(hat==='straw'){
    const brim=new THREE.Mesh(new THREE.CylinderGeometry(0.27,0.27,0.02,14),mat(0xd8c088,1));
    brim.position.y=0.3; neck.add(brim);
    const top=new THREE.Mesh(new THREE.CylinderGeometry(0.14,0.16,0.12,12),mat(0xcbb27a,1));
    top.position.y=0.36; neck.add(top);
  }
  if(glasses){
    const gm=mat(0x14181c,0.4);
    for(const sx of [-0.06,0.06]){
      const lens=new THREE.Mesh(new THREE.BoxGeometry(0.09,0.07,0.015),gm);
      lens.position.set(sx,0.19,0.135); neck.add(lens);
    }
    const bridge=new THREE.Mesh(new THREE.BoxGeometry(0.05,0.015,0.015),gm);
    bridge.position.set(0,0.2,0.135); neck.add(bridge);
  }
  const mkArm=side=>{
    const sh=new THREE.Group(); sh.position.set(0.27*side*build,0.52,0); torso.add(sh);
    sh.add(limb(0.065*build,0.24,shirt));
    const el=new THREE.Group(); el.position.y=-0.32; sh.add(el);
    el.add(limb(0.055,0.22,skin,0.65));   // same bucket as the hand: they merge
    const hand=new THREE.Mesh(new THREE.BoxGeometry(0.09,0.13,0.04),mat(skin,0.65));
    hand.position.y=-0.34; el.add(hand);
    return {sh,el};
  };
  const mkLeg=side=>{
    const hip=new THREE.Group(); hip.position.set(0.12*side,-0.08,0); hips.add(hip);
    hip.add(limb(0.085*build,0.3,pants));
    const knee=new THREE.Group(); knee.position.y=-0.42; hip.add(knee);
    knee.add(limb(0.065,0.3,pants));
    const shoe=new THREE.Mesh(new THREE.BoxGeometry(0.11,0.08,0.27),mat(shoes,0.7));
    shoe.position.set(0,-0.44,0.05); shoe.castShadow=true; knee.add(shoe);
    return {hip,knee};
  };
  // the figure faces +z, so its own right side is -x
  const armL=mkArm(1),armR=mkArm(-1),legL=mkLeg(1),legR=mkLeg(-1);
  // phone in the right hand, shown only in the phone pose (no draw call
  // otherwise); screen emissive so it reads at night
  const phone=new THREE.Group();
  const phoneBody=new THREE.Mesh(new THREE.BoxGeometry(0.085,0.17,0.018),
    mat(0x14181c,0.4));
  const phoneScreen=new THREE.Mesh(new THREE.PlaneGeometry(0.07,0.15),
    new THREE.MeshStandardMaterial({color:0xbfd9e8,emissive:0x9fc4de,
      emissiveIntensity:0.85,roughness:0.3}));
  phoneScreen.position.z=0.011;
  phone.add(phoneBody,phoneScreen);
  phone.position.set(0,-0.4,0.05); phone.rotation.x=-0.5;
  phone.visible=false;
  root.scale.setScalar(height);
  // Merge the meshes that move as one rigid piece (chest+backpack,
  // head+hair+hat+glasses, forearm+hand, shin+shoe) into vertex-coloured
  // buckets by roughness: ~18-22 meshes -> ~11-13 per character, which is
  // what bounds draw calls with a street full of NPCs. Geometry and colours
  // are unchanged; transparent parts (helmet visor) stay separate, and the
  // animated groups themselves are untouched.
  root.updateMatrixWorld(true);
  mergeRigid(torso,[neck,armL.sh,armR.sh]);
  mergeRigid(neck,[]);
  mergeRigid(armL.el,[]); mergeRigid(armR.el,[]);
  mergeRigid(legL.knee,[]); mergeRigid(legR.knee,[]);
  armR.el.add(phone);   // after the merges, so it stays its own toggleable mesh
  let phase=Math.random()*20, state='idle', prevState='idle', blendT=1;
  let oneShot=null, oneShotT=0;
  let climbPhase='reach', climbP=0;   // climb progress from src/climb.js
  const cur={};
  const KEYS=['hipLx','hipRx','kneeL','kneeR','shLx','shRx','shLz','shRz',
    'elL','elR','torsoX','torsoY','hipsY','hipsX','neckX','neckY'];
  for(const k of KEYS) cur[k]=0;
  cur.hipsY=0.96;
  function poseFor(name){
    const p={hipLx:0,hipRx:0,kneeL:0.04,kneeR:0.04,shLx:0,shRx:0,shLz:0.08,
      shRz:-0.08,elL:-0.25,elR:-0.25,torsoX:0,torsoY:0,hipsY:0.96,hipsX:0,neckX:0,neckY:0};
    const s=Math.sin(phase), c=Math.cos(phase);
    switch(name){
      case 'idle':
        p.shLx=Math.sin(phase*0.35)*0.04; p.shRx=-p.shLx;
        p.hipsY=0.96+Math.sin(phase*0.7)*0.008; break;
      case 'walk': case 'run': case 'sprint': {
        const amp=name==='walk'?0.62:name==='run'?0.85:1.05;
        p.hipLx=s*amp; p.hipRx=-s*amp;
        p.kneeL=Math.max(0,-c)*(amp+0.15)+0.04;
        p.kneeR=Math.max(0,c)*(amp+0.15)+0.04;
        p.shLx=-s*amp*0.8; p.shRx=s*amp*0.8;
        p.elL=-0.3-Math.max(0,s)*0.6; p.elR=-0.3-Math.max(0,-s)*0.6;
        p.hipsY=0.96+Math.abs(c)*(name==='walk'?0.03:0.055);
        p.torsoX=name==='walk'?0.06:name==='run'?0.14:0.24; p.torsoY=s*0.09; break; }
      case 'jump':
        p.hipLx=-0.5; p.hipRx=0.32; p.kneeL=0.75; p.kneeR=0.38;
        p.shLx=-0.7; p.shRx=-0.5; p.shLz=0.6; p.shRz=-0.6;
        p.elL=-0.4; p.elR=-0.4; p.torsoX=0.16; p.hipsY=1.0; break;
      case 'land': {
        const k=Math.sin(Math.min(1,oneShotT/0.32)*Math.PI);
        p.hipLx=-0.55*k; p.hipRx=-0.5*k; p.kneeL=0.95*k; p.kneeR=0.9*k;
        p.hipsY=0.96-0.3*k; p.torsoX=0.38*k; p.shLx=0.5*k; p.shRx=0.5*k; break; }
      case 'swim': {
        const stroke=Math.sin(phase*1.4);
        p.torsoX=1.15; p.hipsY=0.55; p.neckX=-0.9;
        p.shLx=-2.6+stroke*1.5; p.shRx=-2.6-stroke*1.5;
        p.elL=-0.5+Math.max(0,stroke)*0.7; p.elR=-0.5+Math.max(0,-stroke)*0.7;
        p.hipLx=0.25+s*0.4; p.hipRx=0.25-s*0.4;
        p.kneeL=0.3+Math.max(0,-c)*0.5; p.kneeR=0.3+Math.max(0,c)*0.5; break; }
      case 'enterVehicle': {
        const k=Math.sin(Math.min(1,oneShotT/0.65)*Math.PI);
        p.hipLx=-1.25*k; p.kneeL=1.35*k; p.hipRx=-0.35*k; p.kneeR=0.5*k;
        p.hipsY=0.96-0.28*k; p.torsoX=0.3*k; p.torsoY=-0.45*k;
        p.shLx=-0.9*k; p.shRx=-0.55*k; break; }
      case 'ride':
        p.hipLx=-1.15; p.hipRx=-1.15; p.kneeL=1.25; p.kneeR=1.25;
        p.hipsY=0.98; p.torsoX=0.22;
        p.shLx=-0.85; p.shRx=-0.85; p.shLz=0.32; p.shRz=-0.32;
        p.elL=-0.35; p.elR=-0.35; break;
      case 'aim':
        p.shRx=-1.42; p.elR=-0.06; p.shLx=-0.9; p.elL=-0.85;
        p.torsoY=-0.28; p.hipLx=0.18; p.hipRx=-0.22;
        p.kneeL=0.12; p.kneeR=0.2; p.hipsY=0.93; break;
      case 'aimwalk': {
        // walking while aiming: legs walk, arms hold the aim
        p.hipLx=s*0.55; p.hipRx=-s*0.55;
        p.kneeL=Math.max(0,-c)*0.7+0.04; p.kneeR=Math.max(0,c)*0.7+0.04;
        p.hipsY=0.95+Math.abs(c)*0.025;
        p.shRx=-1.42; p.elR=-0.06; p.shLx=-0.9; p.elL=-0.85; p.torsoY=-0.28; break; }
      case 'punch': {
        const k=Math.sin(Math.min(1,oneShotT/0.3)*Math.PI);
        p.shRx=-0.4-1.15*k; p.elR=-1.6+1.5*k; p.shLx=-0.9; p.elL=-1.7;
        p.torsoY=-0.45+0.75*k; p.torsoX=0.12*k; p.hipLx=-0.3; p.hipRx=0.2; p.kneeL=0.3; p.kneeR=0.15; p.hipsY=0.92; break; }
      case 'shoot': {
        const k=Math.max(0,1-oneShotT/0.22);
        p.shRx=-1.42+k*0.22; p.elR=-0.06-k*0.3;
        p.shLx=-0.9; p.elL=-0.85; p.torsoY=-0.28-k*0.1; p.torsoX=-k*0.06;
        p.hipLx=0.18; p.hipRx=-0.22; p.hipsY=0.93; break; }
      case 'hit': {
        const k=Math.sin(Math.min(1,oneShotT/0.45)*Math.PI);
        p.torsoX=-0.42*k; p.neckX=-0.35*k; p.hipsY=0.96-0.1*k;
        p.shLx=0.75*k; p.shRx=0.65*k; p.shLz=0.7*k; p.shRz=-0.7*k;
        p.hipLx=0.3*k; p.hipRx=-0.25*k; p.kneeL=0.4*k; p.kneeR=0.35*k; break; }
      case 'climb': {
        // reach: step in, hands up onto the edge, one knee against the wall;
        // pull: chin over the edge, hands push down beside the hips as the
        // body rises, lean over the top; over: legs come up and stand
        const q=climbP, e=q*q*(3-2*q);
        if(climbPhase==='reach'){
          p.shLx=-2.5*e; p.shRx=-2.4*e; p.shLz=0.08+0.12*e; p.shRz=-0.08-0.12*e;
          p.elL=-0.25-0.25*e; p.elR=-0.25-0.3*e;
          p.hipLx=-0.7*e; p.kneeL=0.04+1.0*e; p.hipRx=-0.1*e; p.kneeR=0.04+0.25*e;
          p.torsoX=0.08*e; p.neckX=-0.3*e;
        }else if(climbPhase==='pull'){
          p.shLx=-2.5+2.2*e; p.shRx=-2.4+2.1*e; p.shLz=0.2+0.1*e; p.shRz=-0.2-0.1*e;
          p.elL=-0.5-0.9*Math.sin(q*Math.PI)+0.3*e; p.elR=-0.55-0.9*Math.sin(q*Math.PI)+0.35*e;
          p.torsoX=0.08+0.55*e; p.neckX=-0.3+0.1*e;
          const f=Math.min(1,q*2.5), g=f*f*(3-2*f);   // legs tuck up early
          p.hipLx=-0.7-0.6*g; p.kneeL=1.04+0.5*g; p.hipRx=-0.1-0.8*g; p.kneeR=0.29+1.0*g;
          p.hipsY=0.96-0.05*e;
        }else{
          p.shLx=-0.3+0.3*e; p.shRx=-0.3+0.3*e; p.shLz=0.3-0.22*e; p.shRz=-0.3+0.22*e;
          p.elL=-0.6+0.35*e; p.elR=-0.55+0.3*e;
          p.torsoX=0.63-0.57*e; p.neckX=-0.2+0.2*e;
          p.hipLx=-1.3+1.3*e; p.kneeL=1.54-1.5*e; p.hipRx=-0.6+0.6*e; p.kneeR=0.89-0.85*e;
          p.hipsY=0.91+0.05*e;
        }
        break; }
      case 'phone': {
        // stopped, head down at the phone in both hands, thumb scrolling,
        // weight shifting foot to foot
        const scroll=Math.sin(phase*2.6);
        p.neckX=0.52+Math.sin(phase*0.8)*0.05; p.torsoX=0.14;
        p.shLx=-0.62; p.shRx=-0.66; p.shLz=0.34; p.shRz=-0.34;
        p.elL=-1.55; p.elR=-1.6+scroll*0.08;
        p.hipLx=0.1; p.hipRx=-0.12; p.kneeL=0.14; p.kneeR=0.06;
        p.hipsY=0.945+Math.sin(phase*0.55)*0.006; p.torsoY=Math.sin(phase*0.55)*0.05;
        break; }
      case 'chat': {
        // face-to-face conversation: alternating hand gestures, nods, the
        // odd laugh lean-back; phase seed desyncs the two speakers
        const g=Math.sin(phase*1.9), g2=Math.sin(phase*1.9+2.4);
        p.shRx=-0.55+g*0.38; p.elR=-0.85-Math.max(0,g)*0.55;
        p.shLx=-0.35+g2*0.3; p.elL=-0.7-Math.max(0,g2)*0.45;
        p.shLz=0.22; p.shRz=-0.22;
        p.neckX=0.08+Math.sin(phase*3.1)*0.07; p.neckY=Math.sin(phase*0.9)*0.14;
        p.torsoX=0.05+Math.max(0,Math.sin(phase*0.47))*0.04;
        p.torsoY=Math.sin(phase*0.95)*0.1;
        p.hipLx=0.08; p.hipRx=-0.08; p.kneeL=0.1; p.kneeR=0.08;
        p.hipsY=0.95+Math.abs(Math.sin(phase*1.9))*0.008;
        break; }
      case 'wait': {
        // waiting for the bus: arms crossed, head turning to look up the
        // road, occasional glance down (at a watch / phone in pocket)
        const look=Math.sin(phase*0.42);
        p.shLx=-0.5; p.shRx=-0.55; p.shLz=0.5; p.shRz=-0.5;
        p.elL=-2.05; p.elR=-2.1;
        p.neckY=look*0.75; p.neckX=Math.max(0,Math.sin(phase*0.21+1.2))*0.4-0.05;
        p.torsoY=look*0.16; p.torsoX=0.03;
        p.hipLx=0.06; p.hipRx=-0.1; p.kneeL=0.08; p.kneeR=0.12;
        p.hipsY=0.95+Math.sin(phase*0.8)*0.005;
        break; }
      case 'vendor': {
        // behind a stall counter: both arms working in front (scooping,
        // bagging, handing over), leaning over the counter, head up to
        // call to customers between motions
        const work=Math.sin(phase*2.2), work2=Math.cos(phase*2.2);
        p.torsoX=0.24+work2*0.05;
        p.shLx=-0.95+work*0.3; p.elL=-0.55-Math.max(0,work)*0.5;
        p.shRx=-0.95-work*0.3; p.elR=-0.55-Math.max(0,-work)*0.5;
        p.shLz=0.3; p.shRz=-0.3;
        p.neckX=-0.12+Math.sin(phase*0.6)*0.1; p.neckY=Math.sin(phase*0.53)*0.3;
        p.hipLx=0.05; p.hipRx=-0.05; p.kneeL=0.09; p.kneeR=0.09;
        p.hipsY=0.945;
        break; }
      case 'browse': {
        // customer at a stall: leaning in, one hand pointing / picking,
        // head scanning the goods
        const pick=Math.sin(phase*1.3);
        p.torsoX=0.3; p.neckX=0.3+pick*0.08; p.neckY=Math.sin(phase*0.7)*0.35;
        p.shRx=-1.05+pick*0.18; p.elR=-0.35-Math.max(0,pick)*0.4; p.shRz=-0.15;
        p.shLx=-0.25; p.elL=-0.9; p.shLz=0.25;
        p.hipLx=0.12; p.hipRx=-0.14; p.kneeL=0.16; p.kneeR=0.07;
        p.hipsY=0.94;
        break; }
      case 'fall':
        p.hipsX=-Math.PI/2+0.12; p.hipsY=0.28;
        p.shLz=1.25; p.shRz=-0.9; p.shLx=0.4; p.shRx=-0.3;
        p.hipLx=0.15; p.hipRx=-0.1; p.kneeL=0.25; p.kneeR=0.1; p.neckX=0.3; break;
    }
    return p;
  }
  function setState(name){
    if(!ANIM_STATES.includes(name)) return false;
    if(['land','shoot','hit','enterVehicle','punch'].includes(name)){ oneShot=name; oneShotT=0; }
    else if(name!==state){ prevState=state; state=name; blendT=0; }
    return true;
  }
  function animate(dt,speed=0,grounded=true,aiming=false,opts={}){
    phase+=dt*(2.2+speed*1.5);
    if(opts.climbPhase){ climbPhase=opts.climbPhase; climbP=opts.climbP||0; }
    let target=opts.state;
    if(!target){
      if(opts.riding) target='ride';
      else if(opts.swimming) target='swim';
      else if(!grounded) target='jump';
      else if(aiming) target=speed>0.25?'aimwalk':'aim';
      else if(speed>5.6) target='sprint';
      else if(speed>2.2) target='run';
      else if(speed>0.25) target='walk';
      else target='idle';
    }
    if(target!==state&&!oneShot){ prevState=state; state=target; blendT=0; }
    blendT=Math.min(1,blendT+dt/0.22);
    let pose;
    if(oneShot){
      oneShotT+=dt;
      const dur={land:0.32,shoot:0.22,hit:0.45,enterVehicle:0.65,punch:0.3}[oneShot];
      pose=poseFor(oneShot);
      if(oneShotT>=dur) oneShot=null;
    }else{
      const a=poseFor(prevState), b=poseFor(state);
      const t=blendT*blendT*(3-2*blendT);
      pose={}; for(const k of KEYS) pose[k]=a[k]+(b[k]-a[k])*t;
    }
    const rate=Math.min(1,dt*18);
    for(const k of KEYS) cur[k]+=(pose[k]-cur[k])*rate;
    legL.hip.rotation.x=cur.hipLx; legR.hip.rotation.x=cur.hipRx;
    legL.knee.rotation.x=cur.kneeL; legR.knee.rotation.x=cur.kneeR;
    armL.sh.rotation.x=cur.shLx; armR.sh.rotation.x=cur.shRx;
    armL.sh.rotation.z=cur.shLz; armR.sh.rotation.z=cur.shRz;
    armL.el.rotation.x=cur.elL; armR.el.rotation.x=cur.elR;
    torso.rotation.x=cur.torsoX; torso.rotation.y=cur.torsoY;
    hips.position.y=cur.hipsY; hips.rotation.x=cur.hipsX;
    neck.rotation.x=cur.neckX; neck.rotation.y=cur.neckY;
    phone.visible=(oneShot||state)==='phone';
  }
  let tris=0; root.traverse(o=>{ if(o.geometry){ const g=o.geometry;
    tris+=(g.index?g.index.count:g.attributes.position.count)/3; }});
  return {group:root,animate,setState,triangles:Math.round(tris),
    get state(){ return oneShot||state; },
    parts:{hips,torso,neck,armL,armR,legL,legR}};
}
export const HERO_STYLE={skin:0xc98d64,shirt:0x2e5f8a,pants:0x333a44,
  shoes:0xf0f0f0,hair:0x1c1a18,backpack:0x3a4a3a,height:1.02,build:1.08};
export const NPC_STYLES=[
  {skin:0xd9a37a,shirt:0xb84a3a,pants:0x2c3550,hair:0x141414,hat:'cap',height:0.98},
  {skin:0xb87a52,shirt:0xe8e2d2,pants:0x5a4a38,hair:0x2a2018,glasses:true,height:1.0,build:0.92},
  {skin:0xc98d64,shirt:0x3a7d5c,pants:0x22262e,hair:0x0f0f0f,backpack:0xc23a2a,height:1.04},
  {skin:0xe0b08a,shirt:0xe0a83a,pants:0x3a4a6a,hair:0x4a3220,hat:'straw',height:0.95,build:1.12},
  {skin:0xa86a44,shirt:0x6a4a8a,pants:0x2e2e34,hair:0x181818,glasses:true,backpack:0x2456a8,height:1.01},
  {skin:0xd9a37a,shirt:0xdadada,pants:0x7a3a3a,hair:0x33241a,height:0.97,build:0.9},
  {skin:0xc98d64,shirt:0x2a2a2e,pants:0x4a5a3a,hair:0x101010,hat:'helmet',height:1.05,build:1.15},
  {skin:0xb87a52,shirt:0x8ab8d8,pants:0xe2ddd2,hair:0x201812,hat:'cap',glasses:true,height:0.99},
];
