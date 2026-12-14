import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { sampleTimecycle } from './timecycle.js';
import { buildBase, CityStreamer } from './city.js';
import { loadNetwork, getNetwork, pointAt, curbSpots, sidewalkLines } from './streets.js';
import { buildCharacter, NPC_STYLES, HERO_STYLE } from './character.js';
import { fmtKm, landmarkLine, wantedStyle, tutorialShouldFade, moneyLine } from './hud.js';
import { waterDepthAt, surfaceTypeAt } from './water.js';
import { buildCar, buildScooter, buildParkedCar } from './vehicle.js';
import { VehicleDamage } from './damage.js';
import { Traffic, applyTrafficLights } from './traffic.js';
import { loadKenneyCars } from './assets.js';
import { loadDrivableCar, KENNEY_SCALE } from './playercar.js';
import { HANDLING } from './config/handling.js';
import { createCar } from './vehicle/carPhysics.js';
import { ChaseCamera } from './camera/chaseCamera.js';
import { createFollowGround, FallGuard } from './physics/worldGround.js';
import { BigMap } from './ui/bigMap.js';
import { RoadGraph } from './gps.js';
import { Terrain, setFlatArea, loadDem } from './terrain.js';
import { animateWater, swimWaterAt } from './waterSurface.js';
import { findLedge, startClimb, climbStep } from './climb.js';
import { Metro, loadMetro, punchHoles } from './metro.js';
import { Trains } from './train.js';
import { TRAIN } from './config/train.js';
import { METRO } from './config/metro.js';
import { Aviation } from './aviationGame.js';
import { drawAirport } from './ui/airportMap.js';
import { AIRPORT } from './config/aviation.js';
let metro=null;                       // underground stations (src/metro.js)
let trains=null;                      // MRT trains and tunnels (src/train.js)
const groundHandles=new Set();        // street ground colliders the walker leaves out underground
let climbing=null, spaceWas=false;   // walker climbing state (src/climb.js)
let aviation=null;                    // airport, airliners, helicopters, fighter (src/aviationGame.js)

// Legacy gameplay ported from di-pei-ban-gta.html: money, wanted stars,
// weapon switching, landmark distances, WORLD_SCALE, HUD, F3 debug.
// Milestone area uses real metres; WORLD_SCALE retained for island display.
export const WORLD_SCALE = 1/20;
const ORIGIN = { lat: 25.04216, lon: 121.53535 };
const LANDMARKS = [
  ['北科大',25.04216,121.53535],['台北101',25.03396,121.56447],
  ['台北車站',25.04775,121.51702],['松山機場',25.0696,121.5525],['桃園機場',25.07770,121.23300],
  ['清泉崗戰鬥機',24.26500,120.62083],['日月潭',23.85379,120.91981],
  ['高雄85大樓',22.61167,120.30000],
];
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

const renderer = new THREE.WebGLRenderer({ antialias:true, powerPreference:'high-performance',
  preserveDrawingBuffer: params.has('shot') });
renderer.setSize(innerWidth, innerHeight);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
$('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xd6e6ee, 150, 1000);
const camera = new THREE.PerspectiveCamera(62, innerWidth/innerHeight, 0.25, 3000);
camera.position.set(14, 7, -18);
const sky = new THREE.Mesh(new THREE.SphereGeometry(1600, 24, 14),
  new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite:false, fog:false,
    uniforms:{ top:{value:new THREE.Color(0x4f9fe0)}, bottom:{value:new THREE.Color(0xdff2fa)}, fogC:{value:new THREE.Color(0xd6e6ee)} },
    vertexShader:'varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    // at and below the horizon: the fog colour exactly as the lit scene shows
    // it (three applies fog after tone mapping, in sRGB), so fogged ground meets the sky with no seam
    fragmentShader:'uniform vec3 top; uniform vec3 bottom; uniform vec3 fogC; varying vec3 vP;'+
      'void main(){ float y=normalize(vP).y; float t=clamp(y*1.6+0.25,0.0,1.0);'+
      ' vec3 f=linearToOutputTexel(vec4(fogC,1.0)).rgb;'+
      ' gl_FragColor=vec4(mix(f,mix(bottom,top,t),smoothstep(0.0,0.12,y)),1.0); }' }));
sky.renderOrder=-2; // mountain backdrop (src/terrain.js) draws right after it
scene.add(sky);
const sun = new THREE.DirectionalLight(0xffffff, 2.8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
// shadow box follows the player (applyTimecycle moves sun + target with focus)
sun.shadow.camera.left=-110; sun.shadow.camera.right=110;
sun.shadow.camera.top=110; sun.shadow.camera.bottom=-110;
sun.shadow.normalBias=0.04;
sun.shadow.camera.far=800; sun.shadow.bias=-0.0004;
scene.add(sun); scene.add(sun.target);
const hemi = new THREE.HemisphereLight(0xbdd8ee, 0x6a7a5a, 0.95); scene.add(hemi);
const ambient = new THREE.AmbientLight(0xb4c8d4, 0.35); scene.add(ambient);
// image-based light: Poly Haven CC0 HDRIs (day urban_street_01, dusk
// venice_sunset), prefiltered with PMREM; the sky dome stays the background.
const envMaps = { day:null, dusk:null };
function loadHDRIs(){
  const pmrem = new THREE.PMREMGenerator(renderer);
  const load = (file, key) => new RGBELoader().loadAsync('textures/polyhaven/hdri/' + file)
    .then(t => { envMaps[key] = pmrem.fromEquirectangular(t).texture; t.dispose(); state.envKey = null; })
    .catch(e => console.warn('HDRI failed', file, e));
  return Promise.all([load('urban_street_01_2k.hdr','day'), load('venice_sunset_2k.hdr','dusk')]);
}
function applyEnvironment(h){
  const dusk = (h>16.3&&h<19.2)||(h>5.2&&h<7);
  const night = h<5.6||h>18.9;
  const key = dusk ? 'dusk' : 'day';
  const env = envMaps[key] || envMaps.day || envMaps.dusk;
  if(state.envKey !== key && env){ scene.environment = env; state.envKey = key; }
  scene.environmentIntensity = night ? 0.12 : dusk ? 0.55 : 0.75;
  hemi.intensity *= env ? 0.55 : 1; ambient.intensity = env ? 0.18 : ambient.intensity;
}
// player car headlights (night)
const headlight = new THREE.SpotLight(0xffe8b8, 0, 55, 0.46, 0.55, 1.1);
scene.add(headlight); scene.add(headlight.target);

let composer = null, gradePass = null;
function setupPost(){
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.34, 0.7, 0.85));
  gradePass = new ShaderPass({
    uniforms:{ tDiffuse:{value:null}, uWarm:{value:0.06}, uVig:{value:0.32}, uSat:{value:1.12} },
    vertexShader:'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader:`uniform sampler2D tDiffuse; uniform float uWarm,uVig,uSat; varying vec2 vUv;
      void main(){ vec4 c=texture2D(tDiffuse,vUv);
        float l=dot(c.rgb,vec3(0.299,0.587,0.114));
        c.rgb=mix(vec3(l),c.rgb,uSat);
        c.rgb+=vec3(uWarm,uWarm*0.35,-uWarm*0.6)*(l-0.35);
        float d=distance(vUv,vec2(0.5));
        c.rgb*=1.0-uVig*smoothstep(0.45,0.95,d);
        gl_FragColor=c; }`,
  });
  composer.addPass(gradePass);
}

const state = {
  money:1250, wanted:0, health:100, weapon:0, weapons:['拳頭','手槍','衝鋒槍'],
  hour: parseFloat(params.get('time') ?? '12'), timeSpeed: 1/240,
  inVehicle:false, vehicleKind:null, debug:false, postfx:false, quality:'high',
  tutorialShownAt: performance.now(), tutorialDone:false, startPos:null,
  camYaw: Math.PI*0.82, camPitch:0.32, camDist:8.5, cameraViolations:0,
  cityStats:null, fps:0, night:false,
};
let world, playerBody, playerCollider, charController, hero;
let carBody, carPhys, carVisual, carDamage, parked=[];
const chase=new ChaseCamera(camera);
const CAR_IDLE={throttle:0,brake:0,steer:0,handbrake:true};
let scooterBody, scooterController, scooterVisual, occluders=[];
let npcs=[], debugGroup=null, lampHeads=null, trafficLights=null, lampGlow=null;
let streamer=null, traffic=null, baseGroup=null;
let ground=null, baseGround=null, terrain=null; const fallGuard=new FallGuard();
let bigMap=null, roadGraph=null, routeT=0;
const projectLL=(lat,lon)=>[(lon-ORIGIN.lon)*111320*Math.cos(ORIGIN.lat*Math.PI/180),-(lat-ORIGIN.lat)*110574];
const chunkColliders=new Map(); // key -> [{body,collider}]

function applyTimecycle(){
  const tc = sampleTimecycle(state.hour);
  sky.material.uniforms.top.value.copy(tc.skyTop);
  sky.material.uniforms.bottom.value.copy(tc.skyBottom);
  sky.material.uniforms.fogC.value.copy(tc.fog);
  scene.fog.color.copy(tc.fog); scene.fog.near=tc.fogNear; scene.fog.far=tc.fogFar;
  // flying: the haze thins out with height, so the view opens up
  if(aviation&&aviation.flying){ const k=THREE.MathUtils.clamp(aviation.flying.a.p.y/350,0,1); scene.fog.near+=k*500; scene.fog.far+=k*1600; }
  const ang = (state.hour-6)/12*Math.PI;
  const sx=Math.cos(ang)*420, sy=Math.max(18,Math.sin(ang)*420);
  const focus = hero ? hero.group.position : new THREE.Vector3();
  sun.position.set(focus.x+sx, sy, focus.z+180);
  sun.target.position.copy(focus);
  sun.color.copy(tc.sun); sun.intensity=tc.sunIntensity;
  if(terrain) terrain.setLight(tc.fog,Math.min(1,Math.max(0.22,tc.sunIntensity/2.8)),tc.fogNear,tc.fogFar);
  hemi.intensity=tc.hemiIntensity; ambient.color.copy(tc.ambient); ambient.intensity=0.35;
  applyEnvironment(state.hour);
  const night = (state.hour<5.6||state.hour>18.4);
  if(night!==state.night){
    state.night=night;
    if(lampHeads) lampHeads.material.emissiveIntensity = night?2.4:0;
    if(lampGlow) lampGlow.material.opacity = night?0.75:0;
    if(streamer) streamer.setNight(night);
    headlight.intensity = night?260:0;
  }
  if(gradePass){
    gradePass.uniforms.uWarm.value = night?-0.05:(state.hour>16.5&&state.hour<19.5?0.14:0.06);
    gradePass.uniforms.uSat.value = night?1.02:1.12;
  }
  const hh=Math.floor(state.hour), mm=Math.floor((state.hour-hh)*60);
  $('clock').textContent = String(hh).padStart(2,'0')+':'+String(mm).padStart(2,'0')+
    (night?' 夜晚':state.hour>16.5?' 黃昏':' 白天');
}
// under the street: no sun, flat white station light, little fog; a line
// on screen says which station and floor (src/metro.js where())
let metroLabel=null;
function applyUnderground(camUnder,where){
  if(camUnder){
    sun.intensity=0; hemi.intensity=0.45; ambient.color.setRGB(0.95,0.96,0.97); ambient.intensity=1.15;
    scene.fog.near=60; scene.fog.far=520;
  }
  if(!metroLabel){ metroLabel=document.createElement('div');
    metroLabel.style.cssText='position:fixed;left:50%;top:14px;transform:translateX(-50%);padding:6px 14px;border-radius:4px;'+
      'background:rgba(0,40,80,.72);color:#fff;font:bold 15px "Noto Sans TC","Microsoft JhengHei",sans-serif;pointer-events:none;display:none;z-index:20';
    document.body.appendChild(metroLabel); }
  const txt=where?where.label:'';
  if(metroLabel.textContent!==txt){ metroLabel.textContent=txt; metroLabel.style.display=txt?'block':'none'; }
}
function addColliderBox(c){
  const body=world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(c.x,c.h/2,c.z));
  const collider=world.createCollider(RAPIER.ColliderDesc.cuboid(c.hx,c.h/2,c.hz).setFriction(0.9),body);
  return {body,collider};
}
function addColliderTrimesh(c){
  const body=world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const collider=world.createCollider(RAPIER.ColliderDesc.trimesh(c.trimesh.vertices,c.trimesh.indices).setFriction(0.9),body);
  return {body,collider};
}
function setChunkColliders(key,list){
  const old=chunkColliders.get(key);
  if(old){ for(const e of old){ groundHandles.delete(e.collider.handle); world.removeCollider(e.collider,false);
    world.removeRigidBody(e.body); } chunkColliders.delete(key); }
  if(list&&list.length) chunkColliders.set(key,list.map(c=>{ const e=c.trimesh?addColliderTrimesh(c):addColliderBox(c);
    if(c.ground) groundHandles.add(e.collider.handle); return e; }));
}
function spawnParked(spots){
  const types=[['scooter',0x2a6ab8],['taxi',0xf2c618],['scooter',0xc23a2a],['sports',0x2456c8],
    ['police',0x22262e],['van',0xd8d8d8],['bus',0x3a7d9a],['sedan',0x5a7a4a]];
  for(let i=0;i<types.length&&i<spots.length;i++){
    const [type,color]=types[i], {x,z,ry}=spots[i];
    const v = type==='scooter' ? buildScooter({color}) : buildParkedCar({type,color});
    v.group.position.set(x,0.02,z); v.group.rotation.y=ry; scene.add(v.group);
    const body=world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x,0.8,z)
      .setRotation({x:0,y:Math.sin(ry/2),z:0,w:Math.cos(ry/2)}));
    world.createCollider(RAPIER.ColliderDesc.cuboid(v.width/2,0.8,v.length/2),body);
    parked.push(v);
  }
}
function spawnNPCs(){
  const lines=sidewalkLines(0,10,260);
  for(let i=0;i<14&&lines.length;i++){
    const c=buildCharacter(NPC_STYLES[i%NPC_STYLES.length]);
    const line=lines[(i*5)%lines.length];
    const s=(i*37)%Math.max(1,line.len);
    scene.add(c.group);
    const n={c,line,s,dir:i%2?1:-1,speed:1.05+(i%4)*0.24,flee:0};
    for(let k=0;k<200&&npcBlocked(n,n.s);k++) n.s=(n.s+1)%Math.max(1,line.len);
    placeNPC(n); npcs.push(n);
  }
}
function npcAt(n,s){
  const p=pointAt(n.line.road.pts,n.line.cum,s);
  return [p.x-p.dz*n.line.off, p.z+p.dx*n.line.off];
}
// metro exit kiosks stand on some sidewalks: NPCs turn round in front of them
function npcBlocked(n,s){ if(!metro) return false; const [x,z]=npcAt(n,s); return metro.blocked(x,z,0.3); }
function placeNPC(n){
  const p=pointAt(n.line.road.pts,n.line.cum,n.s);
  const x=p.x-p.dz*n.line.off, z=p.z+p.dx*n.line.off;
  n.c.group.position.set(x,0.15,z);
  n.c.group.rotation.y=Math.atan2(p.dx*n.dir,p.dz*n.dir);
}
function buildDebug(){
  debugGroup=new THREE.Group(); debugGroup.visible=false;
  const line=(pts,color)=>{ const g=new THREE.BufferGeometry().setFromPoints(pts);
    return new THREE.Line(g,new THREE.LineBasicMaterial({color})); };
  const net=getNetwork();
  if(net) for(const r of net.roads) if(r.drivable)
    debugGroup.add(line(r.pts.map(p=>new THREE.Vector3(p[0],(r.bridge?(r.h?r.h[0]:6):0)+0.4,p[1])),r.main?0xffdd22:0x888888));
  for(let cx=-768;cx<=768;cx+=256){
    debugGroup.add(line([new THREE.Vector3(cx,0.3,-768),new THREE.Vector3(cx,0.3,768)],0x33ccff));
    debugGroup.add(line([new THREE.Vector3(-768,0.3,cx),new THREE.Vector3(768,0.3,cx)],0x33ccff));
  }
  scene.add(debugGroup);
}
const keys=new Set();
addEventListener('keydown',e=>{
  if(['Space','ArrowUp','ArrowDown'].includes(e.code)) e.preventDefault();
  // M: full map (game paused while it is open); Esc also closes it
  if(bigMap&&(e.code==='KeyM'||(e.code==='Escape'&&bigMap.open))){
    const p=state.inVehicle?(state.vehicleKind==='scooter'?scooterVisual:carVisual).group.position:hero.group.position;
    if(bigMap.toggle(p.x,p.z)){ keys.clear(); if(document.pointerLockElement) document.exitPointerLock(); }
    return;
  }
  if(bigMap&&bigMap.open) return;
  keys.add(e.code);
  if(e.code==='F3'){ e.preventDefault(); state.debug=!state.debug;
    if(debugGroup) debugGroup.visible=state.debug;
    $('debug').style.display=state.debug?'block':'none'; }
  if(e.code==='Escape'){ const s=$('settings');
    s.style.display=s.style.display==='block'?'none':'block'; }
  if(e.code==='KeyE') toggleVehicle();
  if(e.code==='KeyG') state.gearPress=true;
  if(e.code==='Digit1') setWeapon(0);
  if(e.code==='Digit2') setWeapon(1);
  if(e.code==='Digit3') setWeapon(2);
  if(e.code==='KeyT') state.hour=(state.hour+1)%24;
  if(e.code==='KeyC'&&state.inVehicle){ chase.cycle(); state.camToast=1.6; }
  if(e.code==='KeyR'&&state.inVehicle&&state.vehicleKind==='car') carPhys.flipUpright();
  else if(e.code==='KeyR'&&state.inVehicle){
    const body=scooterBody;
    if(body){ const t=body.translation();
      body.setTranslation({x:t.x,y:t.y+1.2,z:t.z},true);
      body.setRotation({x:0,y:0,z:0,w:1},true);
      body.setLinvel({x:0,y:0,z:0},true); body.setAngvel({x:0,y:0,z:0},true); }
  }
});
addEventListener('keyup',e=>keys.delete(e.code));
let dragging=false,lastMX=0,lastMY=0;
renderer.domElement.addEventListener('pointerdown',e=>{ dragging=true; lastMX=e.clientX; lastMY=e.clientY; });
addEventListener('pointerup',()=>dragging=false);
addEventListener('pointermove',e=>{ if(!dragging) return;
  if(state.inVehicle) chase.drag((e.clientX-lastMX)*0.005);
  if(state.flying) airLook((e.clientX-lastMX)*0.005,(e.clientY-lastMY)*0.004);
  state.camYaw-=(e.clientX-lastMX)*0.005;
  state.camPitch=THREE.MathUtils.clamp(state.camPitch+(e.clientY-lastMY)*0.004,-0.15,1.1);
  lastMX=e.clientX; lastMY=e.clientY; });
// mouse look without holding a button: click the game to lock the pointer
// (browser pointer lock), Esc releases it. Left/right turns the view.
addEventListener('mousemove',e=>{ if(document.pointerLockElement!==renderer.domElement) return;
  if(state.inVehicle) chase.drag(e.movementX*0.003);
  if(state.flying) airLook(e.movementX*0.003,e.movementY*0.0025);
  state.camYaw-=e.movementX*0.003;
  state.camPitch=THREE.MathUtils.clamp(state.camPitch+e.movementY*0.0025,-0.15,1.1); });
addEventListener('wheel',e=>{ state.camDist=THREE.MathUtils.clamp(state.camDist+e.deltaY*0.01,4.5,18); });
renderer.domElement.addEventListener('click',()=>{
  if(document.pointerLockElement!==renderer.domElement&&renderer.domElement.requestPointerLock&&!params.has('shot'))
    try{ const r=renderer.domElement.requestPointerLock(); if(r&&r.catch) r.catch(()=>{}); }catch(e){}
  if(state.weapon>0&&!state.inVehicle){ state.wanted=Math.min(5,state.wanted+1); updateHUD(); if(hero) hero.setState('shoot'); }
});
// MRT: E at an open train door gets on, E in the train at a station gets off
function trainAction(){
  if(state.onTrain){
    const p=trains.alight(); if(!p) return true;
    state.onTrain=false; playerCollider.setEnabled(true);
    playerBody.setTranslation({x:p.x,y:p.y+0.95,z:p.z},true);
    hero.group.position.set(p.x,p.y,p.z); hero.group.rotation.y=p.yaw;
    state.camYaw=p.yaw+Math.PI; vy=0; grounded=true;
    return true;
  }
  if(state.inVehicle) return false;
  const pb=playerBody.translation(), d=trains.boardable(pb.x,pb.y-0.95,pb.z);
  if(!d) return false;
  trains.board(d); state.onTrain=true; playerCollider.setEnabled(false);
  const p=trains.pose(), cp=p.cp;
  state.trainYaw=p.carYaw; state.trainHeroRel=Math.atan2(-cp.lx,-cp.lz)-p.carYaw;
  state.camYaw=Math.atan2(-cp.fx,-cp.fz);
  return true;
}
const wrapAngle=a=>Math.atan2(Math.sin(a),Math.cos(a));
function setWeapon(i){ state.weapon=i; updateHUD(); }
// mouse look around the aircraft; it swings back behind after 1.5 s
const airView={yaw:0,pitch:0,idle:9};
function airLook(dx,dy){ airView.yaw-=dx; airView.pitch=THREE.MathUtils.clamp(airView.pitch+dy,-0.6,1.0); airView.idle=0; }
function enterAircraft(c){
  aviation.enter(c); state.flying=true; climbing=null;
  playerCollider.setEnabled(false); hero.group.visible=false;
  airView.yaw=0; airView.pitch=0; airView.idle=9; state.gearPress=false;
}
function exitAircraft(){
  const p=aviation.exit(); if(!p) return;
  state.flying=false; state.crashT=0;
  playerCollider.setEnabled(true);
  playerBody.setTranslation({x:p.x,y:p.y+0.95+0.05,z:p.z},true);
  hero.group.position.set(p.x,p.y,p.z); hero.group.visible=true; hero.group.rotation.set(0,Math.atan2(p.x-camera.position.x,p.z-camera.position.z),0);
  state.camYaw=Math.atan2(camera.position.x-p.x,camera.position.z-p.z); vy=0; grounded=false;
}
function toggleVehicle(){
  if(!hero||climbing) return;
  if(state.flying){
    if(aviation.canExit()) exitAircraft(); else state.airToast=2;
    return;
  }
  if(trains&&trainAction()) return;
  const p=hero.group.position;
  if(!state.inVehicle&&aviation){ const c=aviation.nearest(p.x,p.y,p.z); if(c){ enterAircraft(c); return; } }
  if(!state.inVehicle){
    const c=carBody.translation(), sc=scooterBody?scooterBody.translation():null;
    const dCar=Math.hypot(p.x-c.x,p.z-c.z);
    const dSco=sc?Math.hypot(p.x-sc.x,p.z-sc.z):1e9;
    if(Math.min(dCar,dSco)>4.2) return;
    state.inVehicle=true; chase.reset();
    hero.setState('enterVehicle');
    if(dSco<dCar){
      state.vehicleKind='scooter'; hero.group.visible=true; // seated, ride pose
    }else{
      state.vehicleKind='car';
      if(carVisual.doors[0]&&carVisual.doors[0].parent===carVisual.group){
        carVisual.doors[0].rotation.y=-0.7;
        setTimeout(()=>carVisual.doors[0].rotation.y=0,650);
      }
      setTimeout(()=>{ if(state.inVehicle&&state.vehicleKind==='car') hero.group.visible=false; },380);
    }
  }else{
    const body=state.vehicleKind==='scooter'?scooterBody:carBody;
    const visual=state.vehicleKind==='scooter'?scooterVisual:carVisual;
    const c=body.translation();
    state.inVehicle=false; state.vehicleKind=null; hero.group.visible=true;
    // on-foot camera carries on from where the driving camera was
    state.camYaw=Math.atan2(camera.position.x-c.x,camera.position.z-c.z);
    const side=new THREE.Vector3(-2.2,0,0).applyQuaternion(visual.group.quaternion);
    const nx=c.x+side.x, nz=c.z+side.z;
    playerBody.setTranslation({x:nx,y:1.0,z:nz},true);
    hero.group.position.set(nx,0,nz);
  }
}
function updateHUD(){
  $('money').textContent=moneyLine(state.money);
  const stars=$('stars'), ws=wantedStyle(state.wanted);
  stars.textContent=ws.text; stars.style.opacity=ws.opacity; stars.style.color=ws.color;
  $('weapon').textContent='武器：'+state.weapons[state.weapon]+'（1/2/3 切換）';
}
// tyre surface under the player car: asphalt on a drivable road, paving
// elsewhere (sidewalks, plazas). Grass / sand need ground-cover data per
// point, which the chunks don't carry yet. Re-checked every 0.25 s.
let surfCache={t:-1,s:'asphalt'};
function surfaceForCar(x,z){
  const now=performance.now();
  if(now-surfCache.t<250) return surfCache.s;
  const net=getNetwork(); let s='asphalt';
  if(net){ const n=net.nearest(x,z,r=>r.drivable,30); s=n.road&&n.dist<=n.road.w/2+0.5?'asphalt':'paving'; }
  surfCache={t:now,s}; return s;
}
function nearestRoad(x,z){
  const net=getNetwork();
  if(!net) return {road:null,dist:1e9};
  const n=net.nearest(x,z,r=>r.name&&r.drivable&&!r.bridge,400);
  return {road:n.road,dist:n.dist};
}
function updateLandmarks(x,z){
  const lat=ORIGIN.lat - z/110574, lon=ORIGIN.lon + x/(111320*Math.cos(ORIGIN.lat*Math.PI/180));
  $('landmarks').innerHTML=LANDMARKS.map(([name,la,lo])=>{
    const km=Math.hypot((lo-lon)*111.32*Math.cos(ORIGIN.lat*Math.PI/180),(la-lat)*110.574);
    return landmarkLine(name,km);
  }).join('<br>');
  // no district data in the map files, so only the road name (the old text
  // always said 台北市大安區, even at 台北車站)
  const nr=nearestRoad(x,z), net=getNetwork(), b=net&&net.bounds;
  const outside=b&&(x<b.minX-50||x>b.maxX+50||z<b.minZ-50||z>b.maxZ+50);
  let txt = outside ? '地圖資料範圍外（只有平地，沒有街道和建築）'
    : !nr.road||!nr.road.name ? '台北市'
    : nr.dist<=nr.road.w/2 ? nr.road.name
    : '最近 '+nr.road.name+' '+Math.round(nr.dist)+' m';
  if(bigMap&&bigMap.waypoint){
    const d=bigMap.route?bigMap.route.metres:Math.hypot(bigMap.waypoint.x-x,bigMap.waypoint.z-z);
    txt+='・導航點 '+(d>=1000?(d/1000).toFixed(1)+' km':Math.round(d)+' m');
  }
  $('location').textContent=txt;
}
// Minimap: the whole OSM street network is drawn once into an offscreen
// canvas (MM_PX px per metre); each frame only blits it rotated.
const MM_PX=0.75;
let minimapCanvas=null, minimapOrigin=null;
function buildMinimap(){
  const net=getNetwork(); if(!net) return;
  const b=net.bounds, pad=60;
  const minX=b.minX-pad, minZ=b.minZ-pad;
  const W=Math.ceil((b.maxX-minX+pad)*MM_PX), H=Math.ceil((b.maxZ-minZ+pad)*MM_PX);
  const cv=document.createElement('canvas'); cv.width=W; cv.height=H;
  const g=cv.getContext('2d');
  g.fillStyle='#3a3d40'; g.fillRect(0,0,W,H);
  g.lineCap='round'; g.lineJoin='round';
  const order=r=>r.bridge?3:r.main?2:r.drivable?1:0;
  const roads=[...net.roads].sort((a,b)=>order(a)-order(b));
  const stroke=(r,width,color)=>{
    g.strokeStyle=color; g.lineWidth=width; g.beginPath();
    r.pts.forEach((p,i)=>{ const X=(p[0]-minX)*MM_PX, Y=(p[1]-minZ)*MM_PX; i?g.lineTo(X,Y):g.moveTo(X,Y); });
    g.stroke();
  };
  for(const r of roads){
    if(!r.drivable){ stroke(r,Math.max(1,1.6*MM_PX),'#5c6064'); continue; }
    const w=Math.max(1.5,(r.w+2*r.sw)*MM_PX);
    stroke(r,w+1.5,'#22262a');
    stroke(r,w,r.bridge?'#8d8a7a':r.main?'#e2e0d8':'#a9adb0');
  }
  minimapCanvas=cv; minimapOrigin={minX,minZ};
}
// MRT on the maps: the tracks the trains run on (line colours), stations,
// exits. Drawn once into the minimap canvas, and handed to the M map.
function metroMapInfo(data,tr){
  const tracks=[];
  for(const t of tr.lines.tracks){
    if(t.dir!==1) continue;                       // one line per route is enough at map scale
    // from just before the first station to just after the last (the tunnel
    // beyond, where trains come from and go, is left off the map)
    const n=t.X.length-1, a=Math.max(0,Math.floor(t.stops[0].s-120)), b=Math.min(n,Math.ceil(t.stops[t.stops.length-1].s+120));
    const pts=[]; for(let i=a;i<b;i+=8) pts.push([t.X[i],t.Z[i]]);
    pts.push([t.X[b],t.Z[b]]);
    tracks.push({line:t.line,pts});
  }
  return { lines:METRO.lines, tracks,
    stations:data.stations.map(s=>({name:s.name,c:s.c,lines:s.lines.filter(l=>METRO.lines[l])})),
    exits:data.exits.map(e=>({ref:e.ref,c:(e.kiosk||e).c||e.top})) };
}
function addMetroToMinimap(info){
  if(!minimapCanvas) return;
  const g=minimapCanvas.getContext('2d'), P=([x,z])=>[(x-minimapOrigin.minX)*MM_PX,(z-minimapOrigin.minZ)*MM_PX];
  const hex=c=>'#'+c.toString(16).padStart(6,'0');
  g.lineCap='round'; g.lineJoin='round';
  for(const pass of [0,1]) for(const t of info.tracks){
    g.strokeStyle=pass?hex(info.lines[t.line].color):'#15181b'; g.lineWidth=(pass?7:11)*MM_PX;
    g.beginPath(); t.pts.forEach((p,i)=>{ const [X,Y]=P(p); i?g.lineTo(X,Y):g.moveTo(X,Y); }); g.stroke();
  }
  for(const e of info.exits){ const [X,Y]=P(e.c); g.fillStyle='#1b6e3a'; g.strokeStyle='#fff'; g.lineWidth=2; g.fillRect(X-5,Y-5,10,10); g.strokeRect(X-5,Y-5,10,10); }
  for(const st of info.stations){
    const [X,Y]=P(st.c), r=16*MM_PX;
    g.fillStyle='#fff'; g.beginPath(); g.arc(X,Y,r,0,7); g.fill();
    st.lines.forEach((l,i)=>{ g.strokeStyle=hex(info.lines[l].color); g.lineWidth=4; g.beginPath(); g.arc(X,Y,r+2+i*4,0,7); g.stroke(); });
  }
}
function drawMinimap(x,z,yaw){
  const cv=$('minimap'), g=cv.getContext('2d'), S=cv.width;
  // flying: the radar zooms out with height and speed
  const fa=state.flying&&aviation.flying.a, scale=S/(fa?900+Math.min(2600,Math.max(0,fa.p.y)*4+fa.speed*5):900);
  g.clearRect(0,0,S,S);
  g.save(); g.translate(S/2,S/2); g.rotate(yaw);
  g.fillStyle='#2b2e31'; g.fillRect(-S,-S,S*2,S*2);
  if(minimapCanvas){
    const k=scale/MM_PX;
    g.drawImage(minimapCanvas,(minimapOrigin.minX-x)*scale,(minimapOrigin.minZ-z)*scale,
      minimapCanvas.width*k,minimapCanvas.height*k);
  }
  if(aviation) drawAirport(g,aviation.mapInfo,(px,pz)=>[(px-x)*scale,(pz-z)*scale],scale,{...aviation.live(),upright:yaw});
  g.fillStyle='#ffd83d';
  g.beginPath(); g.arc((0-x)*scale,(1.5-z)*scale,6,0,7); g.fill();
  if(bigMap&&bigMap.route){
    g.strokeStyle='#c84cff'; g.lineWidth=6; g.lineJoin='round'; g.lineCap='round'; g.beginPath();
    bigMap.route.path.forEach(([px,pz],i)=>{ const X=(px-x)*scale, Y=(pz-z)*scale; i?g.lineTo(X,Y):g.moveTo(X,Y); });
    g.stroke();
  }
  if(bigMap&&bigMap.waypoint){
    // waypoint marker, pinned to the rim when it is off the minimap
    let X=(bigMap.waypoint.x-x)*scale, Y=(bigMap.waypoint.z-z)*scale; const R=S/2-14, L=Math.hypot(X,Y);
    if(L>R){ X*=R/L; Y*=R/L; }
    g.fillStyle='#c84cff'; g.strokeStyle='#fff'; g.lineWidth=3;
    g.beginPath(); g.arc(X,Y,11,0,7); g.fill(); g.stroke();
  }
  g.restore();
  g.fillStyle='#fff'; g.strokeStyle='#000';
  g.beginPath(); g.moveTo(S/2,S/2-13); g.lineTo(S/2-8,S/2+10); g.lineTo(S/2+8,S/2+10);
  g.closePath(); g.fill(); g.stroke();
  g.fillStyle='#fff'; g.font='bold 22px sans-serif'; g.fillText('N',S/2-8,28);
}
function applyQuality(q){
  state.quality=q;
  const dpr=q==='high'?Math.min(devicePixelRatio,2):q==='medium'?1.25:1;
  renderer.setPixelRatio(dpr);
  renderer.shadowMap.enabled=q!=='low';
  sun.castShadow=q!=='low';
  const shadowSize=q==='high'?2048:1024;
  if(sun.shadow.mapSize.x!==shadowSize){
    sun.shadow.mapSize.set(shadowSize,shadowSize);
    if(sun.shadow.map){ sun.shadow.map.dispose(); sun.shadow.map=null; }
  }
  if(streamer) streamer.setQuality(q);       // stream radii + detail density
  if(terrain) terrain.setQuality(q);         // hill forest radius
  if(traffic) traffic.cars.forEach((c,i)=>{  // low: half the traffic drawn
    c.v.group.visible=q!=='low'||i%2===0; });
  if(q==='low'){ state.postfx=false; $('postfx').checked=false; }
  scene.traverse(o=>{ if(o.material) o.material.needsUpdate=true; });
}

function registerOccluder(group){
  const mats=[];
  group.traverse(o=>{ if(o.isMesh&&o.material){ o.material=o.material.clone();
    mats.push({m:o.material,opacity:o.material.opacity??1,transparent:o.material.transparent}); }});
  occluders.push({group,mats,faded:false});
}
const _raycaster=new THREE.Raycaster();
function updateOccluderFade(target){
  const dir=target.clone().sub(camera.position); const len=dir.length(); dir.normalize();
  _raycaster.set(camera.position,dir); _raycaster.far=Math.max(0.1,len-0.6);
  const hits=_raycaster.intersectObjects(occluders.map(o=>o.group),true);
  const hitGroups=new Set();
  for(const h of hits){ let o=h.object; while(o&&!occluders.some(x=>x.group===o)) o=o.parent;
    if(o) hitGroups.add(o); }
  for(const oc of occluders){
    const shouldFade=hitGroups.has(oc.group);
    if(shouldFade===oc.faded) continue;
    oc.faded=shouldFade;
    for(const e of oc.mats){
      e.m.transparent=shouldFade?true:e.transparent;
      e.m.opacity=shouldFade?0.3:e.opacity;
      e.m.depthWrite=!shouldFade;
      e.m.needsUpdate=true;
    }
  }
}
async function init(){
  await RAPIER.init();
  const hdriReady=loadHDRIs();
  try{ await loadNetwork(); }catch(e){ console.warn('street network unavailable:',e); }
  buildMinimap();
  if(getNetwork()){ roadGraph=new RoadGraph(getNetwork()); }
  bigMap=new BigMap({getNetwork,landmarks:LANDMARKS,project:projectLL});
  const base=buildBase(scene);
  lampHeads=base.lampHeads; trafficLights=base.trafficLights; lampGlow=base.lampGlow;
  world=new RAPIER.World({x:0,y:-9.81,z:0});
  world.timestep=1/60;
  // ground collider follows the player (src/physics/worldGround.js); the old
  // fixed ±1200 m box let the car fall out of the world past 1.2 km
  ground=createFollowGround(RAPIER,world); baseGround=base.ground;
  // hills outside the street data (src/terrain.js): drawn mesh + heightfield
  setFlatArea(getNetwork()&&getNetwork().bounds);
  await loadDem();
  terrain=new Terrain(scene,RAPIER,world);
  for(const c of base.colliders){ const e=c.trimesh?addColliderTrimesh(c):addColliderBox(c); if(c.ground) groundHandles.add(e.collider.handle); }
  groundHandles.add(ground.body.collider(0).handle);
  streamer=new CityStreamer(scene,{onColliders:setChunkColliders});
  // MRT stations under the street (src/metro.js, data from tools/build-metro.mjs)
  const metroData=await loadMetro();
  if(metroData){
    metro=new Metro(metroData); metro.build(); metro.addTo(scene); metro.addColliders(RAPIER,world);
    streamer.keepClear=(x,z,r)=>metro.blocked(x,z,r);
    for(const m of [...Object.values(streamer.surfMats),streamer.markMat,streamer.surfFarMat,base.ground.material]) punchHoles(m);
    metro.setHoles();
    trains=new Trains(metro,metroData); trains.addTo(scene);
    const mi=metroMapInfo(metroData,trains); addMetroToMinimap(mi); if(bigMap) bigMap.setMetro(mi);
  }
  // Songshan airport, airliners, the player's helicopters and fighter (src/aviationGame.js)
  aviation=new Aviation(scene,RAPIER,world);
  { const pad=AIRPORT.cityPad, kc=streamer.keepClear;   // no trees or props on the city helipad
    streamer.keepClear=(x,z,r)=>Math.hypot(x-pad.x,z-pad.z)<16+r||(kc?kc(x,z,r):false); }
  if(bigMap) bigMap.setAirport(aviation.mapInfo,()=>aviation.live());
  try{ await streamer.loadIndex(); }
  catch(e){ console.warn('OSM chunk index unavailable:',e); }
  // spawn on the north sidewalk of 忠孝東路三段, east of the NTUT gate
  const SPAWN={x:7,z:7};
  await streamer.update(SPAWN.x,SPAWN.z);
  hero=buildCharacter(HERO_STYLE);
  hero.group.position.set(SPAWN.x,0.15,SPAWN.z); scene.add(hero.group);
  state.startPos=hero.group.position.clone();
  playerBody=world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(SPAWN.x,1.1,SPAWN.z));
  playerCollider=world.createCollider(RAPIER.ColliderDesc.capsule(0.55,0.34).setFriction(0.6),playerBody);
  charController=world.createCharacterController(0.02);
  charController.setSlideEnabled(true);
  charController.setMaxSlopeClimbAngle(45*Math.PI/180);
  charController.setMinSlopeSlideAngle(50*Math.PI/180);
  charController.enableAutostep(0.4,0.25,true);
  charController.enableSnapToGround(0.45);
  // player car: Kenney Car Kit GLB (CC0). The procedural box car is only
  // a fallback if the model cannot load.
  let car=null;
  try{ car=await loadDrivableCar('sedan.glb'); }
  catch(e){ console.warn('Kenney drivable car failed to load, using procedural fallback car:',e); }
  // player car physics: src/vehicle/carPhysics.js with the 國民轎車 entry of
  // src/config/handling.js; Rapier only carries the chassis body.
  let geom;
  if(car){
    carVisual=car; geom=car.geom;
  }else{
    carVisual=buildCar({type:'sedan',color:0x8a1f2d});
    geom={ wheelRadius:0.34, wheels:[[0.82,1.45],[-0.82,1.45],[0.82,-1.45],[-0.82,-1.45]].map(([x,z])=>({x,y:0.34,z})),
      chassis:{hx:0.88,hz:2.25,y0:0.3,y1:1.2} };
  }
  carVisual.wheelRadius=geom.wheelRadius;
  scene.add(carVisual.group);
  ({body:carBody,phys:carPhys}=createCar(RAPIER,world,geom,HANDLING.sedan,{x:14,y:0,z:12.8,yaw:-1.724}));
  carVisual.yOffset=carPhys.yc;
  carPhys.surfaceAt=surfaceForCar;
  carDamage=new VehicleDamage(scene,carVisual);
  // rideable sport scooter beside the NTUT gate (2-wheel Rapier vehicle)
  scooterVisual=buildScooter({color:0xc23a2a,sport:true});
  scene.add(scooterVisual.group);
  scooterBody=world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(11,0.9,7.4).setLinearDamping(0.12).setAngularDamping(0.7)
    .setCanSleep(false).lockRotations(false,true,false));
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.3,0.42,0.95).setDensity(90).setFriction(0.55),scooterBody);
  scooterController=world.createVehicleController(scooterBody);
  for(const pz of [0.72,-0.72]){
    scooterController.addWheel({x:0,y:-0.05,z:pz},{x:0,y:-1,z:0},{x:1,y:0,z:0},0.3,0.32);
    const i=scooterController.numWheels()-1;
    scooterController.setWheelSuspensionStiffness(i,26);
    scooterController.setWheelSuspensionCompression(i,2.2);
    scooterController.setWheelSuspensionRelaxation(i,3.0);
    scooterController.setWheelMaxSuspensionTravel(i,0.24);
    scooterController.setWheelFrictionSlip(i,2.8);
  }
  const spots=curbSpots(SPAWN.x,SPAWN.z,220,16).filter(p=>Math.hypot(p.x-14,p.z-11.8)>9);
  const pick=[]; for(const p of spots){ if(pick.every(q=>Math.hypot(q.x-p.x,q.z-p.z)>14)) pick.push(p); if(pick.length>=16) break; }
  spawnParked(pick.filter(p=>!(metro&&metro.blocked(p.x,p.z,2.5))).slice(0,8)); spawnNPCs(); buildDebug(); setupPost();
  for(const v of parked) registerOccluder(v.group);
  for(const n of npcs) registerOccluder(n.c.group);
  traffic=new Traffic(scene,14,SPAWN,{keepClear:metro?(x,z,r)=>metro.blocked(x,z,r):null});
  trafficLights=traffic.lights;
  window.__hdriReady=hdriReady;
  window.__assetsReady=loadKenneyCars(scene,pick.slice(8,16)).then(n=>{ state.kenneyCars=n; });
  $('postfx').addEventListener('change',e=>state.postfx=e.target.checked);
  $('timeSlider').addEventListener('input',e=>state.hour=parseFloat(e.target.value));
  $('closeSettings').addEventListener('click',()=>$('settings').style.display='none');
  $('showTutorial').addEventListener('click',()=>{
    $('tutorial').style.opacity=1; state.tutorialDone=false;
    state.tutorialShownAt=performance.now(); state.startPos=hero.group.position.clone(); });
  $('quality').addEventListener('change',e=>applyQuality(e.target.value));
  const repairBtn=$('repairCar');
  if(repairBtn) repairBtn.addEventListener('click',()=>{
    const cost=Math.round((100-carDamage.health)*4);
    if(state.money>=cost){ state.money-=cost; carDamage.repair(); state.carFlooded=false; updateHUD(); }
  });
  updateHUD(); applyTimecycle();
  $('loading').style.display='none';
  const shotName=params.get('shot');
  if(shotName){ await renderShot(shotName); return; }
  window.__game={state,hero,playerBody,world,RAPIER,metro,trains,bigMap,aviation,groundHandles,playerCollider,charController,carBody,carPhys,chase,carDamage,scooterBody,scooterController,renderer,scene,camera,
    streamer,traffic,WORLD_SCALE,ready:true,
    stats:()=>streamer?streamer.stats:null};
  window.__ready=true;
  requestAnimationFrame(loop);
}

// ---- screenshot mode (?shot=<preset>) -------------------------------------
// Used by tools/screenshots.mjs: places camera + player car at a fixed spot,
// waits for every chunk/asset to finish loading, renders exactly ONE frame
// and never starts the game loop, then sets window.__shotReady.
// Positions come from OSM (network.json): car = a lane of the real road.
const SHOTS={
  'ntut-gate':          {cam:[26,5,22],      look:[0,3,1.5],      car:[14,12.8,-1.724]},
  'zhongxiao-xinsheng': {cam:[-200,9,12],    look:[-250,1,-17],   car:[-225.4,-5.5,1.397]},
  'xinsheng-viaduct':   {cam:[-485,2.2,-250],look:[-515,9,-330],  car:[-490.5,-277.4,2.875]},
  'huashan':            {cam:[-548,7,-158],  look:[-620,3,-240],  car:[-568.9,-161.5,-1.318]},
  'bade':               {cam:[-130,6,-290],  look:[-20,2,-360],   car:[-100,-319,2.053]},
};
const waitMs=ms=>new Promise(r=>setTimeout(r,ms));
async function renderShot(name){
  const num=k=>(params.get(k)||'').split(',').map(Number);
  const p=name==='custom'?{cam:num('cam'),look:num('look'),car:params.get('car')?num('car'):[...num('look').filter((_,i)=>i!==1),0]}:SHOTS[name];
  if(!p){ console.error('unknown shot',name,Object.keys(SHOTS)); window.__shotError='unknown shot'; return; }
  state.hour=parseFloat(params.get('time') ?? '12'); state.timeSpeed=0;
  $('tutorial').style.opacity=0;
  const [cx,cy,cz]=p.cam, [lx,ly,lz]=p.look, [vx,vz,vry]=p.car;
  // player + car beside the camera target, so the minimap/location follow it
  carBody.setTranslation({x:vx,y:carPhys.yc+0.05,z:vz},true);
  carBody.setRotation({x:0,y:Math.sin(vry/2),z:0,w:Math.cos(vry/2)},true);
  playerBody.setTranslation({x:vx+2.5,y:0.95,z:vz+2.5},true);
  hero.group.position.set(vx+2.5,0,vz+2.5);
  // stream until nothing is loading (all chunks around the camera ready)
  let quiet=0;
  for(let i=0;i<600&&quiet<4;i++){
    await streamer.update(cx,cz);
    await waitMs(150);
    quiet=streamer.loading.size===0?quiet+1:0;
  }
  if(window.__assetsReady) await window.__assetsReady.catch(()=>{});
  if(window.__hdriReady) await window.__hdriReady;
  // let the car settle on its suspension (physics only, no rendering)
  if(ground) ground.follow(cx,cz,baseGround);   // the drawn base ground under the camera
  for(let i=0;i<90;i++){ carPhys.step(world.timestep,CAR_IDLE); world.step(); }
  const ct=carBody.translation(), cr=carBody.rotation();
  carVisual.group.position.set(ct.x,ct.y-carVisual.yOffset,ct.z);
  carVisual.group.quaternion.set(cr.x,cr.y,cr.z,cr.w);
  camera.position.set(cx,cy,cz); camera.lookAt(lx,ly,lz);
  if(terrain) terrain.update(cx,cz,camera);
  sky.position.copy(camera.position);
  hero.group.position.set(vx+2.5,0,vz+2.5);
  // &climb=<0..1>: the walker beside the car, climbing onto its roof with the
  // game's own code (src/climb.js), stopped that far through the move
  if(params.has('climb')){
    const rx=Math.cos(vry), rz=-Math.sin(vry), off=carPhys.geom?.chassis?.hx??0.86;
    const px=ct.x+rx*(off+0.84), pz=ct.z+rz*(off+0.84);
    playerBody.setTranslation({x:px,y:0.95+(terrain?0:0),z:pz},true); world.step();
    const ledge=findLedge(world,RAPIER,playerCollider,playerBody.translation(),{x:-rx,z:-rz});
    hero.group.rotation.y=Math.atan2(-rx,-rz);
    hero.group.position.set(px,0,pz);
    console.log('shot climb ledge',ledge&&ledge.kind,ledge&&ledge.top.toFixed(2));
    if(ledge){
      const c=startClimb(ledge,playerBody.translation(),{x:-rx,z:-rz}), stop=parseFloat(params.get('climb'))*(c.reach+c.pull+c.over);
      let after=0;
      for(let i=0;i<600;i++){
        const r=c.t>=c.reach+c.pull+c.over?{pos:playerBody.translation(),done:true}:climbStep(c,1/60);
        playerBody.setNextKinematicTranslation(r.pos); world.step();
        hero.group.position.set(r.pos.x,r.pos.y-0.95,r.pos.z);
        hero.animate(1/60,0,true,false,r.done?{}:{state:'climb',climbPhase:r.phase,climbP:r.p});
        if(r.done&&++after>40) break;
        if(!r.done&&c.t>=stop) break;
      }
    }
  }
  // &walker=x,y,z[,yaw]: the walker standing there (feet height y), e.g. in a station
  let wpos=null;
  if(params.has('walker')){
    const [wx,wy,wz,wr]=num('walker'); wpos=[wx,wy,wz];
    playerBody.setTranslation({x:wx,y:wy+0.95,z:wz},true); world.step();
    hero.group.position.set(wx,wy,wz); hero.group.rotation.y=wr||0;
    for(let i=0;i<10;i++) hero.animate(1/60,0,true,false,{});
  }
  // &trainT=<s>: run the trains that long first; &waitTrain: until a train
  // stands with open doors at the walker; &ride=<s>: get on it and ride that
  // long (camera from the riding camera, &rideYaw / &ridePitch relative to the car)
  let rideLabel=null;
  if(trains){
    if(params.has('trainT')) for(let i=0,n=Math.round(parseFloat(params.get('trainT'))/0.1);i<n;i++) trains.lines.update(0.1);
    if(params.has('waitTrain')&&wpos) for(let i=0;i<6000&&!trains.boardable(...wpos);i++) trains.lines.update(0.1);
    if(params.has('ride')&&wpos){
      const d=trains.boardable(...wpos);
      if(d){
        trains.board(d); state.onTrain=true;
        for(let i=0,n=Math.round(parseFloat(params.get('ride'))/0.1);i<n;i++) trains.lines.update(0.1);
        if(params.has('rideX')) trains.ride.x=parseFloat(params.get('rideX'));
        if(params.has('rideZ')) trains.ride.zt+=parseFloat(params.get('rideZ'));
        const p=trains.pose(); hero.group.position.set(p.x,p.y,p.z); hero.group.rotation.y=p.carYaw+parseFloat(params.get('heroYaw')||'0');
        for(let i=0;i<10;i++) hero.animate(1/60,0,true,false,{});
        trains.update(0,-20);
        trains.camera(camera,1,p.carYaw+parseFloat(params.get('rideYaw')||'3.14159'),parseFloat(params.get('ridePitch')||'0.1'),3.2);
        rideLabel=trains.label();
        console.log('shot ride',rideLabel,'train s',trains.ride.train.s.toFixed(1),'v',trains.ride.train.v.toFixed(1));
      }else console.log('shot ride: no open door at the walker');
    }
    trains.update(0,camera.position.y);
  }
  // &airT=<s>: run the airliners that long; &craft=i,x,y,z,yaw[,gear]: put
  // player aircraft i there in flight (rotor / engine running)
  if(aviation){
    if(params.has('airT')) for(let i=0,n=Math.round(parseFloat(params.get('airT'))/0.1);i<n;i++) aviation.airliners.update(0.1);
    if(params.has('craft')){ const [i,x,y,z,yaw,gear]=num('craft'), a=aviation.craft[i].a;
      a.p.set(x,y,z); a.q.setFromAxisAngle(new THREE.Vector3(0,1,0),yaw); a.rpm=1; a.engine=true; a.throttle=1; a.gear=isNaN(gear)?1:gear; }
    for(const c of aviation.craft) aviation.sync(c,0.013);
  }
  applyTimecycle();
  if(metro){ metro.update(camera.position.x,camera.position.z); applyUnderground(camera.position.y<-0.4, rideLabel?{label:rideLabel}:wpos?metro.where(...wpos):null);
    if(trains) trains.fog(scene,camera.position.y); }
  updateLandmarks(ct.x,ct.z);
  const yaw=Math.atan2(cx-lx,cz-lz);
  drawMinimap(ct.x,ct.z,yaw);
  await waitMs(300); // texture uploads / GLB decode
  if(state.postfx&&composer) composer.render(); else renderer.render(scene,camera);
  window.__shotScene=scene; window.__shotReady=true;
  console.log('shot ready',name,'draw calls',renderer.info.render.calls);
}

let last=performance.now(), vy=0, grounded=true, fpsAcc=0,fpsN=0,fpsT=0;
let steer=0, wheelSpin=0, streamT=0;
let prevVel=new THREE.Vector3();
function loop(now){
  requestAnimationFrame(loop);
  const dt=Math.min(0.05,(now-last)/1000); last=now;
  // window.__simK (test only): extra simulation steps per drawn frame, so a slow
  // software-rendered browser can play real-key scenarios at game speed
  const k=Math.min(60,Math.max(1,window.__simK|0));
  for(let i=1;i<k;i++) frame(now,dt,false);
  frame(now,dt,true);
}
function frame(now,dt,draw){
  fpsAcc+=dt; fpsN++; fpsT+=dt;
  if(fpsT>0.5){ state.fps=Math.round(fpsN/fpsAcc); fpsAcc=0;fpsN=0;fpsT=0; }
  state.hour=(state.hour+dt*state.timeSpeed)%24;
  const activeVisual=state.vehicleKind==='scooter'?scooterVisual:carVisual;
  const focus=state.inVehicle?activeVisual.group.position:hero.group.position;
  const headFwd=new THREE.Vector3(0,0,1).applyQuaternion(state.inVehicle?activeVisual.group.quaternion:hero.group.quaternion);
  const heading=Math.atan2(headFwd.x,headFwd.z);
  // waypoint + GPS route (src/gps.js), refreshed once a second
  if(bigMap&&bigMap.waypoint){
    const wp=bigMap.waypoint;
    if(Math.hypot(wp.x-focus.x,wp.z-focus.z)<15){ bigMap.waypoint=null; bigMap.route=null; state.wpToast=2.5; }
    else if(roadGraph&&(!bigMap.route||(routeT+=dt)>1)){ routeT=0; bigMap.route=roadGraph.route(focus.x,focus.z,wp.x,wp.z); }
  }
  if(bigMap&&bigMap.open){ bigMap.draw(focus,heading); return; }  // paused while the map is open
  let speed=0;
  if(trains) trains.update(dt,camera.position.y);
  if(state.onTrain&&trains&&trains.ride){
    // in the train: walk along the aisle, the view turns with the train
    const f=(keys.has('KeyW')?1:0)-(keys.has('KeyS')?1:0), s=(keys.has('KeyD')?1:0)-(keys.has('KeyA')?1:0);
    const sin=Math.sin(state.camYaw), cos=Math.cos(state.camYaw);
    let mx=(-sin*f+cos*s), mz=(-cos*f-sin*s); const ml=Math.hypot(mx,mz)||1;
    if(f||s){ mx=mx/ml*TRAIN.walk; mz=mz/ml*TRAIN.walk; } else { mx=0; mz=0; }
    speed=Math.hypot(mx,mz);
    const p=trains.walk(dt,mx,mz), turn=wrapAngle(p.carYaw-state.trainYaw);
    state.camYaw+=turn; state.trainYaw=p.carYaw;
    if(speed>0.1) state.trainHeroRel=Math.atan2(mx,mz)-p.carYaw;
    playerBody.setNextKinematicTranslation({x:p.x,y:p.y+0.95,z:p.z});
    hero.group.position.set(p.x,p.y,p.z); hero.group.rotation.y=p.carYaw+state.trainHeroRel;
    hero.animate(dt,speed,true,false,{});
    state.underground=true;
  } else if(state.flying){
    // flying: src/flight.js through src/aviationGame.js (stepped below)
    speed=aviation.flying.a.speed;
  } else if(!state.inVehicle){
    const sprint=keys.has('ShiftLeft')||keys.has('ShiftRight');
    // swimming in a pond: slower, no jump, body sinks to the shoulders
    const pb=playerBody.translation();
    const swimming=!!swimWaterAt(pb.x,pb.z,streamer?streamer.waterBodies:[]);
    state.swimming=swimming;
    const sp=swimming?(sprint?3.0:1.8):sprint?7.2:3.6;
    const f=(keys.has('KeyW')?1:0)-(keys.has('KeyS')?1:0);
    const s=(keys.has('KeyD')?1:0)-(keys.has('KeyA')?1:0);
    const sin=Math.sin(state.camYaw), cos=Math.cos(state.camYaw);
    let mx=(-sin*f+cos*s), mz=(-cos*f-sin*s);
    const ml=Math.hypot(mx,mz)||1; if(f||s){ mx=mx/ml*sp; mz=mz/ml*sp; } else { mx=0;mz=0; }
    speed=Math.hypot(mx,mz);
    // Space: climb or vault what is in front (src/climb.js), else jump
    const spaceNow=keys.has('Space'), spacePress=spaceNow&&!spaceWas; spaceWas=spaceNow;
    // in an MRT kiosk or underground the street ground is left out of the
    // walker's moves (the station floors carry it), see src/metro.js
    const pt0=playerBody.translation();
    const underground=!!(metro&&metro.walkerMode(pt0.x,pt0.y-0.95,pt0.z));
    state.underground=underground;
    const walkFilter=underground?(c=>!groundHandles.has(c.handle)&&!(terrain&&terrain.collider&&c.handle===terrain.collider.handle)):undefined;
    if(!climbing&&grounded&&!swimming&&!underground&&spacePress){
      const ry=speed>0.1?Math.atan2(mx,mz):hero.group.rotation.y;
      const ledge=findLedge(world,RAPIER,playerCollider,playerBody.translation(),{x:Math.sin(ry),z:Math.cos(ry)});
      if(ledge){ climbing=startClimb(ledge,playerBody.translation(),{x:Math.sin(ry),z:Math.cos(ry)}); hero.group.rotation.y=ry; }
    }
    if(climbing){
      const r=climbStep(climbing,dt);
      playerBody.setNextKinematicTranslation(r.pos);
      hero.group.position.set(r.pos.x,r.pos.y-0.95,r.pos.z);
      hero.animate(dt,0,true,false,{state:'climb',climbPhase:r.phase,climbP:r.p});
      if(r.done){ climbing=null; grounded=true; vy=0; }
      speed=0;
    }else{
    if(grounded&&!swimming&&spacePress){ vy=5.4; grounded=false; }
    vy-=9.81*dt; if(grounded&&vy<0) vy=-1.2;
    const desired={x:mx*dt,y:vy*dt,z:mz*dt};
    charController.computeColliderMovement(playerCollider,desired,undefined,undefined,walkFilter);
    const mv=charController.computedMovement();
    const t=playerBody.translation();
    const nt={x:t.x+mv.x,y:underground?t.y+mv.y:Math.max(0.95,t.y+mv.y),z:t.z+mv.z};
    playerBody.setNextKinematicTranslation(nt);
    const wasGrounded=grounded, fallVy=vy;
    grounded=charController.computedGrounded()||(!underground&&nt.y<=0.96);
    if(grounded&&!wasGrounded&&fallVy<-2.5) hero.setState('land');
    if(grounded&&vy<0) vy=0;
    hero.group.position.set(nt.x,nt.y-0.95-(swimming?1.25:0),nt.z);
    if(speed>0.1) hero.group.rotation.y=Math.atan2(mx,mz);
    hero.animate(dt,speed,grounded,state.weapon>0&&!swimming,{swimming});
    }
  } else {
    const isScooter=state.vehicleKind==='scooter';
    const enginePower=carDamage.health<=0?0:carDamage.health<30?0.45:1;
    if(isScooter){
      // scooter keeps the Rapier ray-cast vehicle until milestone S2
      const ctrl=scooterController;
      const fwd=(keys.has('KeyW')?1:0)-(keys.has('KeyS')?1:0);
      const steerTarget=((keys.has('KeyA')?1:0)-(keys.has('KeyD')?1:0))*0.42;
      steer+=(steerTarget-steer)*Math.min(1,dt*7);
      const engine=fwd>0?-950:fwd<0?950*0.58:0;
      for(let i=0;i<ctrl.numWheels();i++){
        ctrl.setWheelSteering(i,i===0?steer:0);
        ctrl.setWheelEngineForce(i,i===1?engine:0);
        ctrl.setWheelBrake(i,keys.has('Space')?55:(fwd===0?4:0));
      }
      ctrl.updateVehicle(dt);
      speed=Math.abs(ctrl.currentVehicleSpeed());
    }else{
      // driven into a pond: the engine floods and stops
      const cb=carBody.translation();
      if(swimWaterAt(cb.x,cb.z,streamer?streamer.waterBodies:[])){ state.carFlooded=true; carDamage.health=Math.max(0,carDamage.health-dt*4); }
      carPhys.enginePower=state.carFlooded?0:enginePower;
      carPhys.step(world.timestep,{
        throttle:keys.has('KeyW')?1:0, brake:keys.has('KeyS')?1:0,
        steer:(keys.has('KeyA')?1:0)-(keys.has('KeyD')?1:0), handbrake:keys.has('Space') });
      speed=Math.abs(carPhys.forwardSpeed);
    }
    if(speed>16&&state.wanted<1&&Math.random()<dt*0.05){ state.wanted=1; updateHUD(); }
    hero.group.position.copy(activeVisual.group.position);
    if(isScooter){
      hero.group.position.y+=0.52;
      hero.group.quaternion.copy(scooterVisual.group.quaternion);
      hero.animate(dt,speed,true,false,{riding:true});
    }
  }
  if(aviation){
    const k=c=>keys.has(c)?1:0, kind=state.flying?aviation.flying.kind:null;
    const input=kind==='heli'?{fwd:k('KeyW')-k('KeyS'),turn:k('KeyD')-k('KeyA'),up:k('Space')-Math.max(k('ShiftLeft'),k('ShiftRight'))}
      :kind==='jet'?{pitch:k('KeyW')-k('KeyS'),roll:k('KeyD')-k('KeyA'),thr:k('Space')-Math.max(k('ShiftLeft'),k('ShiftRight')),gear:!!state.gearPress}:{};
    state.gearPress=false;
    for(const ev of aviation.update(dt,input,focus))
      if(ev.craft===aviation.flying){ state.crashT=0; state.crashToast=3; }
    if(state.flying){
      const a=aviation.flying.a, o=aviation.flying.obj;
      hero.group.position.copy(o.position); hero.group.quaternion.copy(o.quaternion);
      // a wreck: out once it lies still (or after 6 s)
      if(a.crashed){ state.crashT=(state.crashT||0)+dt; if((aviation.canExit()&&state.crashT>1.5)||state.crashT>6) exitAircraft(); }
    }
  }
  if(!(state.inVehicle&&state.vehicleKind==='car')) carPhys.step(world.timestep,CAR_IDLE);
  if(ground) ground.follow(focus.x,focus.z,baseGround);
  // a parked car or scooter left more than 1.7 km behind (flying, riding the
  // MRT) has no ground under it; hold it still until the player comes back
  if(ground){ const gc=ground.center;
    for(const [b,k] of [[carBody,'car'],[scooterBody,'scooter']]){
      if(state.inVehicle&&state.vehicleKind===k) continue;
      const t=b.translation(), on=Math.abs(t.x-gc.x)<1700&&Math.abs(t.z-gc.z)<1700;
      if(b.isEnabled()!==on) b.setEnabled(on);
    } }
  if(terrain) terrain.update(focus.x,focus.z,camera);
  animateWater(now/1000);
  sky.position.copy(camera.position); // the 1.6 km sky sphere used to stay at the origin
  const velBefore=carBody.linvel();
  prevVel.set(velBefore.x,velBefore.y,velBefore.z);
  world.step();
  // fell out of the world anyway (gap in the colliders): back to the last
  // place it was resting, upright, same heading
  if(fallGuard.update(carBody,dt,()=>{ for(const w of carPhys.wheels) w.omega=0; prevVel.set(0,0,0); })) state.fellToast=2.5;
  if(fallGuard.update(scooterBody,dt)) state.fellToast=2.5;
  // impact damage from velocity delta (collision impulse proxy)
  const velAfter=carBody.linvel();
  const dvVec=new THREE.Vector3(velAfter.x-prevVel.x,0,velAfter.z-prevVel.z);
  const dv=dvVec.length();
  if(dv>1.6&&carDamage){
    const local=dvVec.clone().multiplyScalar(-1)
      .applyQuaternion(carVisual.group.quaternion.clone().invert());
    if(local.lengthSq()>0) local.normalize();
    const dmg=carDamage.applyImpact(dv,local);
    if(dmg>6&&state.inVehicle&&state.wanted<2){ state.wanted=Math.min(5,state.wanted+1); updateHUD(); }
  }
  if(carDamage) carDamage.update(dt);
  const ct=carBody.translation(), cr=carBody.rotation();
  carVisual.group.position.set(ct.x,ct.y-carVisual.yOffset,ct.z);
  carVisual.group.quaternion.set(cr.x,cr.y,cr.z,cr.w);
  // drawn wheels follow each physics wheel: steer, own spin, suspension travel
  carVisual.wheels.forEach((w,i)=>{ const pw=carPhys.wheels[i];
    w.rotation.y=i<2?carPhys.steerAngle:0; w.rotation.x=pw.spin;
    if(carVisual.wheelBaseY) w.position.y=carVisual.wheelBaseY[i]+((pw.contact?pw.x:0)-carPhys.restX)/KENNEY_SCALE; });
  carVisual.steering.rotation.z=-carPhys.steerAngle*2.2;
  if(scooterBody){
    const st=scooterBody.translation(), sr=scooterBody.rotation();
    scooterVisual.group.position.set(st.x,st.y-0.42,st.z);
    scooterVisual.group.quaternion.set(sr.x,sr.y,sr.z,sr.w);
    // lean into steering, scaled by speed (low speed stays upright, feet down)
    const sSpeed=Math.abs(scooterController.currentVehicleSpeed());
    const lean=state.vehicleKind==='scooter'
      ? THREE.MathUtils.clamp(-steer*Math.min(1,sSpeed/9)*0.85,-0.62,0.62):0;
    scooterVisual.group.rotateZ(lean);
    if(state.vehicleKind==='scooter') hero.group.rotateZ(lean);
    scooterVisual.wheels.forEach((w,i)=>{ w.rotation.y=i===0?steer:0;
      w.rotation.x+=scooterController.currentVehicleSpeed()*dt/0.32; });
    scooterVisual.steering.rotation.y=steer;
  }
  // headlight follows car
  if(state.night){
    const fwd=new THREE.Vector3(0,0,1).applyQuaternion(carVisual.group.quaternion);
    headlight.position.copy(carVisual.group.position).add(new THREE.Vector3(0,0.8,0));
    headlight.target.position.copy(carVisual.group.position).addScaledVector(fwd,26);
  }
  // chunk streaming around player (throttled)
  streamT+=dt;
  if(streamer&&streamT>0.45){ streamT=0; streamer.update(focus.x,focus.z); }
  // NPC pedestrians (sidewalks, occasional crossing, flee from fast car)
  for(const n of npcs){
    let sp=n.speed;
    const dx=n.c.group.position.x-carVisual.group.position.x;
    const dz=n.c.group.position.z-carVisual.group.position.z;
    if(state.inVehicle&&speed>7&&dx*dx+dz*dz<64){ n.flee=1.2; }
    if(n.flee>0){ n.flee-=dt; sp*=2.6; }
    const ns=n.s+n.dir*sp*dt;
    if(npcBlocked(n,ns)&&!npcBlocked(n,n.s)) n.dir=-n.dir; else n.s=ns;
    if(n.s>n.line.len-2){ n.s=n.line.len-2; n.dir=-1; }
    if(n.s<2){ n.s=2; n.dir=1; }
    placeNPC(n);
    n.c.animate(dt,sp,true);
  }
  if(traffic){ traffic.update(dt,focus); applyTrafficLights(trafficLights,traffic); }
  // camera: driving -> src/camera/chaseCamera.js, on foot -> spring arm here
  let target, hit=null;
  if(state.flying){
    airView.idle+=dt;
    if(airView.idle>1.5){ const k=Math.min(1,dt*2); airView.yaw-=airView.yaw*k; airView.pitch-=airView.pitch*k; }
    const body=aviation.flying.body, flags=RAPIER.QueryFilterFlags.EXCLUDE_SENSORS;
    target=aviation.camera(camera,dt,airView,(o,d,len)=>{ const h=world.castRay(new RAPIER.Ray({x:o.x,y:o.y,z:o.z},{x:d.x,y:d.y,z:d.z}),len,true,flags,undefined,undefined,body); return h?h.timeOfImpact:null; });
    state.camYaw=Math.atan2(camera.position.x-target.x,camera.position.z-target.z);
  }else if(state.inVehicle){
    chase.lookBack=keys.has('KeyB');
    const exclude=state.vehicleKind==='scooter'?scooterBody:carBody;
    const res=chase.update(dt,activeVisual.group,speed,(o,d,len)=>
      world.castRay(new RAPIER.Ray({x:o.x,y:o.y,z:o.z},{x:d.x,y:d.y,z:d.z}),len,true,undefined,undefined,undefined,exclude));
    target=res.target; hit=res.hit;
  }else if(state.onTrain&&trains&&trains.ride){
    const h=trains.camera(camera,dt,state.camYaw,state.camPitch,state.camDist);
    target=new THREE.Vector3(h[0],h[1],h[2]);
  }else{
    target=new THREE.Vector3(focus.x,focus.y+1.7,focus.z);
    const dist=state.camDist;
    const desiredCam=new THREE.Vector3(
      target.x+Math.sin(state.camYaw)*Math.cos(state.camPitch)*dist,
      target.y+Math.sin(state.camPitch)*dist,
      target.z+Math.cos(state.camYaw)*Math.cos(state.camPitch)*dist);
    const dir=desiredCam.clone().sub(target); const len=dir.length(); dir.normalize();
    const ray=new RAPIER.Ray({x:target.x,y:target.y,z:target.z},{x:dir.x,y:dir.y,z:dir.z});
    hit=world.castRay(ray,len,true,undefined,undefined,playerCollider,undefined,
      state.underground?(c=>!groundHandles.has(c.handle)):undefined);
    let camPos=desiredCam;
    if(hit&&hit.timeOfImpact<len-0.3){
      camPos=target.clone().add(dir.multiplyScalar(Math.max(1.2,hit.timeOfImpact-0.3)));
    }
    if(camPos.y<0.55&&!state.underground) camPos.y=0.55;
    if(state.underground&&metro){ const cap=metro.camCap(camPos.x,camPos.z); if(cap!==null&&camPos.y>cap) camPos.y=cap; }
    camera.position.lerp(camPos,Math.min(1,dt*10));
    camera.lookAt(target);
  }
  // violation = final camera beyond the spring-arm hit or below ground+0.5
  if(hit&&camera.position.distanceTo(target)>hit.timeOfImpact+0.05)
    state.cameraViolations++;
  if(camera.position.y<0.5&&!(state.underground&&!state.inVehicle)){ state.cameraViolations++; camera.position.y=0.5; camera.lookAt(target); }
  updateOccluderFade(target);
  if(!state.tutorialDone){
    const moved=state.startPos?hero.group.position.distanceTo(state.startPos):0;
    if(tutorialShouldFade(now-state.tutorialShownAt,moved)){
      $('tutorial').style.opacity=0; state.tutorialDone=true; }
  }
  applyTimecycle();
  if(metro){ metro.update(focus.x,focus.z);
    applyUnderground(camera.position.y<-0.4, state.onTrain&&trains?{label:trains.label()}:metro.where(focus.x,focus.y,focus.z));
    if(trains) trains.fog(scene,camera.position.y); }
  updateLandmarks(focus.x,focus.z);
  drawMinimap(focus.x,focus.z,state.camYaw);
  $('speed').innerHTML=state.inVehicle
    ? Math.round(speed*3.6)+' km/h'+(state.vehicleKind==='scooter'
      ? '<br><span style="font-size:14px">機車</span>'
      : '<br><span style="font-size:14px">'+(carPhys.gear<0?'R':carPhys.gear+' 檔')+'・車況 '+Math.round(carDamage.health)+'%'+
        (carDamage.burning?' 起火！':carDamage.smoking?' 冒煙':'')+'</span>')
    : '';
  if(state.flying) $('speed').innerHTML=aviation.hud();
  else if(aviation&&!state.inVehicle&&!state.onTrain){
    const c=aviation.nearest(focus.x,focus.y,focus.z);
    if(c) $('speed').innerHTML='<span style="font-size:14px">按 E 駕駛'+(c.kind==='heli'?'直升機':'戰鬥機')+'</span>';
  }
  if(state.airToast>0){ state.airToast-=dt; $('speed').innerHTML+='<br><span style="font-size:14px">要先降落、停穩才能下機</span>'; }
  if(state.crashToast>0&&!state.flying){ state.crashToast-=dt; $('speed').innerHTML+='<br><span style="font-size:14px">飛機墜毀，你逃出來了</span>'; }
  if(state.wpToast>0){ state.wpToast-=dt; $('speed').innerHTML+='<br><span style="font-size:14px">到達導航點</span>'; }
  if(state.carFlooded&&state.inVehicle&&state.vehicleKind==='car') $('speed').innerHTML+='<br><span style="font-size:14px">車子泡水熄火，按 E 下車（修車可修好）</span>';
  if(trains&&!state.inVehicle&&!state.onTrain&&state.underground){
    const d=trains.boardable(focus.x,focus.y,focus.z);
    if(d) $('speed').innerHTML+='<br><span style="font-size:14px">按 E 上車：'+d.train.track.name+' 往'+d.train.track.dest+'</span>';
  }
  if(state.swimming&&!state.inVehicle) $('speed').innerHTML+='<br><span style="font-size:14px">游泳中</span>';
  if(state.fellToast>0){ state.fellToast-=dt; $('speed').innerHTML+='<br><span style="font-size:14px">掉出地圖，已放回最近的路面</span>'; }
  if(state.camToast>0){ state.camToast-=dt; $('speed').innerHTML+='<br><span style="font-size:14px">鏡頭：'+chase.modeName+'（C 切換）</span>'; }
  if(state.debug){
    const carLines=carPhys.debugLines().join('\n');
    const cs=streamer?streamer.stats:{};
    $('debug').textContent=
      `座標 x=${focus.x.toFixed(1)} z=${focus.z.toFixed(1)} y=${focus.y.toFixed(2)}\n`+
      `getHeight=0.00 水深=${waterDepthAt(focus.x,focus.z,0,streamer?streamer.waterBodies:[]).toFixed(2)}m 地表=${surfaceTypeAt(focus.x,focus.z,0,streamer?streamer.waterBodies:[],nearestRoad(focus.x,focus.z).dist<20)} 動畫=${hero.state} 載具=${state.vehicleKind||'步行'}\n`+
      `車況=${Math.round(carDamage.health)}% 鏡頭=${state.inVehicle?chase.modeName:'步行'}\n${carLines}\n`+
      `draw calls=${renderer.info.render.calls} 三角形=${renderer.info.render.triangles}\n`+
      `FPS=${state.fps} 鏡頭違規=${state.cameraViolations} 畫質=${state.quality}\n`+
      `chunk 載入=${cs.chunksLoaded}/${cs.totalChunks} 近/中/遠=${cs.near}/${cs.mid}/${cs.far} `+
      `建築=${cs.buildings} 騎樓=${cs.arcades} 模型庫=20x4\n`+
      `車流燈號 EW=${traffic?traffic.lightFor('ew'):'-'} NS=${traffic?traffic.lightFor('ns'):'-'}`;
  }
  if(!draw) return;
  if(state.postfx&&composer) composer.render(); else renderer.render(scene,camera);
}
addEventListener('resize',()=>{
  camera.aspect=innerWidth/innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth,innerHeight);
  if(composer) composer.setSize(innerWidth,innerHeight);
});
init().catch(e=>{ console.error(e); $('loading').textContent='載入失敗：'+e.message; });
