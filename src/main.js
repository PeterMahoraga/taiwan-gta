import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { sampleTimecycle } from './timecycle.js';
import { buildBase, CityStreamer, setOutskirtsLand } from './city.js';
import { LANDCOVER } from './config/island.js';
import { loadNetwork, getNetwork, pointAt, curbSpots, sidewalkLines } from './streets.js';
import { buildCharacter, NPC_STYLES, HERO_STYLE } from './character.js';
import { fmtKm, landmarkLine, wantedStyle, tutorialShouldFade, moneyLine } from './hud.js';
import { waterDepthAt, surfaceTypeAt } from './water.js';
import { buildCar, buildScooter, buildParkedCar } from './vehicle.js';
import { VehicleDamage } from './damage.js';
import { Traffic, applyTrafficLights, loadTrafficModels, isScooter, TRAFFIC_NAMES, mergeVehicleVisual } from './traffic.js';
import { loadKenneyCars } from './assets.js';
import { loadDrivableCar, KENNEY_SCALE, WHEELS } from './playercar.js';
import { HANDLING } from './config/handling.js';
import { createCar } from './vehicle/carPhysics.js';
import { ChaseCamera } from './camera/chaseCamera.js';
import { createFollowGround, FallGuard } from './physics/worldGround.js';
import { BigMap } from './ui/bigMap.js';
import { IslandMinimap } from './ui/islandMap.js';
import { RoadGraph } from './gps.js';
import { Terrain, setFlatArea, setBaseSquare, loadDem, heightAt, landAt, hiddenGround, setIslandData } from './terrain.js';
import { IslandData, LC } from './islandData.js';
import { Island } from './island.js';
import { installPhysicsOrigin, updatePhysicsOrigin } from './physorigin.js';
import { TERRAIN } from './config/terrain.js';
import { animateWater, swimWaterAt } from './waterSurface.js';
import { findLedge, startClimb, climbStep } from './climb.js';
import { Metro, loadMetro, punchHoles, setStationHoles } from './metro.js';
import { Mrt } from './mrt.js';
import { Trains } from './train.js';
import { TRAIN } from './config/train.js';
import { METRO } from './config/metro.js';
import { Aviation } from './aviationGame.js';
import { JetWeapons } from './jetWeapons.js';
import { drawAirport } from './ui/airportMap.js';
import { AIRPORT, CCK } from './config/aviation.js';
import { WEAPONS, COMBAT } from './config/weapons.js';
import { PlayerWeapons } from './weapons.js';
import { Combat } from './combat.js';
import { AmbientPopulation } from './ambient.js';
import { Police, WantedSystem, bustedFine, wastedFine } from './police.js';
import { CheatMatcher, CHEAT_HELP } from './cheats.js';
import { createScooter } from './vehicle/scooterPhysics.js';
import { Economy, applyEconomyEvents } from './economy.js';
import { StreetFurniture } from './streetFurniture.js';
import { LifeSystem } from './life.js';
import { LIFE } from './config/life.js';
import { PoiFacilities } from './poiInteriors.js';
import { FX } from './fx.js';
import { BUILD_LABEL } from './config/version.js';
import { sfx, unlockAudio } from './sfx.js';
let metro=null;                       // underground stations (src/metro.js)
let mrt=null;                         // island MRT and light rail (src/mrt.js)
let trains=null;                      // MRT trains and tunnels (src/train.js)
const groundHandles=new Set();        // street ground colliders the walker leaves out underground
let climbing=null, spaceWas=false;   // walker climbing state (src/climb.js)
let aviation=null, jetWeapons=null;   // jetWeapons: the fighter's cannon and missiles (src/jetWeapons.js)
let aviationDummy=null;                    // airport, airliners, helicopters, fighter (src/aviationGame.js)
let weapons=null, combat=null, fx=null; // guns in hand, shots and what they do (src/weapons.js, src/combat.js, src/fx.js)
let carSkin=null, scooterSkin=null;  // what the drivable car / scooter looks like now (changes when another is taken)

// Legacy gameplay ported from di-pei-ban-gta.html: money, wanted stars,
// weapon switching, landmark distances, WORLD_SCALE, HUD, F3 debug.
// Milestone area uses real metres; WORLD_SCALE retained for island display.
export const WORLD_SCALE = 1/20;
const ORIGIN = { lat: 25.04216, lon: 121.53535 };
const LANDMARKS = [
  ['北科大',25.04216,121.53535],['台北101',25.03396,121.56447],
  ['台北車站',25.04775,121.51702],['松山機場',25.0696,121.5525],['桃園機場',25.07770,121.23300],
  ['清泉崗戰鬥機',24.25662,120.60909],['日月潭',23.85379,120.91981],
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
  money:1250, bankBalance:0, wanted:0, health:100, armor:0, weapon:0, weapons:WEAPONS.map(w=>w.name), aimHeld:false, aimHoldT:0, aimK:0, punchT:0,
  hour: parseFloat(params.get('time') ?? '12'), timeSpeed: 1/240,
  inVehicle:false, vehicleKind:null, debug:false, postfx:false, quality:'high',
  tutorialShownAt: performance.now(), tutorialDone:false, startPos:null,
  camYaw: Math.PI*0.82, camPitch:0.32, camDist:8.5, cameraViolations:0,
  cityStats:null, fps:0, night:false, onBus:false,
};
let world, playerBody, playerCollider, charController, hero;
let carBody, carPhys, carVisual, carDamage, parked=[];
const chase=new ChaseCamera(camera); chase.groundAt=(x,z)=>camGround(x,z);
const CAR_IDLE={throttle:0,brake:0,steer:0,handbrake:true};
let scooterBody, scooterController, scooterPhys, scooterVisual, occluders=[];
const wantedSys=new WantedSystem(); // r15 SA wanted stars (src/police.js)
const cheatMatcher=new CheatMatcher(); // r16 SA cheat codes (src/cheats.js)
const cheatCraft=[]; // aircraft summoned by cheat, capped
let npcs=[], debugGroup=null, lampHeads=null, trafficLights=null, lampGlow=null;
let streamer=null, traffic=null, baseGroup=null;
let ambientPop=null, police=null, economy=null, streetFurniture=null, poi=null, life=null;
let vehicleType='sedan'; // type of the car the player is in (taxi/ambulance/fire/police drive missions)
const ambientParkedColliders=new Map(); // ambient parked slot -> fixed body       // island-wide traffic/NPCs (src/ambient.js), pursuit (src/police.js)
let sedanGeom=null, carClass='sedan'; // player car physics class; 'bus' after taking a bus
let ground=null, baseGround=null, terrain=null, island=null, islandData=null;
// the hand-built Taipei (city chunks, street network) and the DEM rectangle around it
// the hand-built street data round NTUT (data/chunks/index.json areaBoundsMeters,
// set in init); the island tiles fill everything outside it
const CITY_RECT={minX:-893,maxX:1125,minZ:-1033,maxZ:626};
const inCityRect=(x,z,m=0)=>x>CITY_RECT.minX-m&&x<CITY_RECT.maxX+m&&z>CITY_RECT.minZ-m&&z<CITY_RECT.maxZ+m;
const inTaipeiRect=(x,z)=>{ const F=TERRAIN.far; return x>F.minX&&x<F.maxX&&z>F.minZ&&z<F.maxZ; };
// water surface under (x,z) from the island land cover: sea at the ocean plane,
// lakes and rivers just above the DEM; null on land and inside the Taipei rectangle
function islandWaterLevel(x,z){
  if(!islandData||inTaipeiRect(x,z)) return null;
  const l=landAt(x,z), h=heightAt(x,z);
  if(l===LC.sea||h<-0.3) return h<0.4?-0.6:null;
  if(l===LC.water) return h+0.25;
  return null;
}
// ground under the camera (0 on the flat city)
const camGround=(x,z)=>!islandData||inTaipeiRect(x,z)?0:Math.max(heightAt(x,z),-0.6);
// lowest a walker's capsule centre may go at (x,z)
function walkFloor(x,z){
  if(!islandData||inTaipeiRect(x,z)) return 0.95;
  const w=islandWaterLevel(x,z);
  return Math.max(heightAt(x,z)-0.15+0.95, w===null?-1e9:w+0.95);
}
const fallGuard=new FallGuard({groundAt:(x,z)=>islandData&&!inTaipeiRect(x,z)?heightAt(x,z):0});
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
    const v = mergeVehicleVisual(type==='scooter' ? buildScooter({color}) : buildParkedCar({type,color}));
    v.group.position.set(x,0.02,z); v.group.rotation.y=ry; scene.add(v.group);
    addParked(v,type==='scooter'?'scooter':'car',type);
  }
}
// a parked vehicle: drawn group + fixed collider; E takes it, guns hit it
function addParked(v,kind,type){
  const p=v.group.position, ry=v.group.rotation.y;
  const body=world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(p.x,p.y+(kind==='scooter'?0.55:0.8),p.z)
    .setRotation({x:0,y:Math.sin(ry/2),z:0,w:Math.cos(ry/2)}));
  const collider=world.createCollider(kind==='scooter'?RAPIER.ColliderDesc.cuboid(0.3,0.55,0.9)
    :RAPIER.ColliderDesc.cuboid((v.width||1.86)/2,0.8,(v.length||4.6)/2),body);
  const e={v,body,collider,kind,type,hp:undefined,burnt:false};
  parked.push(e); registerOccluder(v.group);
  if(combat) combat.register(collider,{kind:'parked',ref:e});
  return e;
}
// kerbside parking outside the city is solid too: one fixed collider per
// ambient parked slot, following it when the pool recycles it elsewhere
function syncAmbientParkedColliders(){
  if(!ambientPop) return;
  for(const e of ambientPop.parked){
    let rec=ambientParkedColliders.get(e);
    if(e.gone){ if(rec&&rec.body.isEnabled()) rec.body.setEnabled(false); continue; }
    const p=e.v.group.position, ry=yawOf(e.v.group.quaternion);
    if(!rec){
      const body=world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      const collider=world.createCollider(e.kind==='scooter'
        ?RAPIER.ColliderDesc.cuboid(0.3,0.55,0.9)
        :RAPIER.ColliderDesc.cuboid((e.v.width||1.86)/2,0.8,(e.v.length||4.6)/2),body);
      rec={body,collider,key:''}; ambientParkedColliders.set(e,rec);
      if(combat) combat.register(collider,{kind:'parked',ref:e});
    }
    const key=p.x.toFixed(1)+','+p.y.toFixed(1)+','+p.z.toFixed(1)+','+ry.toFixed(2);
    if(rec.key!==key){ rec.key=key;
      rec.body.setEnabled(true);
      rec.body.setTranslation({x:p.x,y:p.y+(e.kind==='scooter'?0.55:0.8),z:p.z},true);
      rec.body.setRotation({x:0,y:Math.sin(ry/2),z:0,w:Math.cos(ry/2)},true); }
  }
}
function removeParked(e){
  const i=parked.indexOf(e); if(i>=0) parked.splice(i,1);
  if(combat) combat.unregister(e.collider);
  world.removeRigidBody(e.body);
  unregisterOccluder(e.v.group);
}
function spawnNPCs(){
  const lines=sidewalkLines(0,10,260);
  for(let i=0;i<14&&lines.length;i++){
    const c=buildCharacter(NPC_STYLES[i%NPC_STYLES.length]);
    const line=lines[(i*5)%lines.length];
    const s=(i*37)%Math.max(1,line.len);
    scene.add(c.group);
    const n={c,line,s,dir:i%2?1:-1,speed:1.05+(i%4)*0.24,flee:0,hp:100,dead:false,
      mode:'walk',modeT:0,modeDur:0,walkT:8+Math.random()*20,faceYaw:null,partner:null};
    c.group.userData.owner={kind:'npc',ref:n};
    for(let k=0;k<200&&npcBlocked(n,n.s);k++) n.s=(n.s+1)%Math.max(1,line.len);
    placeNPC(n); npcs.push(n);
  }
  // street life in the hand-built area too (island NPCs: src/ambient.js):
  // a chat pair face to face, some stopped on their phone, some waiting
  const dur=m=>{ const [a,b]=LIFE.behavior.duration[m]; return a+Math.random()*(b-a); };
  npcs.forEach((n,i)=>{
    if(i%7===3){ n.mode='phone'; n.modeDur=dur('phone'); }
    else if(i%7===0&&i>0){ n.mode='wait'; n.modeDur=dur('wait'); }
    if(n.mode!=='walk') n.faceYaw=npcFaceRoadYaw(n);
    placeNPC(n);
  });
  if(npcs.length>6){
    const a=npcs[5], b=npcs[6];
    b.line=a.line; b.s=Math.min(a.line.len-2,a.s+0.95); b.dir=-a.dir;
    a.mode=b.mode='chat'; a.modeDur=b.modeDur=dur('chat');
    a.partner=b; b.partner=a;
    placeNPC(a); placeNPC(b);
    const pa=a.c.group.position, pb=b.c.group.position;
    a.faceYaw=Math.atan2(pb.x-pa.x,pb.z-pa.z); b.faceYaw=a.faceYaw+Math.PI;
    placeNPC(a); placeNPC(b);
  }
}
function npcFaceRoadYaw(n){
  const p=pointAt(n.line.road.pts,n.line.cum,n.s);
  const side=Math.sign(n.line.off||1);
  return Math.atan2(p.dz*side,-p.dx*side);
}
// whoever was driving a vehicle the player takes from traffic jumps out and
// runs off (then walks), and is gone once well out of sight
const bailers=[];
function spawnRiderOff(pos,yaw,rider){
  if(rider&&rider.geometry){ rider.geometry.dispose(); }
  const c=buildCharacter(NPC_STYLES[Math.floor(Math.random()*NPC_STYLES.length)]);
  // out on the kerb side (right of the vehicle), running away from the player
  const rx=Math.cos(yaw), rz=-Math.sin(yaw);
  c.group.position.set(pos.x+rx*1.3,(pos.y||0)+0.02,pos.z+rz*1.3);
  scene.add(c.group);
  const p=hero.group.position; let ax=c.group.position.x-p.x, az=c.group.position.z-p.z; const l=Math.hypot(ax,az)||1;
  bailers.push({c,dx:ax/l,dz:az/l,t:0,y:(pos.y||0)+0.02});
}
function updateBailers(dt){
  for(let i=bailers.length-1;i>=0;i--){ const b=bailers[i]; b.t+=dt;
    const sp=b.t<5?5.2:1.3, g=b.c.group;
    g.position.x+=b.dx*sp*dt; g.position.z+=b.dz*sp*dt; g.position.y=b.y;
    g.rotation.y=Math.atan2(b.dx,b.dz); b.c.animate(dt,sp,true);
    if(b.t>25&&g.position.distanceTo(camera.position)>70||b.t>90){ scene.remove(g); bailers.splice(i,1); }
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
  n.c.group.rotation.y=(n.mode&&n.mode!=='walk'&&n.faceYaw!==null)
    ? n.faceYaw : Math.atan2(p.dx*n.dir,p.dz*n.dir);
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
// r16 cheat codes: typed during play, SA-style. Registered BEFORE the main
// key handler so the action keys inside a code (E in HELICOPTER, M in
// DAYTIME, R in FIGHTER) can be swallowed instead of entering a car /
// opening the map / reloading; the final letter is always swallowed.
// Typing MONEY opens the map on the M, then the rest of the code is still
// read and the map closes again when the cheat fires.
addEventListener('keydown',e=>{
  if(e.repeat||e.ctrlKey||e.metaKey||e.altKey) return;
  const settingsOpen=$('settings')&&$('settings').style.display==='block';
  if(settingsOpen||!hero) return;
  const now=performance.now()/1000;
  if(bigMap&&bigMap.open&&!cheatMatcher.continuesCode(e.key,now)){ cheatMatcher.reset(); return; }
  const swallows=cheatMatcher.continuesCode(e.key,now);
  const hit=cheatMatcher.feed(e.key,now);
  if(hit){ e.preventDefault(); e.stopImmediatePropagation();
    if(bigMap&&bigMap.open) bigMap.toggle(0,0);
    applyCheat(hit); }
  else if(swallows){ e.preventDefault(); e.stopImmediatePropagation(); }
});
addEventListener('keydown',e=>{
  if(['Space','ArrowUp','ArrowDown'].includes(e.code)) e.preventDefault();
  // M: full map (game paused while it is open); Esc also closes it
  if(bigMap&&(e.code==='KeyM'||(e.code==='Escape'&&bigMap.open))){
    const p=state.inVehicle?(state.vehicleKind==='scooter'?scooterVisual:carVisual).group.position:hero.group.position;
    if(bigMap.toggle(p.x,p.z)){ keys.clear(); if(document.pointerLockElement) document.exitPointerLock(); }
    return;
  }
  if(bigMap&&bigMap.open){
    // F: fast travel to the waypoint (on foot or in the car)
    if(e.code==='KeyF'&&bigMap.waypoint&&islandData){
      const wp=bigMap.waypoint;
      if(state.flying||state.onTrain||state.onMrt||(state.inVehicle&&state.vehicleKind!=='car')){ state.vehToast={t:3,text:'走路或開車時才能快速移動'}; return; }
      bigMap.toggle(0,0); state.vehToast={t:4,text:'移動中⋯⋯'};
      teleportTo(wp.x,wp.z).then(p=>{ state.vehToast={t:3,text:p?'已到達'+(p.name?'：'+p.name:''):'這裡不能快速移動'}; bigMap.waypoint=null; bigMap.route=null; });
    }
    return;
  }
  keys.add(e.code); unlockAudio();
  if(e.code==='KeyR'&&!state.inVehicle&&!state.flying&&weapons&&weapons.reload()){ sfx.reload(); updateHUD(); }
  if(e.code==='F3'){ e.preventDefault(); state.debug=!state.debug;
    if(debugGroup) debugGroup.visible=state.debug;
    $('debug').style.display=state.debug?'block':'none'; }
  if(e.code==='Escape'){ const s=$('settings');
    s.style.display=s.style.display==='block'?'none':'block'; }
  if(e.code==='KeyE') toggleVehicle();
  if(e.code==='KeyF'&&poi){ const evs=poi.interact(); if(evs.length){ applyEconomyEvents(state,evs,{
    repairVehicle:()=>{ if(carDamage) carDamage.repair(); if(combat) combat.repairPlayer('car'); state.carFlooded=false; },
    toast:(text,seconds)=>{ state.vehToast={t:seconds||3,text}; } }); updateHUD(); } }
  if(e.code==='KeyH'&&poi){ const evs=poi.interact('repair'); if(evs.length){ applyEconomyEvents(state,evs,{
    repairVehicle:()=>{ if(carDamage) carDamage.repair(); if(combat) combat.repairPlayer('car'); state.carFlooded=false; },
    toast:(text,seconds)=>{ state.vehToast={t:seconds||3,text}; } }); updateHUD(); } }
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
  state.camPitch=THREE.MathUtils.clamp(state.camPitch+(e.clientY-lastMY)*0.004,-0.5,1.1);
  lastMX=e.clientX; lastMY=e.clientY; });
// mouse look without holding a button: click the game to lock the pointer
// (browser pointer lock), Esc releases it. Left/right turns the view.
// Some browsers send one bogus jump (often half the window) right after the
// lock starts or when the cursor is warped: skip the first event and any
// single event over MOUSE_SPIKE pixels.
const MOUSE_SPIKE=400; let lockSkip=0;
document.addEventListener('pointerlockchange',()=>{ lockSkip=1; });
addEventListener('mousemove',e=>{ if(document.pointerLockElement!==renderer.domElement) return;
  if(lockSkip>0){ lockSkip--; return; }
  const mx=e.movementX, my=e.movementY;
  if(Math.abs(mx)>MOUSE_SPIKE||Math.abs(my)>MOUSE_SPIKE) return;
  if(state.inVehicle) chase.drag(mx*0.003);
  if(state.flying) airLook(mx*0.003,my*0.0025);
  state.camYaw-=mx*0.003;
  state.camPitch=THREE.MathUtils.clamp(state.camPitch+my*0.0025,-0.5,1.1); });
addEventListener('wheel',e=>{ state.camDist=THREE.MathUtils.clamp(state.camDist+e.deltaY*0.01,4.5,18); });
renderer.domElement.addEventListener('click',()=>{
  if(document.pointerLockElement!==renderer.domElement&&renderer.domElement.requestPointerLock&&!params.has('shot'))
    try{ const r=renderer.domElement.requestPointerLock(); if(r&&r.catch) r.catch(()=>{}); }catch(e){}
});
// left button fires (held: automatic weapons keep firing), right button aims
renderer.domElement.addEventListener('mousedown',e=>{ unlockAudio();
  if(e.button===0){ if(weapons) weapons.trigger=true; state.firePress=true; if(jetWeapons) jetWeapons.trigger=!!state.flying; }
  if(e.button===2){ state.aimHeld=true; if(jetWeapons&&state.flying) jetWeapons.firePress=true; } });
addEventListener('mouseup',e=>{ if(e.button===0&&weapons) weapons.trigger=false; if(e.button===0&&jetWeapons) jetWeapons.trigger=false; if(e.button===2) state.aimHeld=false; });
renderer.domElement.addEventListener('contextmenu',e=>e.preventDefault());
addEventListener('blur',()=>{ if(weapons) weapons.trigger=false; if(jetWeapons) jetWeapons.trigger=false; state.aimHeld=false; });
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
// island MRT: walk in by the escalators, wait on the platform, E in front
// of an open door boards; E in the train gets off onto the platform.
// (The old street-door wait stays as an auxiliary way to ride.)
function mrtAction(){
  if(state.onMrt){
    const p=mrt.alightToPlatform(); if(!p){ state.vehToast={t:2,text:'列車停妥、開門後才能下車'}; return true; }
    state.onMrt=false; playerCollider.setEnabled(true); hero.group.visible=true;
    playerBody.setTranslation({x:p.x,y:p.y+0.95+0.05,z:p.z},true);
    hero.group.position.set(p.x,p.y,p.z); hero.group.rotation.y=p.yaw;
    state.camYaw=p.yaw+Math.PI; vy=0; grounded=false;
    state.vehToast={t:2.5,text:'已下車：'+p.name};
    return true;
  }
  if(mrt.wait){ mrt.cancelWait(); hero.group.visible=true; return true; }
  if(state.inVehicle) return false;
  const p=hero.group.position;
  const b=mrt.boardableAt(p.x,p.y,p.z);
  if(b){ mrt.boardFromPlatform(b); return true; }
  const S=mrt.stationNear(p.x,p.z);
  if(!S) return false;
  mrt.startWait(S); state.mrtWaitAt={x:p.x,z:p.z};
  return true;
}
// scheduled bus (src/life.js stops, src/ambient.js service): E at the open
// door boards as a passenger, E at the next stop gets off. Taking/driving
// the bus still works when it is not dwelling at a stop.
function busAction(){
  if(!life||!ambientPop) return false;
  if(state.onBus){
    const car=ambientPop.busCar();
    if(!car||!car.bus||car.bus.state!=='dwell'||car.bus.door<0.55){
      state.vehToast={t:2,text:'公車停妥、開門後才能下車'}; return true;
    }
    const p=ambientPop.busAlightPoint();
    state.onBus=false; ambientPop.playerRidingBus=false;
    playerCollider.setEnabled(true); hero.group.visible=true;
    playerBody.setTranslation({x:p.x,y:p.y+0.95+0.05,z:p.z},true);
    hero.group.position.set(p.x,p.y,p.z); hero.group.rotation.y=p.yaw;
    state.camYaw=p.yaw+Math.PI; vy=0; grounded=false;
    state.vehToast={t:2.5,text:'已下公車'};
    return true;
  }
  if(state.inVehicle) return false;
  const b=ambientPop.boardableBus(hero.group.position);
  if(!b) return false;
  state.onBus=true; ambientPop.playerRidingBus=true;
  if(b.car.bus) b.car.bus.dwellT=Math.max(b.car.bus.dwellT,2.5);
  playerCollider.setEnabled(false); hero.group.visible=false;
  state.vehToast={t:3,text:'搭上公車，下一站停妥後按 E 下車'};
  return true;
}
function mrtBoarded(){
  state.onMrt=true; playerCollider.setEnabled(false); hero.group.visible=true;
  const rp=mrt.riderPose(); state.mrtYaw=rp.carYaw; state.camYaw=rp.carYaw+Math.PI*0.5;
  state.mrtHeroRel=mrt.ride.yawRel;
}
const wrapAngle=a=>Math.atan2(Math.sin(a),Math.cos(a));
function setWeapon(i){ state.weapon=i; if(weapons) weapons.set(i); updateHUD(); }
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
// left button: fist punches, guns fire through the crosshair. A shot from
// the hip first turns the hero to the crosshair (aim pose), then fires.
const _camDir=new THREE.Vector3(), _mz=new THREE.Vector3();
function handleWeapons(dt,grounded){
  if(!weapons||!combat) return;
  const w=weapons.w;
  if(w.melee){
    state.punchT=Math.max(0,state.punchT-dt);
    if(state.firePress&&state.punchT<=0){
      state.firePress=false; state.punchT=1/w.rate;
      const ry=state.camYaw+Math.PI; hero.group.rotation.y=ry;
      const fwd=new THREE.Vector3(Math.sin(ry),0,Math.cos(ry));
      const from=hero.group.position.clone().add(new THREE.Vector3(0,1.35,0));
      hero.setState('punch'); combat.punch(from,fwd,w);
    }
    weapons.step(dt); return;
  }
  const wants=state.firePress||weapons.trigger;
  if(wants) state.aimHoldT=COMBAT.aimHold;
  if(wants&&!state.aiming) return;           // turning to the crosshair this frame
  const r=weapons.step(dt,state.firePress); state.firePress=false;
  if(r.empty) sfx.empty();
  if(r.reloading&&!state.reloadSound){ state.reloadSound=true; sfx.reload(); }
  if(!r.reloading&&weapons.reloadT<=0) state.reloadSound=false;
  for(let i=0;i<r.shots;i++){
    camera.getWorldDirection(_camDir);
    const sp=w.spread*(grounded?1:2.5)*(state.aimK>0.8?1:1.8);
    _camDir.x+=(Math.random()-0.5)*2*sp; _camDir.y+=(Math.random()-0.5)*2*sp; _camDir.z+=(Math.random()-0.5)*2*sp;
    _camDir.normalize();
    // start the ray just past the hero, so nothing behind him is hit
    const o=camera.position.clone(), hp=hero.group.position;
    const t0=Math.max(0,(hp.x-o.x)*_camDir.x+(hp.y+1.3-o.y)*_camDir.y+(hp.z-o.z)*_camDir.z)+0.45;
    const muzzle=weapons.muzzleWorld(_mz);
    combat.shoot(o,_camDir.clone(),w,muzzle?muzzle.clone():null,t0);
    hero.setState('shoot');
    state.camPitch=Math.max(-0.5,state.camPitch-w.kick);
  }
}
// While a gun is up the right arm points at whatever is under the crosshair
// (the animation only gives a rough pose; this turns the shoulder so the
// barrel, which runs along the arm, lines up with the camera ray).
const _aq=new THREE.Quaternion(),_aq2=new THREE.Quaternion(),_av=new THREE.Vector3(),_as=new THREE.Vector3(),_DOWN=new THREE.Vector3(0,-1,0);
function aimArm(){
  if(!weapons||weapons.w.melee||state.inVehicle||state.aimK<0.02) return;
  const k=Math.min(1,state.aimK), sh=hero.parts.armR.sh, el=hero.parts.armR.el;
  hero.group.updateMatrixWorld(true);
  camera.getWorldDirection(_av);
  const P=_av.multiplyScalar(COMBAT.armReach||10).add(camera.position);
  sh.getWorldPosition(_as);
  const d=P.sub(_as).normalize();
  sh.parent.getWorldQuaternion(_aq).invert();
  d.applyQuaternion(_aq);
  _aq2.setFromUnitVectors(_DOWN,d);
  sh.quaternion.slerp(_aq2,k);
  el.rotation.x*=1-k; el.rotation.y*=1-k; el.rotation.z*=1-k;          // straight arm, keeps the shot recoil
}
// ---- taking vehicles --------------------------------------------------------
// There is one drivable car body and one scooter body. Taking another car
// (parked, or one driving past) moves that body there and swaps its look
// (the "skin": the drawn meshes); the look it had stays behind as a parked
// car where the body was, so it can be taken again later.
const VEH_RANGE={car:4.2,scooter:2.6,traffic:4.6,city:2.4};
const leftBehind=[];
const yawOf=q=>new THREE.Euler().setFromQuaternion(q,'YXZ').y;
const _vm=new THREE.Matrix4(), _vp=new THREE.Vector3(), _vq=new THREE.Quaternion(), _vs=new THREE.Vector3();
function moveChildren(from,to){ for(const ch of [...from.children]) to.add(ch); }
// the city's own viaducts (network.json bridges) as a 32 m grid of segments:
// near(x,z) is true within half the deck width + 6 m of one
function cityDeckNear(){
  const net=getNetwork(), G=32, grid=new Map();
  if(!net) return ()=>false;
  for(const r of net.roads){ if(!r.bridge||!r.pts) continue; const p=r.pts, half=(r.w||7)/2+6;
    for(let i=1;i<p.length;i++){ const s=[p[i-1][0],p[i-1][1],p[i][0],p[i][1],half];
      const x0=Math.floor((Math.min(s[0],s[2])-half)/G), x1=Math.floor((Math.max(s[0],s[2])+half)/G);
      const z0=Math.floor((Math.min(s[1],s[3])-half)/G), z1=Math.floor((Math.max(s[1],s[3])+half)/G);
      for(let a=x0;a<=x1;a++) for(let b=z0;b<=z1;b++){ const k=a+','+b; if(!grid.has(k)) grid.set(k,[]); grid.get(k).push(s); } } }
  return (x,z)=>{ for(const s of grid.get(Math.floor(x/G)+','+Math.floor(z/G))||[]){
      const ex=s[2]-s[0], ez=s[3]-s[1], l2=ex*ex+ez*ez||1e-9, t=Math.max(0,Math.min(1,((x-s[0])*ex+(z-s[1])*ez)/l2));
      if(Math.hypot(s[0]+ex*t-x,s[1]+ez*t-z)<s[4]) return true; }
    return false; };
}
function vehicleCandidate(p){
  let best=null;
  const consider=(d,lim,c)=>{ if(d<lim&&(!best||d<best.d)){ c.d=d; best=c; } };
  const flat=(a)=>Math.hypot(a.x-p.x,a.z-p.z)+Math.max(0,Math.abs(a.y-p.y)-1.5)*3;
  if(!combat||!combat.carBurnt) consider(flat(carBody.translation()),VEH_RANGE.car,{kind:'car',from:'own'});
  if(scooterBody&&(!combat||!combat.scooterBurnt)) consider(flat(scooterBody.translation()),VEH_RANGE.scooter+0.4,{kind:'scooter',from:'own'});
  for(const e of parked){ if(e.burnt) continue;
    consider(flat(e.v.group.position),e.kind==='scooter'?VEH_RANGE.scooter:VEH_RANGE.car,{kind:e.kind,from:'parked',ref:e,bus:e.type==='bus',type:e.type}); }
  if(traffic) for(const c of traffic.cars){ if(c.dead||c.gone) continue;
    const sc=isScooter(c.type);
    consider(flat(c.v.group.position),c.type==='bus'?6:sc?VEH_RANGE.scooter+0.4:VEH_RANGE.traffic,{kind:sc?'scooter':'car',from:'traffic',ref:c,bus:c.type==='bus',type:c.type}); }
  if(ambientPop){
    for(const c of ambientPop.cars){ if(c.dead||c.gone) continue;
      const sc=isScooter(c.type);
      consider(flat(c.v.group.position),c.type==='bus'?6:sc?VEH_RANGE.scooter+0.4:VEH_RANGE.traffic,{kind:sc?'scooter':'car',from:'ambient',ref:c,bus:c.type==='bus',type:c.type}); }
    for(const e of ambientPop.parked){ if(e.gone||e.burnt) continue;
      consider(flat(e.v.group.position),e.kind==='scooter'?VEH_RANGE.scooter:VEH_RANGE.car,{kind:e.kind,from:'ambientParked',ref:e,bus:e.type==='bus',type:e.type}); }
  }
  if(police) for(const u of police.units){ if(u.dead||u.gone) continue;
    consider(flat(u.v.group.position),VEH_RANGE.traffic,{kind:'car',from:'police',ref:u,type:'police'}); }
  if(streamer) for(const im of streamer.breakables(p.x,p.z,4)){
    if(!im.userData.parkedScooters) continue;
    const own=im.userData.owner;
    for(let i=0;i<im.count;i++){ if(!own.alive(i)) continue;
      im.getMatrixAt(i,_vm); _vp.setFromMatrixPosition(_vm).applyMatrix4(im.matrixWorld);
      if(Math.abs(_vp.x-p.x)>3||Math.abs(_vp.z-p.z)>3) continue;
      consider(flat(_vp),VEH_RANGE.city,{kind:'scooter',from:'city',im,i}); }
  }
  return best;
}
function vehicleName(c){
  if(c.from==='own') return c.kind==='scooter'?'機車':'車';
  const moving=c.from==='traffic'||c.from==='ambient';
  if(c.kind==='scooter') return moving?'路上的機車':'路邊的機車';
  const t=c.ref.type;
  return ({...TRAFFIC_NAMES,sports:'跑車',tank:'坦克'})[t]||(moving?'路上的車':'路邊的車');
}
// player car physics class: taking a bus swaps geometry+handling to the bus
// (11.2 m, 9500 kg, src/vehicle/carPhysics.js setGeometry), any other car
// swaps back to the sedan. The skin and the physics finally agree.
const BUS_GEOM={wheelRadius:0.5,noCabin:true,
  wheels:[[0.95,3.4],[-0.95,3.4],[0.95,-3.4],[-0.95,-3.4]].map(([x,z])=>({x,y:0.5,z})),
  chassis:{hx:1.25,hz:5.6,y0:0.45,y1:3.05}};
function setCarClass(cls){
  if(!carPhys||carClass===cls) return;
  carClass=cls;
  if(cls==='bus') carPhys.setGeometry(BUS_GEOM,HANDLING.bus);
  else if(sedanGeom) carPhys.setGeometry(sedanGeom,HANDLING.sedan);
  carVisual.yOffset=carPhys.yc;
}
function trackLeft(e){ leftBehind.push(e);
  while(leftBehind.length>10){ const o=leftBehind.shift(); if(parked.includes(o)){ scene.remove(o.v.group); removeParked(o); } } }
function leaveCarSkin(){
  const g=carVisual.group, wrap=new THREE.Group();
  wrap.position.copy(g.position); wrap.quaternion.copy(g.quaternion);
  moveChildren(g,wrap); scene.add(wrap);
  const v={group:wrap,length:carVisual.length,width:carVisual.width,
    skin:{wheels:carVisual.wheels,wheelBaseY:carVisual.wheelBaseY,doors:carVisual.doors,type:carVisual.skinType||'sedan'}};
  const e=addParked(v,'car',v.skin.type);
  if(combat&&combat.carBurnt){ e.burnt=true; e.hp=0; }
  trackLeft(e);
}
function wearCarSkin(group,skin){
  moveChildren(group,carVisual.group); if(group.parent) group.parent.remove(group);
  carVisual.wheels=skin.wheels||[]; carVisual.wheelBaseY=skin.wheelBaseY||null;
  carVisual.doors=skin.doors||[]; carVisual.skinType=skin.type||'sedan';
  if(skin.length) carVisual.length=skin.length; if(skin.width) carVisual.width=skin.width;
  for(const w of carVisual.wheels) w.rotation.order='YXZ';
  if(combat) combat.carBurnt=false;
  carDamage.repair(); state.carFlooded=false;
}
function placeCarBody(pos,yaw,speed){
  carBody.setEnabled(true);
  carBody.setTranslation({x:pos.x,y:pos.y+carPhys.yc+0.05,z:pos.z},true);
  carBody.setRotation({x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)},true);
  const vx=Math.sin(yaw)*speed, vz=Math.cos(yaw)*speed;
  carBody.setLinvel({x:vx,y:0,z:vz},true); carBody.setAngvel({x:0,y:0,z:0},true);
  for(const w of carPhys.wheels){ w.omega=speed/carPhys.radius; w.x=0; }
  prevVel.set(vx,0,vz);
  carVisual.group.position.set(pos.x,pos.y,pos.z); carVisual.group.rotation.set(0,yaw,0);
}
// fast travel (map waypoint, tests): on foot or in the car, to the nearest
// surface road around (x,z) outside the city; builds the place before moving
// nearest point on a ground-level drivable street of the city data, kerb side, facing along it
function nearestCityRoad(x,z){
  const net=getNetwork(); if(!net) return null;
  let best=null, bd=1e18;
  for(const r of net.roads){ if(!r.drivable||r.bridge||!inCityRect(r.pts[0][0],r.pts[0][1],-40)) continue;
    for(let i=1;i<r.pts.length;i++){ const [ax,az]=r.pts[i-1],[bx,bz]=r.pts[i], ex=bx-ax, ez=bz-az, l2=ex*ex+ez*ez||1e-9;
      const t=Math.max(0,Math.min(1,((x-ax)*ex+(z-az)*ez)/l2)), px=ax+ex*t, pz=az+ez*t, d=(px-x)**2+(pz-z)**2;
      if(d<bd){ bd=d; const l=Math.sqrt(l2); best={r,px,pz,ux:ex/l,uz:ez/l}; } } }
  if(!best) return null;
  // on the right-hand kerb, beside the carriageway, so nobody stands in traffic
  const off=best.r.w/2+Math.min(1.2,(best.r.sw||1)/2);
  return {x:best.px-best.uz*off,z:best.pz+best.ux*off,cx:best.px,cz:best.pz,w:best.r.w,yaw:Math.atan2(best.ux,best.uz),name:best.r.name||''};
}
async function teleportTo(x,z){
  if(state.flying||state.onTrain||state.onMrt||state.onBus||(state.inVehicle&&state.vehicleKind!=='car')) return null;
  let p={x,z,yaw:state.inVehicle?yawOf(carVisual.group.quaternion):hero.group.rotation.y};
  const out=islandData&&!inCityRect(x,z,-60);
  if(out){
    await island.prepare(x,z);
    const r=island.nearestRoad(x,z,1500); if(r) p=r;
    await island.prepare(p.x,p.z);
  }else{
    // in the city: onto the nearest street (a point picked on the map can be inside a building)
    const r=nearestCityRoad(x,z); if(r) p=r;
    if(streamer) await streamer.update(p.x,p.z);
  }
  updatePhysicsOrigin(p.x,p.z);
  if(terrain) terrain.update(p.x,p.z,camera);
  const gy=islandData&&!inTaipeiRect(p.x,p.z)?Math.max(heightAt(p.x,p.z),-0.6):0;
  if(ground){ const flat=!islandData||inTaipeiRect(p.x,p.z)||!(terrain&&terrain.near); ground.follow(p.x,flat?p.z:p.z-1e5); }
  if(state.inVehicle) placeCarBody({x:p.x,y:gy+0.3,z:p.z},p.yaw,0);
  else{
    playerBody.setTranslation({x:p.x,y:gy+1.1,z:p.z},true);
    hero.group.position.set(p.x,gy+0.15,p.z); hero.group.rotation.y=p.yaw;
  }
  chase.reset(); state.teleported=0.5;
  return p;
}
function leaveScooterSkin(){
  const g=scooterVisual.group, wrap=new THREE.Group();
  wrap.position.copy(g.position); wrap.rotation.set(0,yawOf(g.quaternion),0);
  moveChildren(g,wrap); scene.add(wrap);
  const e=addParked({group:wrap,length:1.9,width:0.65,skin:{wheels:scooterVisual.wheels,steering:scooterVisual.steering}},'scooter','scooter');
  if(combat&&combat.scooterBurnt){ e.burnt=true; e.hp=0; }
  trackLeft(e);
}
function wearScooterSkin(group,skin){
  moveChildren(group,scooterVisual.group); if(group.parent) group.parent.remove(group);
  scooterVisual.wheels=skin.wheels||[]; scooterVisual.steering=skin.steering||new THREE.Object3D();
  if(combat){ combat.scooterBurnt=false; combat.scooterHp=COMBAT.scooterHp; }
}
function placeScooterBody(pos,yaw){
  scooterBody.setEnabled(true);
  scooterBody.setTranslation({x:pos.x,y:pos.y+0.62,z:pos.z},true);
  scooterBody.setRotation({x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)},true);
  scooterBody.setLinvel({x:0,y:0,z:0},true); scooterBody.setAngvel({x:0,y:0,z:0},true);
  scooterVisual.group.position.set(pos.x,pos.y,pos.z); scooterVisual.group.rotation.set(0,yaw,0);
}
// a parked street scooter (one instance of the chunk's scooter mesh) as its own group
function cityScooterGroup(im,i){
  im.getMatrixAt(i,_vm); const m=_vm.clone().premultiply(im.matrixWorld);
  m.decompose(_vp,_vq,_vs);
  const holder=new THREE.Group(); holder.position.copy(_vp); holder.rotation.set(0,yawOf(_vq),0); holder.updateMatrixWorld(true);
  const mesh=new THREE.InstancedMesh(im.geometry,im.material,1);
  mesh.setMatrixAt(0,holder.matrixWorld.clone().invert().multiply(m));
  if(im.instanceColor){ const c=new THREE.Color(); im.getColorAt(i,c); mesh.setColorAt(0,c); }
  mesh.castShadow=true; mesh.frustumCulled=false; holder.add(mesh);
  im.userData.owner.kill(i); im.setMatrixAt(i,_vm.makeScale(0,0,0)); im.instanceMatrix.needsUpdate=true;
  return holder;
}
// take the vehicle c (from vehicleCandidate); returns false if it can't be driven
function takeVehicle(c){
  if(c.from==='own') return true;
  if(c.kind==='car') vehicleType=c.type||'sedan';
  if(c.kind==='car'){
    let group,skin,pos,yaw,speed=0;
    if(c.from==='parked'||c.from==='ambientParked'){
      const e=c.ref;
      if(c.from==='ambientParked'){ const old=ambientPop.takeParked(e,hero.group.position); group=old.group;
        skin={wheels:old.wheels||[],length:old.length,width:old.width,type:old.type}; }
      else{ group=e.v.group; skin=e.v.skin||{wheels:e.v.wheels||[],length:e.v.length,width:e.v.width,type:e.type}; removeParked(e); }
      pos=group.position.clone(); yaw=yawOf(group.quaternion);
    }else if(c.from==='police'){
      const u=c.ref; group=u.v.group; pos=group.position.clone(); yaw=yawOf(group.quaternion);
      skin={wheels:u.v.wheels||[],length:u.v.length||4.6,width:u.v.width||1.9,type:'police'};
      police.removeUnit(u); reportCrime('stealPolice');
      state.vehToast={t:3,text:'搶警車！按 V 開始警車任務'};
    }else{
      const car=c.ref, was=Math.max(0,car.speed||0);
      const old=c.from==='ambient'?ambientPop.take(car,hero.group.position):traffic.take(car,hero.group.position);
      spawnRiderOff(old.group.position,yawOf(old.group.quaternion),null);
      reportCrime('carjack');   // r16: taking an occupied car, if police see it
      group=old.group; pos=group.position.clone(); yaw=yawOf(group.quaternion); speed=was;
      skin=Traffic.skinOf(old,car.type);
      group.rotation.z=0;
    }
    setCarClass(c.bus?'bus':'sedan');
    leaveCarSkin(); wearCarSkin(group,skin); placeCarBody(pos,yaw,speed);
  }else{
    let group,skin;
    if(c.from==='parked'){ const e=c.ref; group=e.v.group; skin=e.v.skin||{wheels:e.v.wheels,steering:e.v.steering}; removeParked(e); }
    else if(c.from==='ambientParked'){ const old=ambientPop.takeParked(c.ref,hero.group.position); group=old.group;
      skin={wheels:old.wheels||[],steering:old.steering||new THREE.Object3D()}; group.rotation.x=0; group.rotation.z=0; }
    else if(c.from==='traffic'||c.from==='ambient'){
      const old=c.from==='ambient'?ambientPop.take(c.ref,hero.group.position):traffic.take(c.ref,hero.group.position);
      group=old.group;
      // the rider gets off (and runs): the hero takes the seat
      if(old.rider){ old.rider.parent.remove(old.rider); spawnRiderOff(group.position,group.rotation.y,old.rider); }
      skin={wheels:old.wheels,steering:old.steering}; group.rotation.x=0; group.rotation.z=0; }
    else { group=cityScooterGroup(c.im,c.i); skin={}; }
    const pos=group.position.clone(), yaw=group.rotation.y;
    leaveScooterSkin(); wearScooterSkin(group,skin); placeScooterBody(pos,yaw);
  }
  return true;
}
function toggleVehicle(){
  if(!hero||climbing) return;
  if(state.flying){
    // E is also the right rudder (r17): only nag about exiting near the ground
    if(aviation.canExit()) exitAircraft();
    else if(aviation.flying.a.agl<6) state.airToast=2;
    return;
  }
  if(state.onBus){ busAction(); return; }
  if(trains&&trainAction()) return;
  if(mrt&&mrtAction()) return;
  if(busAction()) return;
  const p=hero.group.position;
  if(!state.inVehicle&&aviation){ const c=aviation.nearest(p.x,p.y,p.z); if(c){ enterAircraft(c); return; } }
  if(!state.inVehicle){
    const cand=vehicleCandidate(p);
    if(!cand){ state.vehToast={t:2,text:'附近沒有可以上的車'}; return; }
    if(!takeVehicle(cand)) return;
    state.inVehicle=true; chase.reset();
    hero.setState('enterVehicle');
    if(cand.kind==='scooter'){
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
    const side=new THREE.Vector3(carClass==='bus'&&visual===carVisual?-2.6:-2.2,0,0).applyQuaternion(visual.group.quaternion);
    const nx=c.x+side.x, nz=c.z+side.z, gy=camGround(nx,nz);
    playerBody.setTranslation({x:nx,y:gy+1.0,z:nz},true);
    hero.group.position.set(nx,gy,nz);
  }
}
function updateHUD(){
  $('money').textContent=moneyLine(state.money);
  const hp=$('health'); if(hp){ hp.textContent='♥ '+Math.max(0,Math.round(state.health))+(state.armor>0?'　🛡 '+Math.round(state.armor):'');
    hp.style.color=state.health>50?'#ff8a7a':state.health>25?'#ffb03a':'#ff3b30'; }
  const stars=$('stars'), ws=wantedStyle(state.wanted,{flashing:!!state.wantedFlashing,t:performance.now()/1000});
  stars.textContent=ws.text; stars.style.opacity=ws.opacity; stars.style.color=ws.color;
  $('weapon').textContent='武器：'+(weapons?weapons.hudText():state.weapons[state.weapon])+'（1/2/3 切換）';
}
// health / wanted consequences: the stars used to rise with nobody coming,
// and health never moved. Police pursuit is src/police.js; busted/wasted
// cost money and put the hero back at the NTUT gate, stars cleared.
// r15 SA wanted: offences raise attention/stars through WantedSystem;
// minor scrapes and one unseen shot give NO star, 1-4 stars decay with
// time (faster unseen, HUD flashing), 5 stars never decay on their own.
let crimeToastT=0;
function reportCrime(kind,opts={}){
  if(state.noPolice) return {attention:0,gained:0};   // NOPOLICE cheat
  if(opts.witnessed===undefined)
    opts.witnessed=!!(police&&police.stats.nearest<110);
  const r=wantedSys.report(kind,opts);
  state.wanted=wantedSys.stars; state.wantedFlashing=wantedSys.flashing;
  const now=performance.now()/1000;
  if(r.gained>0)
    state.vehToast={t:3.5,text:'通緝 '+state.wanted+' 星！躲開警察視線，星星會慢慢消失'+(state.wanted>=5?'（5 星不會自己消，去噴漆廠）':'')};
  else if(state.wanted===0&&wantedSys.attention>=0.75&&now>crimeToastT){
    crimeToastT=now+9;
    state.vehToast={t:2.5,text:'警察注意你了，低調一點就沒事'};
  }
  updateHUD(); return r;
}
function addWanted(n,opts){
  // combat reports offence kinds ('shoot'/'punch'/'kill'/...); legacy
  // onWanted(0)=minor, onWanted(1)=serious; tools call addWanted(2) to
  // set up a pursuit directly
  if(typeof n==='string') return reportCrime(n,opts||{});
  if(n===0) return reportCrime('minor');
  if(n===1) return reportCrime('major');
  wantedSys.addStars(n); state.wanted=wantedSys.stars; updateHUD();
}
// ---- r16 cheat effects (codes in src/cheats.js) ----------------------------
function cheatToast(text){ state.vehToast={t:3.5,text:'作弊碼啟用：'+text}; }
// a clear spot in front of the player (camera heading on foot, vehicle
// heading when driving): not inside a building (down-ray hits a roof),
// not on water, not on a steep slope. Vehicles land nose-away, drivable.
function cheatSpot(dist){
  const p=state.flying&&aviation&&aviation.flying?aviation.flying.a.p
    :state.inVehicle?(state.vehicleKind==='scooter'?scooterVisual:carVisual).group.position
    :hero.group.position;
  const yaw=state.flying&&aviation&&aviation.flying
    ?aviation.flying.a.heading
    :state.inVehicle?yawOf((state.vehicleKind==='scooter'?scooterVisual:carVisual).group.quaternion)
    :Math.atan2(-Math.sin(state.camYaw),-Math.cos(state.camYaw));
  for(const d of [dist,Math.max(7,dist-5),dist+7,dist+15])
    for(const off of [0.85,-0.85,0.4,-0.4,0,Math.PI]){   // side-ahead first: dead-ahead hides behind street trees at spawn
      const a=yaw+off, x=p.x+Math.sin(a)*d, z=p.z+Math.cos(a)*d, gy=camGround(x,z);
      if(islandData&&!inTaipeiRect(x,z)&&islandWaterLevel(x,z)!==null) continue;
      let slope=0;
      for(const [dx,dz] of [[4,0],[-4,0],[0,4],[0,-4]])
        slope=Math.max(slope,Math.abs(camGround(x+dx,z+dz)-gy));
      if(slope>2.2) continue;
      const hit=world.castRay(new RAPIER.Ray({x,y:gy+45,z},{x:0,y:-1,z:0}),50,true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,undefined,playerCollider);
      if(hit&&gy+45-hit.timeOfImpact>gy+2.2) continue;   // roof/wall top: inside a building
      return {x,z,y:gy,yaw};
    }
  return null;
}
// r17: an aircraft summoned on a city street sits ON the road, nose along
// the road (Peter's r16 fighter ended up across Zhongxiao East Rd among
// the street trees, facing the buildings). Candidates run along the
// nearest carriageway centreline; the whole airframe footprint (nose,
// tail, wingtips) must be clear of roofs/walls, and the nose points the
// way with more clear road ahead. Falls back to cheatSpot off-network.
function cheatSpotAircraft(kind){
  const net=getNetwork(); if(!net) return null;
  const p=hero.group.position;
  // prefer a main road (Zhongxiao East Rd, not the campus service lane)
  let n=net.nearest(p.x,p.z,r=>r.main&&!r.bridge&&r.w>=12,220);
  if(!n.road||n.dist>90) n=net.nearest(p.x,p.z,r=>r.drivable&&!r.bridge,160);
  if(!n.road||n.dist>60||n.road.w<7) return null;
  const halfW=kind==='jet'?4.8:3.2, halfL=kind==='jet'?7.6:6.8;
  const clear=(x,z,yaw)=>{
    const gy=camGround(x,z), sx=Math.sin(yaw), cz=Math.cos(yaw);
    for(const [lx,lz] of [[0,0],[0,halfL],[0,-halfL],[halfW,-1.4],[-halfW,-1.4],[0,halfL+16]]){
      const px=x+sx*lz+cz*lx, pz=z+cz*lz-sx*lx;
      if(islandData&&!inTaipeiRect(px,pz)&&islandWaterLevel(px,pz)!==null) return false;
      const hit=world.castRay(new RAPIER.Ray({x:px,y:gy+45,z:pz},{x:0,y:-1,z:0}),50,true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,undefined,playerCollider);
      if(hit&&gy+45-hit.timeOfImpact>gy+2.2) return false;
    }
    return true;
  };
  for(const along of [16,-16,30,-30,46,-46,64,-64])
    for(const sgn of [1,-1]){
      const x=n.px+n.dirX*along, z=n.pz+n.dirZ*along;
      const yaw=Math.atan2(n.dirX*sgn,n.dirZ*sgn);
      if(Math.hypot(x-p.x,z-p.z)<9) continue;   // not on top of the player
      if(clear(x,z,yaw)) return {x,z,y:camGround(x,z),yaw};
    }
  return null;
}
function cheatLookAt(spot){   // turn the on-foot camera to the summoned vehicle
  if(state.inVehicle||state.flying) return;
  const h=hero.group.position;
  state.camYaw=Math.atan2(-(spot.x-h.x),-(spot.z-h.z));
}
function summonAircraft(kind,label){
  if(!aviation){ cheatToast(label+'（飛機系統未載入）'); return; }
  const spot=cheatSpotAircraft(kind)||cheatSpot(kind==='jet'?12:10);
  if(!spot){ cheatToast(label+'失敗：前方沒有空地，換個開闊處再試'); return; }
  const c=aviation.add(kind,spot.x,spot.z,spot.yaw,spot.y);
  c.cheat=true; cheatCraft.push(c);
  while(cheatCraft.length>4){ const old=cheatCraft.shift();
    if(old!==aviation.flying){ old.hidden=true; old.obj.visible=false;
      old.body.setEnabled(false);
      const i=aviation.craft.indexOf(old); if(i>=0) aviation.craft.splice(i,1);
      scene.remove(old.obj); } }
  cheatLookAt(spot);
  cheatToast(label+'已召喚到前方，按 E 駕駛');
}
function summonGround(type,label,color){
  const spot=cheatSpot(type==='tank'?10:type==='sports'?8:6);
  if(!spot){ cheatToast(label+'失敗：前方沒有空地，換個開闊處再試'); return; }
  const v=mergeVehicleVisual(type==='scooter'?buildScooter({color,sport:true})
    :buildParkedCar({type,color}));
  v.group.position.set(spot.x,spot.y+0.02,spot.z); v.group.rotation.y=spot.yaw;
  scene.add(v.group);
  const e=addParked(v,type==='scooter'?'scooter':'car',type);
  trackLeft(e);
  cheatLookAt(spot);
  cheatToast(label+'已召喚到前方，按 E 上車');
}
function applyCheat(cheat){
  switch(cheat.id){
    case 'fighter': summonAircraft('jet','戰鬥機'); break;
    case 'heli': summonAircraft('heli','直升機'); break;
    case 'nostar':
      wantedSys.clear(); state.wanted=0; state.wantedFlashing=false;
      if(police) police.clear();
      cheatToast('通緝星星已消除'); break;
    case 'fullhealth': case 'hesoyam':
      state.health=100; state.armor=100;
      if(cheat.id==='hesoyam') state.money+=250000;
      cheatToast(cheat.label); break;
    case 'money': state.money+=10000; cheatToast('金錢 +$10,000（現有 $'+state.money+'）'); break;
    case 'weapons':
      if(weapons) WEAPONS.forEach((w,i)=>{ if(w.mag){ weapons.ammo[i]=w.mag; weapons.reserve[i]=999; } });
      cheatToast('武器彈藥全滿（1/2/3 切換）'); break;
    case 'sportscar': summonGround('sports','跑車',0xd4243a); break;
    case 'motorbike': summonGround('scooter','機車',0x2456c8); break;
    case 'tank': summonGround('tank','坦克',0x4a5638); break;
    case 'godmode':
      state.godMode=!state.godMode;
      cheatToast('無敵模式 '+(state.godMode?'開':'關')); break;
    case 'nopolice':
      state.noPolice=!state.noPolice;
      if(state.noPolice){ wantedSys.clear(); state.wanted=0; if(police) police.clear(); }
      cheatToast('警察不追 '+(state.noPolice?'開':'關')); break;
    case 'repair':
      if(carDamage) carDamage.repair();
      if(combat){ combat.repairPlayer('car'); combat.repairPlayer('scooter'); }
      state.carFlooded=false; cheatToast('車輛已修好'); break;
    case 'day': state.hour=12; cheatToast('切換白天'); break;
    case 'night': state.hour=22.5; cheatToast('切換夜晚'); break;
    case 'starup':
      state.noPolice=false;
      wantedSys.addStars(1); state.wanted=wantedSys.stars;
      cheatToast('通緝 +1 星（現 '+state.wanted+' 星）'); break;
    default: cheatToast(cheat.label);
  }
  updateHUD();
}
function damagePlayer(amount,cause){
  if(state.godMode) return;   // GODMODE cheat
  if(state.flying||state.onTrain||state.onMrt||amount<=0) return;
  if(state.armor>0){ const absorbed=Math.min(state.armor,amount*0.6);
    state.armor-=absorbed; amount-=absorbed; }
  state.health=Math.max(0,state.health-amount); updateHUD();
  if(state.health<=0) wasted(cause);
}
function endRun(kind){
  const fine=kind==='busted'?bustedFine(state.wanted,state.money):wastedFine(state.money);
  state.money-=fine; state.wanted=0; wantedSys.clear(); state.wantedFlashing=false;
  state.health=100; state.escapeT=0;
  if(police) police.clear();
  if(state.inVehicle) toggleVehicle();
  state.vehToast={t:4,text:(kind==='busted'?'被警察逮捕':'陣亡')+'，罰款 $'+fine+'，回到北科大校門口'};
  teleportTo(7,7); updateHUD();
}
const busted=()=>endRun('busted');
const wasted=()=>endRun('wasted');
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
// outside the Taipei street data: the nearest named road of the island tiles
// and the town or village it is in (map.bin labels); refreshed every 0.4 s
let placeCache={t:0,x:1e9,z:1e9,text:''};
function islandPlaceText(x,z){
  if(!island) return '台灣';
  const now=performance.now();
  if(now-placeCache.t<400&&Math.hypot(x-placeCache.x,z-placeCache.z)<30) return placeCache.text;
  let place='';
  const m=islandData.map;
  if(m){ let best=8000*8000;
    for(const l of m.labels){ if(l.kind>4) continue; const d=(l.x-x)**2+(l.z-z)**2; if(d<best){ best=d; place=l.name; } } }
  const r=island.nearestRoad(x,z,150,true);
  const road=r?(Math.hypot(r.x-x,r.z-z)<12?r.name:'最近 '+r.name+' '+Math.round(Math.hypot(r.x-x,r.z-z))+' m'):'';
  const text=[place,road].filter(Boolean).join('・')||'台灣';
  placeCache={t:now,x,z,text};
  return text;
}
function updateLandmarks(x,z,y=0){
  const lat=ORIGIN.lat - z/110574, lon=ORIGIN.lon + x/(111320*Math.cos(ORIGIN.lat*Math.PI/180));
  $('landmarks').innerHTML=LANDMARKS.map(([name,la,lo])=>{
    const km=Math.hypot((lo-lon)*111.32*Math.cos(ORIGIN.lat*Math.PI/180),(la-lat)*110.574);
    return landmarkLine(name,km);
  }).join('<br>');
  // no district data in the map files, so only the road name (the old text
  // always said 台北市大安區, even at 台北車站)
  let nr=nearestRoad(x,z); const net=getNetwork();
  // up on an elevated road: its name, not the street underneath
  let onDeck=false;
  if(net&&y>3){ const up=net.nearest(x,z,r=>r.name&&r.drivable&&r.bridge,40); if(up.road&&up.dist<=up.road.w/2+2){ nr=up; onDeck=true; } }
  // past the edge of the Taipei street data the island tiles name the place
  const outside=!onDeck&&!inCityRect(x,z,10);
  const A=CCK.area, base=x>A.x0&&x<A.x1&&z>A.z0&&z<A.z1;
  let txt = base ? CCK.name : outside ? islandPlaceText(x,z)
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
let minimapCanvas=null, minimapOrigin=null, islandMini=null;
function setMinimapIsland(){ if(islandData) islandMini=new IslandMinimap(islandData,MM_PX); }
function buildMinimap(){
  const net=getNetwork(); if(!net) return;
  const b=net.bounds, pad=60;
  const minX=b.minX-pad, minZ=b.minZ-pad;
  const W=Math.ceil((b.maxX-minX+pad)*MM_PX), H=Math.ceil((b.maxZ-minZ+pad)*MM_PX);
  const cv=document.createElement('canvas'); cv.width=W; cv.height=H;
  const g=cv.getContext('2d');
  // ground colour only over the street data; past it the island layer underneath shows
  g.fillStyle='#3a3d40'; g.fillRect((CITY_RECT.minX-minX)*MM_PX,(CITY_RECT.minZ-minZ)*MM_PX,(CITY_RECT.maxX-CITY_RECT.minX)*MM_PX,(CITY_RECT.maxZ-CITY_RECT.minZ)*MM_PX);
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
function drawMinimap(x,z,yaw,heading=yaw+Math.PI){
  const cv=$('minimap'), g=cv.getContext('2d'), S=cv.width;
  // flying: the radar zooms out with height and speed
  const fa=state.flying&&aviation.flying.a, scale=S/(fa?900+Math.min(2600,Math.max(0,fa.p.y)*4+fa.speed*5):900);
  g.clearRect(0,0,S,S);
  g.save(); g.translate(S/2,S/2); g.rotate(yaw);
  g.fillStyle='#2b2e31'; g.fillRect(-S,-S,S*2,S*2);
  if(islandMini){
    islandMini.update(x,z,performance.now());
    if(islandMini.cv){ const k=scale/MM_PX; g.drawImage(islandMini.cv,(islandMini.minX-x)*scale,(islandMini.minZ-z)*scale,islandMini.cv.width*k,islandMini.cv.height*k); }
  }
  if(minimapCanvas){
    const k=scale/MM_PX;
    g.drawImage(minimapCanvas,(minimapOrigin.minX-x)*scale,(minimapOrigin.minZ-z)*scale,
      minimapCanvas.width*k,minimapCanvas.height*k);
  }
  if(aviation) drawAirport(g,aviation.mapInfo,(px,pz)=>[(px-x)*scale,(pz-z)*scale],scale,{...aviation.live(),upright:yaw});
  // island MRT / light-rail stations on the minimap (r14: they were missing,
  // so a player outside the NTUT metro area had no way to find an entrance):
  // white disc, line-colour ring, nearest one ringed in yellow
  if(mrt&&mrt.stations){
    let nearest=null, nd=1e18;
    for(const S of mrt.stations){
      const dx=S.p.x-x, dz=S.p.z-z, d2=dx*dx+dz*dz;
      if(d2>650*650) continue;
      if(d2<nd){ nd=d2; nearest=S; }
      const X=dx*scale, Y=dz*scale;
      g.fillStyle='#fff'; g.strokeStyle='#'+S.line.color.toString(16).padStart(6,'0'); g.lineWidth=4;
      g.beginPath(); g.arc(X,Y,8,0,7); g.fill(); g.stroke();
      g.fillStyle=g.strokeStyle; g.beginPath(); g.arc(X,Y,3,0,7); g.fill();
    }
    if(nearest&&nd>60*60){
      const X=(nearest.p.x-x)*scale, Y=(nearest.p.z-z)*scale;
      g.strokeStyle='#ffd83d'; g.lineWidth=3;
      g.beginPath(); g.arc(X,Y,13+2*Math.sin(performance.now()/280),0,7); g.stroke();
    }
  }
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
  // the map turns with the camera (up = where the camera looks); the arrow is
  // the way the player (or vehicle) faces, N sits on the rim where north is
  g.save(); g.translate(S/2,S/2); g.rotate(Math.PI-(heading-yaw));
  g.fillStyle='#fff'; g.strokeStyle='#000'; g.lineWidth=2;
  g.beginPath(); g.moveTo(0,-13); g.lineTo(-8,10); g.lineTo(0,5); g.lineTo(8,10);
  g.closePath(); g.fill(); g.stroke(); g.restore();
  const nr=S/2-20, nx=S/2+nr*Math.sin(yaw), ny=S/2-nr*Math.cos(yaw);
  g.fillStyle='rgba(0,0,0,0.6)'; g.beginPath(); g.arc(nx,ny,14,0,7); g.fill();
  g.fillStyle='#fff'; g.font='bold 20px sans-serif'; g.textAlign='center'; g.textBaseline='middle'; g.fillText('N',nx,ny+1);
  g.textAlign='left'; g.textBaseline='alphabetic';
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
  if(ambientPop) ambientPop.setQuality(q);
  if(streetFurniture) streetFurniture.setQuality(q);
  if(life) life.setQuality(q);
  if(poi) poi.setQuality(q);
  if(q==='low'){ state.postfx=false; $('postfx').checked=false; }
  scene.traverse(o=>{ if(o.material) o.material.needsUpdate=true; });
}

function registerOccluder(group){
  const mats=[];
  group.traverse(o=>{ if(o.isMesh&&o.material){ o.material=o.material.clone();
    mats.push({m:o.material,opacity:o.material.opacity??1,transparent:o.material.transparent}); }});
  occluders.push({group,mats,faded:false});
}
function unregisterOccluder(group){
  const i=occluders.findIndex(o=>o.group===group); if(i<0) return;
  for(const m of occluders[i].mats){ m.m.opacity=m.opacity; m.m.transparent=m.transparent; }
  occluders.splice(i,1);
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
// the loading screen names the step it is on, so a load that hangs shows where
const stage=t=>{ const el=$('loading'); if(el) el.textContent='載入北科大周邊…（'+t+'）\n'+BUILD_LABEL; const bs=$('buildStamp'); if(bs) bs.textContent=BUILD_LABEL; };
async function init(){
  stage('物理引擎');
  try{ const a=(await (await fetch('data/chunks/index.json')).json()).areaBoundsMeters; if(a) Object.assign(CITY_RECT,a); }
  catch(e){ console.warn('chunk index unavailable:',e); }
  await RAPIER.init();
  const hdriReady=loadHDRIs();
  stage('街道資料');
  try{ await loadNetwork(); }catch(e){ console.warn('street network unavailable:',e); }
  buildMinimap();
  if(getNetwork()){ roadGraph=new RoadGraph(getNetwork()); }
  bigMap=new BigMap({getNetwork,landmarks:LANDMARKS,project:projectLL,area:CITY_RECT});
  const base=buildBase(scene,CITY_RECT,TERRAIN.baseMargin);
  lampHeads=base.lampHeads; trafficLights=base.trafficLights; lampGlow=base.lampGlow;
  world=new RAPIER.World({x:0,y:-9.81,z:0});
  world.timestep=1/60;
  // floating origin: the physics world is re-centred on the player (src/physorigin.js)
  installPhysicsOrigin(RAPIER,world);
  // ground collider follows the player (src/physics/worldGround.js); the old
  // fixed ±1200 m box let the car fall out of the world past 1.2 km
  ground=createFollowGround(RAPIER,world); baseGround=base.ground;
  // hills outside the street data (src/terrain.js): drawn mesh + heightfield
  setFlatArea(getNetwork()&&getNetwork().bounds);
  setBaseSquare(CITY_RECT,TERRAIN.baseMargin);   // the city's paving plane: only over its own data
  stage('台北地形');
  await loadDem();
  stage('全台灣地圖資料');
  // the whole island (tools/build-island.mjs): heights, land cover, OSM tiles
  try{ islandData=await new IslandData().load(); setIslandData(islandData);
    // fields past the street data only where OSM has farmland, grass or woods; elsewhere town ground
    const GREEN=new Set(['forest','scrub','farm','grass','park'].map(n=>LANDCOVER.indexOf(n)));
    setOutskirtsLand((x,z)=>GREEN.has(islandData.landAt(x,z))?1:0,TERRAIN.far); }
  catch(e){ islandData=null; console.warn('island data unavailable:',e); }
  if(islandData) islandData.loadMap().then(()=>{ if(bigMap&&bigMap.setIsland) bigMap.setIsland(islandData); setMinimapIsland(); }).catch(e=>console.warn('island map unavailable:',e));
  terrain=new Terrain(scene,RAPIER,world);
  for(const c of base.colliders){ const e=c.trimesh?addColliderTrimesh(c):addColliderBox(c); if(c.ground) groundHandles.add(e.collider.handle); }
  groundHandles.add(ground.body.collider(0).handle);
  streamer=new CityStreamer(scene,{onColliders:setChunkColliders});
  // MRT stations under the street (src/metro.js, data from tools/build-metro.mjs)
  stage('捷運地下站');
  const metroData=await loadMetro();
  if(metroData){
    metro=new Metro(metroData); metro.build(); metro.addTo(scene); metro.addColliders(RAPIER,world);
    streamer.keepClear=(x,z,r)=>metro.blocked(x,z,r);
    for(const m of [...Object.values(streamer.surfMats),streamer.markMat,streamer.surfFarMat,base.ground.material]) punchHoles(m);
    metro.setHoles();
    trains=new Trains(metro,metroData); trains.addTo(scene);
    const mi=metroMapInfo(metroData,trains); addMetroToMinimap(mi); if(bigMap) bigMap.setMetro(mi);
  }
  // the island MRT and light rail lines (src/mrt.js, data from tools/build-mrt.mjs);
  // the stations src/metro.js already builds round NTUT are left to it
  try{
    stage('全台捷運路線');
    const md=await (await fetch('data/mrt.json')).json();
    const oldSt=metroData?metroData.stations:[];
    const covered=(L,x,z)=>oldSt.some(o=>Math.hypot(o.c[0]-x,o.c[1]-z)<260&&o.lines.includes(L.id.split('-')[0]));
    mrt=new Mrt(md,{groundAt:camGround,cityRect:(x,z)=>inCityRect(x,z,40),skipStation:(L,st,x,z)=>covered(L,x,z)});
    mrt.addTo(scene); mrt.addColliders(RAPIER,world);
    if(bigMap&&bigMap.setMrt) bigMap.setMrt(mrt.lines);
  }catch(e){ console.warn('island MRT unavailable:',e); }
  // Songshan airport, airliners, the player's helicopters and fighter (src/aviationGame.js)
  aviation=new Aviation(scene,RAPIER,world);
  { const pad=AIRPORT.cityPad, kc=streamer.keepClear;   // no trees or props on the city helipad
    streamer.keepClear=(x,z,r)=>Math.hypot(x-pad.x,z-pad.z)<16+r||(kc?kc(x,z,r):false); }
  if(bigMap) bigMap.setAirport(aviation.mapInfo,()=>aviation.live());
  // the 清泉崗 aircraft sit on the island ground once the terrain collider covers them
  if(islandData) aviation.ground={height:camGround,
    ready:(x,z)=>!!(terrain&&terrain.collider)&&Math.abs(x-terrain.cx)<800&&Math.abs(z-terrain.cz)<800&&islandData.loadedAround(x,z,64)};
  if(islandData){
    island=new Island(scene,RAPIER,world,islandData,{heightAt,
      exclude:(x,z)=>inCityRect(x,z)||aviation.airport.near(x,z,12),
      cityDeck:cityDeckNear(),
      facadeMat:streamer.facadeMat,roofMat:streamer.roofMat});
    island.hidden=hiddenGround;
    if(mrt) island.keepClear=(x,z,p,ox,oz)=>mrt.inStation(x,z,p,ox,oz);
    // underground entrance shafts: street surfaces leave the opening out
    for(const m of [island.groundMat,island.roadMat,island.pavedMat,island.detailMat,terrain?terrain.mat:null])
      if(m) punchHoles(m);
  }
  stage('建築');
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
  stage('車輛模型');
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
  sedanGeom=geom;
  scene.add(carVisual.group);
  ({body:carBody,phys:carPhys}=createCar(RAPIER,world,geom,HANDLING.sedan,{x:14,y:0,z:12.8,yaw:-1.724}));
  carVisual.yOffset=carPhys.yc;
  carPhys.surfaceAt=surfaceForCar;
  carDamage=new VehicleDamage(scene,carVisual);
  // rideable sport scooter beside the NTUT gate (2-wheel Rapier vehicle)
  scooterVisual=mergeVehicleVisual(buildScooter({color:0xc23a2a,sport:true}));
  scene.add(scooterVisual.group);
  // r15: src/vehicle/scooterPhysics.js (the old lockRotations(false,true,
  // false) locked ALL rotation in Rapier -- A/D could not turn the bike)
  ({body:scooterBody,controller:scooterController,phys:scooterPhys}
    =createScooter(RAPIER,world,{x:11,y:0.9,z:7.4}));
  // guns, shots and what they break (src/weapons.js, src/combat.js, src/fx.js)
  fx=new FX(scene);
  weapons=new PlayerWeapons(hero); weapons.set(state.weapon);
  combat=new Combat({scene,world,RAPIER,fx,playerCollider,
    npcs:()=>ambientPop?npcs.concat(ambientPop.npcs.filter(n=>!n.gone)):npcs,
    get traffic(){ return {cars:[...(traffic?traffic.cars:[]),
      ...(ambientPop?ambientPop.cars.filter(c=>!c.gone):[]),
      ...(police?police.units:[])]}; },
    parked:()=>ambientPop?parked.concat(ambientPop.parked.filter(e=>!e.gone)):parked,
    breakables:(x,z,r)=>streamer?streamer.breakables(x,z,r):[],
    player:{car:{body:carBody,get visual(){ return carVisual; },get damage(){ return carDamage; }},scooter:{body:scooterBody,get visual(){ return scooterVisual; }}},
    heroPos:()=>state.inVehicle?(state.vehicleKind==='scooter'?scooterVisual:carVisual).group.position:hero.group.position,
    onWanted:(n,opts)=>addWanted(n,opts),
    onPlayerBlast:(pos,k)=>{ if(state.flying) return;
      if(state.inVehicle){ damagePlayer(18*k,'blast'); return; }
      hero.setState('hit'); damagePlayer(38*k,'blast'); if(grounded){ vy=3+4*k; grounded=false; } },
    onPlayerVehicleExploded:kind=>{ if(state.inVehicle&&state.vehicleKind===kind) toggleVehicle(); }});
  if(aviation) jetWeapons=new JetWeapons({scene,world,RAPIER,fx,combat,aviation});
  for(let i=0;i<carBody.numColliders();i++) combat.register(carBody.collider(i),{kind:'playercar'});
  for(let i=0;i<scooterBody.numColliders();i++) combat.register(scooterBody.collider(i),{kind:'playerscooter'});
  const spots=curbSpots(SPAWN.x,SPAWN.z,260,26).filter(p=>Math.hypot(p.x-14,p.z-11.8)>9);
  const pick=[]; for(const p of spots){ if(pick.every(q=>Math.hypot(q.x-p.x,q.z-p.z)>14)) pick.push(p); if(pick.length>=21) break; }
  spawnParked(pick.filter(p=>!(metro&&metro.blocked(p.x,p.z,2.5))).slice(0,8)); spawnNPCs(); buildDebug(); setupPost();
  for(const n of npcs) registerOccluder(n.c.group);
  traffic=new Traffic(scene,24,SPAWN,{keepClear:metro?(x,z,r)=>metro.blocked(x,z,r):null});
  trafficLights=traffic.lights;
  // island-wide ambient population: traffic, pedestrians and kerbside
  // parking follow the player everywhere outside the Taipei data rect
  // (inside it the city traffic/NPCs above already do the job)
  ambientPop=new AmbientPopulation(scene,{islandData,
    groundY:(x,z)=>camGround(x,z),
    exclude:(x,z)=>inCityRect(x,z,10)});
  ambientPop.setQuality(state.quality);
  police=new Police(scene,{
    groundAt:(x,z)=>camGround(x,z),
    spawnPoint:(focus,ang,dist)=>{
      const tx=focus.x+Math.sin(ang)*dist, tz=focus.z+Math.cos(ang)*dist;
      if(inCityRect(tx,tz,60)){ const r=nearestCityRoad(tx,tz); return r?{x:r.x,z:r.z,yaw:r.yaw}:null; }
      const r=island?island.nearestRoad(tx,tz,150):null;
      return r?{x:r.x,z:r.z,yaw:r.yaw}:null;
    },
    obstacle:u=>{
      const y=camGround(u.x,u.z)+1.0, fx=Math.sin(u.yaw), fz=Math.cos(u.yaw);
      const probe=(sx,sz)=>{ const h=world.castRay(new RAPIER.Ray(
        {x:u.x+fx*2.6+sx,y,z:u.z+fz*2.6+sz},{x:fx,y:0,z:fz}),6.5,true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,undefined,playerCollider);
        return h?h.timeOfImpact:99; };
      const c=probe(0,0); if(c>3.5) return 0;   // only veer for truly close walls, not the far side of the street
      const l=probe(fz*2.2,-fx*2.2), r=probe(-fz*2.2,fx*2.2);
      return l>r?-1:1;
    }});
  // street furniture (lamps/trees/sidewalks/crossings) + economy
  // (missions, Pay 'n' Spray, pickups) follow the player island-wide
  streetFurniture=new StreetFurniture(scene,{islandData,
    groundY:(x,z)=>camGround(x,z),
    exclude:(x,z)=>inCityRect(x,z,0),
    keepClear:(x,z)=>!!((mrt&&mrt.inStation(x,z))||(metro&&metro.blocked(x,z,2.5))),
    quality:state.quality});
  // street life: bus stops + scheduled bus, neon signs, night markets
  // (src/life.js; behaviour + bus service in src/ambient.js)
  life=new LifeSystem(scene,{ambient:ambientPop,
    groundY:(x,z)=>camGround(x,z),
    exclude:(x,z)=>inCityRect(x,z,0),
    quality:state.quality});
  economy=new Economy(scene,{
    groundAt:(x,z)=>camGround(x,z),
    roadPoint:(x,z)=>{
      if(inCityRect(x,z,60)){ const r=nearestCityRoad(x,z); return r?{x:r.cx,z:r.cz,w:r.w,yaw:r.yaw}:null; }
      const r=island?island.nearestRoad(x,z,420):null;
      return r?{x:r.x,z:r.z,w:14,yaw:r.yaw}:null;
    }});
  // enterable POI facilities (convenience stores, gas stations, hospital/
  // school/temple/station entrance lobbies, generic airport terminals)
  poi=new PoiFacilities(scene,{islandData,
    groundAt:(x,z)=>camGround(x,z),
    roadPoint:(x,z,maxR=420)=>{
      if(inCityRect(x,z,60)){ const r=nearestCityRoad(x,z); return r?{x:r.x,z:r.z,cx:r.cx,cz:r.cz,w:r.w,yaw:r.yaw}:null; }
      const r=island?island.nearestRoad(x,z,maxR):null;
      return r?{x:r.x,z:r.z,cx:r.x,cz:r.z,w:14,yaw:r.yaw}:null;
    },
    exclude:(x,z)=>!!((aviation&&aviation.airport.near(x,z,60))||(mrt&&mrt.inStation(x,z))),
    cityRect:CITY_RECT});
  poi.addColliders(RAPIER,world);
  poi.setQuality(state.quality);
  if(bigMap&&bigMap.setEconomy) bigMap.setEconomy(()=>[...(economy?economy.mapPoints():[]),...(poi?poi.mapPoints():[])]);
  loadTrafficModels().then(()=>{ traffic.useModels(); if(ambientPop) ambientPop.useModels(); });
  window.__hdriReady=hdriReady;
  // the Kenney cars parked along the curb can be taken with E too
  window.__assetsReady=loadKenneyCars(scene,pick.slice(8,21),k=>{
    const wheels=WHEELS.map(n=>k.model.getObjectByName(n)), ok=wheels.every(Boolean);
    addParked({group:k.group,length:k.length,width:k.width,
      skin:{wheels:ok?wheels:[],wheelBaseY:ok?wheels.map(w=>w.position.y):null,type:'kenney',length:k.length,width:k.width}},'car','kenney');
  }).then(n=>{ state.kenneyCars=n; });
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
    if(state.money>=cost){ state.money-=cost; carDamage.repair(); if(combat) combat.repairPlayer('car'); state.carFlooded=false; updateHUD(); }
  });
  updateHUD(); applyTimecycle();
  $('loading').style.display='none';
  const shotName=params.get('shot');
  if(shotName){ await renderShot(shotName); return; }
  window.__game={state,hero,playerBody,world,RAPIER,metro,trains,bigMap,aviation,get jetWeapons(){ return jetWeapons; },groundHandles,playerCollider,charController,carBody,carPhys,chase,carDamage,scooterBody,scooterController,renderer,scene,camera,
    streamer,traffic,WORLD_SCALE,ready:true,get island(){ return island; },islandData,terrain,teleportTo,heightAt,landAt,npcs,parked,get combat(){ return combat; },get mrt(){ return mrt; },weapons,fx,vehicleCandidate,get carVisual(){ return carVisual; },get scooterVisual(){ return scooterVisual; },
    buildLabel:BUILD_LABEL,get ambient(){ return ambientPop; },get police(){ return police; },get economy(){ return economy; },get streetFurniture(){ return streetFurniture; },get poi(){ return poi; },get life(){ return life; },get vehicleType(){ return vehicleType; },addWanted,reportCrime,wantedSys,applyCheat,cheatMatcher,CHEAT_HELP,get scooterPhys(){ return scooterPhys; },damagePlayer,busted,takeVehicle,setCarClass,get carClass(){ return carClass; },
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
  if(ground) ground.follow(cx,cz);   // the drawn base ground under the camera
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
let prevVel=new THREE.Vector3(), prevScooterVel=new THREE.Vector3();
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
  if(mrt){ mrt.update(dt,camera.position);
    if(mrt.ride&&!state.onMrt) mrtBoarded();
    if(mrt.wait&&state.mrtWaitAt&&Math.hypot(hero.group.position.x-state.mrtWaitAt.x,hero.group.position.z-state.mrtWaitAt.z)>6) mrt.cancelWait(); }
  if(state.onMrt&&mrt&&mrt.ride){
    // in the car: walk along it, the view turns with the train
    const f=(keys.has('KeyW')?1:0)-(keys.has('KeyS')?1:0), s=(keys.has('KeyD')?1:0)-(keys.has('KeyA')?1:0);
    const sin=Math.sin(state.camYaw), cos=Math.cos(state.camYaw);
    let mx=(-sin*f+cos*s), mz=(-cos*f-sin*s); const ml=Math.hypot(mx,mz)||1;
    if(f||s){ mx=mx/ml*TRAIN.walk; mz=mz/ml*TRAIN.walk; } else { mx=0; mz=0; }
    speed=Math.hypot(mx,mz);
    const p=mrt.walk(dt,mx,mz), turn=wrapAngle(p.carYaw-state.mrtYaw);
    state.camYaw+=turn; state.mrtYaw=p.carYaw;
    if(speed>0.1) state.mrtHeroRel=Math.atan2(mx,mz)-p.carYaw;
    playerBody.setNextKinematicTranslation({x:p.x,y:p.y+0.95,z:p.z});
    hero.group.position.set(p.x,p.y,p.z); hero.group.rotation.y=p.carYaw+state.mrtHeroRel;
    hero.animate(dt,speed,true,false,{});
  } else if(state.onTrain&&trains&&trains.ride){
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
  } else if(state.onBus){
    // passenger: the hero rides inside the service bus (hidden, dark
    // windows), camera follows on the normal on-foot spring arm
    const car=ambientPop?ambientPop.busCar():null;
    if(car&&!car.gone){
      hero.group.position.set(car.x,car.y+0.4,car.z);
      hero.group.rotation.y=Math.atan2(car.hx,car.hz);
      playerBody.setNextKinematicTranslation({x:car.x,y:car.y+1.35,z:car.z});
      speed=car.speed;
    }else{
      state.onBus=false;
      if(ambientPop) ambientPop.playerRidingBus=false;
      hero.group.visible=true; playerCollider.setEnabled(true);
    }
  } else if(state.flying){
    // flying: src/flight.js through src/aviationGame.js (stepped below)
    speed=aviation.flying.a.speed;
  } else if(!state.inVehicle){
    const sprint=keys.has('ShiftLeft')||keys.has('ShiftRight');
    // swimming in a pond: slower, no jump, body sinks to the shoulders
    const pb=playerBody.translation();
    const wl=islandWaterLevel(pb.x,pb.z);
    const swimming=!!swimWaterAt(pb.x,pb.z,streamer?streamer.waterBodies:[])||(wl!==null&&pb.y<wl+1.3);
    state.swimming=swimming;
    const aiming=state.weapon>0&&!swimming&&!climbing&&(state.aimHeld||state.aimHoldT>0);
    state.aiming=aiming;
    const sp=swimming?(sprint?3.0:1.8):aiming?2.3:sprint?7.2:3.6;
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
    const mrtAcc=mrt?mrt.accessAt(pt0.x,pt0.y-0.95,pt0.z):null;
    state.mrtAcc=mrtAcc;
    const underground=!!(metro&&metro.walkerMode(pt0.x,pt0.y-0.95,pt0.z))||!!(mrtAcc&&mrtAcc.walkerExcludeGround);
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
    // standing on an escalator carries the walker (island MRT + NTUT metro)
    const escVel=(mrtAcc&&mrtAcc.escalatorVel)||(metro?metro.escalatorAt(pt0.x,pt0.y-0.95,pt0.z)?.vel:null);
    // (grounded can read false on the 30-degree slope; feet-on-floor counts)
    const onEscFloor=mrtAcc&&mrtAcc.floorY!==undefined&&Math.abs((pt0.y-0.95)-mrtAcc.floorY)<0.45;
    if(escVel&&(grounded||onEscFloor)){ desired.x+=escVel.x*dt; desired.y+=escVel.y*dt; desired.z+=escVel.z*dt; }
    charController.computeColliderMovement(playerCollider,desired,undefined,undefined,walkFilter);
    const mv=charController.computedMovement();
    const t=playerBody.translation();
    const floor=walkFloor(t.x+mv.x,t.z+mv.z);
    const nt={x:t.x+mv.x,y:underground?t.y+mv.y:Math.max(floor,t.y+mv.y),z:t.z+mv.z};
    playerBody.setNextKinematicTranslation(nt);
    const wasGrounded=grounded, fallVy=vy;
    grounded=charController.computedGrounded()||(!underground&&nt.y<=floor+0.01);
    if(grounded&&!wasGrounded&&fallVy<-2.5) hero.setState('land');
    if(grounded&&!wasGrounded&&fallVy<-9&&!swimming) damagePlayer((-fallVy-9)*6,'fall');
    if(grounded&&vy<0) vy=0;
    hero.group.position.set(nt.x,nt.y-0.95-(swimming?1.25:0),nt.z);
    if(aiming) hero.group.rotation.y=state.camYaw+Math.PI;
    else if(speed>0.1) hero.group.rotation.y=Math.atan2(mx,mz);
    hero.animate(dt,speed,grounded,aiming,{swimming});
    if(!swimming) handleWeapons(dt,grounded);
    aimArm();
    }
  } else {
    const isScooter=state.vehicleKind==='scooter';
    const enginePower=carDamage.health<=0?0:carDamage.health<30?0.45:1;
    if(isScooter){
      scooterPhys.step(dt,{throttle:keys.has('KeyW')?1:0,brake:keys.has('KeyS')?1:0,
        steer:(keys.has('KeyA')?1:0)-(keys.has('KeyD')?1:0),handbrake:keys.has('Space')});
      steer=scooterPhys.steerAngle;
      speed=Math.abs(scooterPhys.speed);
    }else{
      // driven into a pond: the engine floods and stops
      const cb=carBody.translation();
      const cwl=islandWaterLevel(cb.x,cb.z);
      if(swimWaterAt(cb.x,cb.z,streamer?streamer.waterBodies:[])||(cwl!==null&&cb.y<cwl+0.4)){ state.carFlooded=true; carDamage.health=Math.max(0,carDamage.health-dt*4); }
      carPhys.enginePower=state.carFlooded?0:enginePower;
      carPhys.step(world.timestep,{
        throttle:keys.has('KeyW')?1:0, brake:keys.has('KeyS')?1:0,
        steer:(keys.has('KeyA')?1:0)-(keys.has('KeyD')?1:0), handbrake:keys.has('Space') });
      speed=Math.abs(carPhys.forwardSpeed);
    }
    // r15: speeding alone is not a crime (SA) -- no random star
    hero.group.position.copy(activeVisual.group.position);
    if(isScooter){
      hero.group.position.y+=0.52;
      hero.group.quaternion.copy(scooterVisual.group.quaternion);
      hero.animate(dt,speed,true,false,{riding:true});
    }
  }
  if(aviation){
    const k=c=>keys.has(c)?1:0, kind=state.flying?aviation.flying.kind:null;
    // r17 aircraft keys: A/D steer on the ground / roll in the air,
    // Q/E and Left/Right are the rudder (nose left/right), Space/Shift
    // throttle up / brake-then-reverse on the ground, W/S (or Up/Down)
    // pitch. E still exits, but only once parked (toggleVehicle).
    const rudder=(k('KeyE')+k('ArrowRight'))-(k('KeyQ')+k('ArrowLeft'));
    const input=kind==='heli'?{fwd:(k('KeyW')+k('ArrowUp'))-(k('KeyS')+k('ArrowDown')),turn:(k('KeyD')-k('KeyA'))+rudder,up:k('Space')-Math.max(k('ShiftLeft'),k('ShiftRight'))}
      :kind==='jet'||kind==='liner'?{pitch:(k('KeyW')+k('ArrowUp'))-(k('KeyS')+k('ArrowDown')),roll:k('KeyD')-k('KeyA'),yaw:Math.max(-1,Math.min(1,rudder)),thr:k('Space')-Math.max(k('ShiftLeft'),k('ShiftRight')),gear:!!state.gearPress}:{};
    state.gearPress=false;
    for(const ev of aviation.update(dt,input,focus))
      if(ev.craft===aviation.flying){ state.crashT=0; state.crashToast=3; }
    if(jetWeapons) jetWeapons.update(dt);
    // aircraft shot down or blown up: the blast reaches people, cars and props
    for(const b of aviation.blasts) if(combat) combat.explode(b.pos,b.scale);
    aviation.blasts.length=0;
    if(state.flying){
      const a=aviation.flying.a, o=aviation.flying.obj;
      hero.group.position.copy(o.position); hero.group.quaternion.copy(o.quaternion);
      // a wreck: out once it lies still (or after 6 s)
      if(a.crashed){ state.crashT=(state.crashT||0)+dt; if((aviation.canExit()&&state.crashT>1.5)||state.crashT>6) exitAircraft(); }
    }
  }
  if(!(state.inVehicle&&state.vehicleKind==='car')) carPhys.step(world.timestep,CAR_IDLE);
  // the flat city ground only inside the Taipei rectangle, or where the
  // terrain found nothing but flat land (the island heightfield is the ground elsewhere)
  if(ground){
    const flatHere=!islandData||inTaipeiRect(focus.x,focus.z)||!(terrain&&terrain.near);
    if(flatHere) ground.follow(focus.x,focus.z);
    else ground.follow(focus.x,focus.z-1e5);
    baseGround.visible=flatHere;
  }
  // a parked car or scooter left more than 1.7 km behind (flying, riding the
  // MRT) has no ground under it; hold it still until the player comes back
  if(ground){ const gc=ground.center;
    for(const [b,k] of [[carBody,'car'],[scooterBody,'scooter']]){
      if(state.inVehicle&&state.vehicleKind===k) continue;
      const t=b.translation(), on=Math.abs(t.x-focus.x)<(islandData&&!inTaipeiRect(focus.x,focus.z)?700:1700)&&Math.abs(t.z-focus.z)<1700;
      if(b.isEnabled()!==on) b.setEnabled(on);
    } }
  if(terrain) terrain.update(focus.x,focus.z,camera);
  if(island){
    island.setRadii(state.flying);
    island.update(focus.x,focus.z,camera);
    island.ocean.visible=!inTaipeiRect(camera.position.x,camera.position.z)&&camera.position.y>-0.4;
  }
  updatePhysicsOrigin(focus.x,focus.z);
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
    if(state.inVehicle&&state.vehicleKind==='car') reportCrime('collision',{dv}); // severity-graded, scrape = no star
  }
  // scooter impacts count the same way (severity-graded, scrape = no star)
  if(scooterBody){
    const sv=scooterBody.linvel();
    if(state.inVehicle&&state.vehicleKind==='scooter'){
      const sdv=Math.hypot(sv.x-prevScooterVel.x,sv.z-prevScooterVel.z);
      if(sdv>2.2) reportCrime('collision',{dv:sdv});
    }
    prevScooterVel.set(sv.x,sv.y,sv.z);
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
    // lean into the turn from the physics (atan(v*yawRate/g), capped)
    const lean=state.vehicleKind==='scooter'&&scooterPhys?scooterPhys.lean:0;
    scooterVisual.group.rotateZ(lean);
    if(state.vehicleKind==='scooter') hero.group.rotateZ(lean);
    scooterVisual.wheels.forEach((w,i)=>{ w.rotation.y=i===0?steer:0;
      w.rotation.x+=(scooterPhys?scooterPhys.speed:0)*dt/0.32; });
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
    if(n.dead){
      n.deadT+=dt; n.c.animate(dt,0,true,false,{state:'fall'});
      // after a while, out of sight: back on a sidewalk elsewhere
      if(n.deadT>25&&n.c.group.position.distanceTo(camera.position)>60){
        n.dead=false; n.hp=100; n.flee=0; n.mode='walk'; n.faceYaw=null;
        n.s=(n.s+n.line.len*0.5)%Math.max(1,n.line.len); placeNPC(n); }
      continue;
    }
    let sp=n.speed;
    const dx=n.c.group.position.x-carVisual.group.position.x;
    const dz=n.c.group.position.z-carVisual.group.position.z;
    if(state.inVehicle&&speed>7&&dx*dx+dz*dz<64){ n.flee=1.2; }
    if(n.flee>0&&n.mode!=='walk'){
      n.mode='walk'; n.faceYaw=null;
      if(n.partner){ n.partner.mode='walk'; n.partner.faceYaw=null; n.partner.partner=null; n.partner=null; }
    }
    if(n.mode!=='walk'){
      n.modeT+=dt;
      if(n.modeT<n.modeDur){ placeNPC(n); n.c.animate(dt,0,true,false,{state:n.mode}); continue; }
      n.mode='walk'; n.faceYaw=null; n.walkT=7+Math.random()*11;
      if(n.partner){ n.partner.mode='walk'; n.partner.faceYaw=null; n.partner.partner=null; n.partner=null; }
    }else if(n.flee<=0){
      n.walkT-=dt;
      if(n.walkT<=0){
        if(Math.random()<LIFE.behavior.stopChance){
          n.mode=Math.random()<0.6?'phone':'wait'; n.modeT=0;
          const [da,db]=LIFE.behavior.duration[n.mode];
          n.modeDur=da+Math.random()*(db-da);
          n.faceYaw=npcFaceRoadYaw(n);
          placeNPC(n); n.c.animate(dt,0,true,false,{state:n.mode}); continue;
        }
        n.walkT=7+Math.random()*11;
      }
    }
    if(n.flee>0){ n.flee-=dt; sp*=2.6; }
    const ns=n.s+n.dir*sp*dt;
    if(npcBlocked(n,ns)&&!npcBlocked(n,n.s)) n.dir=-n.dir; else n.s=ns;
    if(n.s>n.line.len-2){ n.s=n.line.len-2; n.dir=-1; }
    if(n.s<2){ n.s=2; n.dir=1; }
    placeNPC(n);
    n.c.animate(dt,sp,true);
  }
  if(traffic){ traffic.update(dt,focus); applyTrafficLights(trafficLights,traffic); }
  if(ambientPop){ ambientPop.update(dt,focus,{playerInVehicle:state.inVehicle,playerSpeed:speed,
    playerPos:focus,
    // spawn guarantee is about what the CAMERA sees, not where the hero
    // model faces (r14 screenshot: nearest car 12 m, none in frame)
    heading:state.inVehicle?headFwd:{x:-Math.sin(state.camYaw),z:-Math.cos(state.camYaw)}});
    syncAmbientParkedColliders(); }
  if(life) life.update(dt,focus,{hour:state.hour});
  if(police){
    const vel=state.inVehicle&&state.vehicleKind==='car'?carBody.linvel()
      :state.inVehicle?scooterBody.linvel():{x:0,z:0};
    const evs=police.update(dt,{focus,pos:focus,vel:{x:vel.x,z:vel.z},speed,wanted:state.wanted,
      heading:state.inVehicle?headFwd:{x:-Math.sin(state.camYaw),z:-Math.cos(state.camYaw)},
      onFoot:!state.inVehicle&&!state.flying&&!state.onTrain&&!state.onMrt&&!state.onBus,
      inVehicle:state.inVehicle,flying:state.flying});
    for(const ev of evs){
      if(ev.type==='busted') busted();
      else if(ev.type==='warn')
        state.vehToast={t:3,text:'警察包圍你了！停著不動會被逮捕，開走或跑掉就能逃'};
      else if(ev.type==='ram'){
        if(state.vehicleKind==='car'){ carDamage.health=Math.max(0,carDamage.health-4);
          const dx=focus.x-ev.x, dz=focus.z-ev.z, dl=Math.hypot(dx,dz)||1;
          carBody.applyImpulse({x:dx/dl*carBody.mass()*1.1,y:0,z:dz/dl*carBody.mass()*1.1},true); }
        damagePlayer(2,'police');
        state.vehToast={t:1.6,text:'警車衝撞攔截！'};
      }
    }
    // r16: trespassing on the Ching Chuan Kang military base is a serious
    // crime (2 stars on entry, SA Area-69 style); everyday driving is not
    { const A=CCK.area, inBase=focus.x>A.x0&&focus.x<A.x1&&focus.z>A.z0&&focus.z<A.z1
        &&!(state.flying&&focus.y>camGround(focus.x,focus.z)+120);
      if(inBase&&!state.inBase){ reportCrime('base');
        state.vehToast={t:4,text:'闖入清泉崗軍事基地！軍方通緝中'}; }
      state.inBase=inBase; }
    // r15 SA star decay: 1-4 stars always fade with time, faster when no
    // police can see you (stars flash then); 5 stars never fade alone.
    // External changes (spray shop / bribe / tools setting state.wanted)
    // are adopted into the system first.
    if(state.wanted!==wantedSys.stars) wantedSys.setStars(state.wanted);
    for(const ev of wantedSys.update(dt,{seen:!!police.stats.seen&&!state.flying})){
      if(ev.type==='cleared') state.vehToast={t:3,text:'通緝解除，警察放棄追你了'};
      else if(ev.type==='starDown') state.vehToast={t:2.5,text:'甩掉一部分警力，通緝降為 '+ev.stars+' 星'};
    }
    state.wanted=wantedSys.stars;
    state.wantedFlashing=wantedSys.flashing;
    if(state.wanted>0){ const st=$('stars'),
      ws=wantedStyle(state.wanted,{flashing:state.wantedFlashing,t:performance.now()/1000});
      st.textContent=ws.text; st.style.opacity=ws.opacity; st.style.color=ws.color; }
    state.bustPct=police.bust>0.02&&state.wanted>0?Math.round(police.bust*100):0;
    // hitting a pedestrian with a vehicle is a serious crime (r15)
    if(state.inVehicle&&speed>4&&combat){
      const pools=ambientPop?npcs.concat(ambientPop.npcs):npcs;
      for(const n of pools){
        if(n.dead||n.gone) continue;
        const np=n.c?n.c.group.position:n;
        const dx=np.x-focus.x, dz=np.z-focus.z;
        if(dx*dx+dz*dz<2.9&&(!n.hitT||performance.now()-n.hitT>4000)){
          n.hitT=performance.now();
          combat.damageNPC(n,speed>9?100:35,new THREE.Vector3(dx,0,dz).normalize());
          reportCrime('hitPed',{speed});
          state.vehToast={t:2.5,text:'撞到行人了！'};
          break;
        }
      }
    }
  }
  if(streetFurniture) streetFurniture.update(dt,focus,{night:state.night?1:0});
  if(economy){
    const evs=economy.update(dt,{x:focus.x,z:focus.z,speed,
      inVehicle:state.inVehicle&&state.vehicleKind==='car',
      vehicleType:state.inVehicle&&state.vehicleKind==='car'?vehicleType:null,
      money:state.money,wanted:state.wanted,health:state.health,armor:state.armor,
      carHealth:carDamage?carDamage.health:100,
      missionKey:keys.has('KeyV'),
      busy:state.flying||state.onTrain||state.onMrt||state.onBus});
    if(evs.length){ applyEconomyEvents(state,evs,{
      repairVehicle:()=>{ if(carDamage) carDamage.repair(); if(combat) combat.repairPlayer('car'); state.carFlooded=false; },
      addAmmo:(id,n)=>{ if(weapons) weapons.addAmmo(id,n); },
      toast:(text,seconds)=>{ state.vehToast={t:seconds||3,text}; },
    }); updateHUD(); }
    state.missionLine=economy.hudText();
    const et=economy.toastText(); if(et) state.vehToast={t:2.5,text:et};
  }
  if(poi){
    const evs=poi.update(dt,focus,{night:state.night,
      inVehicle:state.inVehicle&&state.vehicleKind==='car',speed,
      money:state.money,bankBalance:state.bankBalance,health:state.health,carHealth:carDamage?carDamage.health:100});
    if(evs.length){ applyEconomyEvents(state,evs,{
      toast:(text,seconds)=>{ state.vehToast={t:seconds||3,text}; } }); updateHUD(); }
  }
  updateBailers(dt);
  if(combat) combat.update(dt,focus);
  if(fx) fx.update(dt);
  if(state.aimHoldT>0) state.aimHoldT-=dt;
  if(weapons) weapons.show(!state.inVehicle&&!state.flying&&!state.swimming&&!climbing&&!state.onBus&&hero.group.visible);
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
  }else if(state.onMrt&&mrt&&mrt.ride){
    const h=mrt.camera(camera,dt,state.camYaw,state.camPitch,state.camDist);
    target=new THREE.Vector3(h[0],h[1],h[2]);
  }else if(state.onTrain&&trains&&trains.ride){
    const h=trains.camera(camera,dt,state.camYaw,state.camPitch,state.camDist);
    target=new THREE.Vector3(h[0],h[1],h[2]);
  }else{
    // aiming: the camera moves in over the right shoulder, so the crosshair
    // in the middle of the screen sits beside the hero
    state.aimK+=((state.aiming&&!state.inVehicle?1:0)-state.aimK)*Math.min(1,dt*9);
    const ak=state.aimK, ryaw=state.camYaw;
    target=new THREE.Vector3(focus.x+Math.cos(ryaw)*COMBAT.aimSide*ak,focus.y+1.7-0.1*ak,focus.z-Math.sin(ryaw)*COMBAT.aimSide*ak);
    const dist=state.camDist+(COMBAT.aimDist-state.camDist)*ak;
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
    const camFloor=camGround(camPos.x,camPos.z)+0.55;
    if(camPos.y<camFloor&&!state.underground) camPos.y=camFloor;
    if(state.underground&&metro){ const cap=metro.camCap(camPos.x,camPos.z); if(cap!==null&&camPos.y>cap) camPos.y=cap; }
    if(mrt&&state.mrtAcc&&state.mrtAcc.underground){ const cap=mrt.camCapAt(focus.x,focus.y,focus.z);
      if(cap!==null&&camPos.y>cap) camPos.y=cap; }
    // pull in fast when a wall is closer than the current arm (turning beside
    // a building must not swing the camera through its facade), ease back out
    const pullIn=camPos.distanceTo(target)<camera.position.distanceTo(target)-0.05;
    camera.position.lerp(camPos,state.teleported>0?1:Math.min(1,dt*((pullIn?26:10)+8*ak)));
    camera.lookAt(target);
  }
  // violation = final camera beyond the spring-arm hit or below ground+0.5
  if(hit&&camera.position.distanceTo(target)>hit.timeOfImpact+0.05)
    state.cameraViolations++;
  { const cf=camGround(camera.position.x,camera.position.z)+0.5;
    if(camera.position.y<cf&&!(state.underground&&!state.inVehicle)&&!state.onMrt){ state.cameraViolations++; camera.position.y=cf; camera.lookAt(target); } }
  if(state.teleported>0) state.teleported-=dt;
  if(fx&&fx.shake>0){ const k=fx.shake*0.35; camera.position.x+=(Math.random()-0.5)*k; camera.position.y+=(Math.random()-0.5)*k; camera.position.z+=(Math.random()-0.5)*k; }
  updateOccluderFade(target);
  const ch=$('crosshair'); if(ch){ const show=!state.inVehicle&&!state.flying&&state.weapon>0&&!state.swimming&&!state.onTrain&&!state.onMrt&&!state.onBus;
    ch.style.display=show?'block':'none'; ch.style.opacity=state.aiming?1:0.45; }
  if(weapons){ const t='武器：'+weapons.hudText()+'（1/2/3 切換）'; if(t!==state.weaponText){ state.weaponText=t; $('weapon').textContent=t; } }
  if(!state.tutorialDone){
    const moved=state.startPos?hero.group.position.distanceTo(state.startPos):0;
    if(tutorialShouldFade(now-state.tutorialShownAt,moved)){
      $('tutorial').style.opacity=0; state.tutorialDone=true; }
  }
  applyTimecycle();
  if(metro){ metro.update(focus.x,focus.z);
    applyUnderground(camera.position.y<-0.4, state.onTrain&&trains?{label:trains.label()}:metro.where(focus.x,focus.y,focus.z));
    if(trains) trains.fog(scene,camera.position.y); }
  // island MRT: the line on screen, and the dark of a tunnel round the train
  const inMrtStation=!!(state.mrtAcc&&!state.inVehicle&&!state.onMrt);
  if(mrt&&(state.onMrt||mrt.wait||inMrtStation)){
    if((mrt.inTunnel&&state.onMrt)||(inMrtStation&&state.mrtAcc.underground)){
      applyUnderground(true,{label:state.onMrt||mrt.wait?mrt.label():state.mrtAcc.label});
      scene.fog.color.setRGB(0.03,0.032,0.036); scene.fog.near=25; scene.fog.far=160; sky.visible=false; }
    else{ applyUnderground(false,{label:state.onMrt||mrt.wait?mrt.label():state.mrtAcc.label}); sky.visible=true; }
  }else if(mrt&&mrt.wasShown){ applyUnderground(camera.position.y<-0.4,null); sky.visible=true; }
  if(mrt) mrt.wasShown=!!(state.onMrt||mrt.wait||inMrtStation);
  if(mrt){ state.holeT=(state.holeT||0)-dt;
    if(state.holeT<=0){ state.holeT=1.5; setStationHoles(mrt.holesNear(focus.x,focus.z,40)); } }
  updateLandmarks(focus.x,focus.z,focus.y);
  drawMinimap(focus.x,focus.z,state.camYaw,heading);
  $('speed').innerHTML=state.inVehicle
    ? Math.round(speed*3.6)+' km/h'+(state.vehicleKind==='scooter'
      ? '<br><span style="font-size:14px">機車</span>'
      : '<br><span style="font-size:14px">'+(carPhys.gear<0?'R':carPhys.gear+' 檔')+'・車況 '+Math.round(carDamage.health)+'%'+
        (carDamage.burning?' 起火！':carDamage.smoking?' 冒煙':'')+'</span>')
    : '';
  if(state.flying) $('speed').innerHTML=aviation.hud()+(jetWeapons&&aviation.flying.kind==='jet'&&!aviation.flying.a.crashed?'<br><span style="font-size:14px">'+jetWeapons.hud()+'</span>':'');
  else if(aviation&&!state.inVehicle&&!state.onTrain&&!state.onMrt){
    const c=aviation.nearest(focus.x,focus.y,focus.z);
    if(c) $('speed').innerHTML='<span style="font-size:14px">按 E 駕駛'+(c.kind==='heli'?'直升機':c.kind==='liner'?'民航機':'戰鬥機')+'</span>';
  }
  // the missile lock box over the locked target
  { const lb=$('lockBox'), p=state.flying&&jetWeapons?jetWeapons.lockScreen(camera,innerWidth,innerHeight):null;
    if(lb){ lb.style.display=p?'block':'none'; if(p){ lb.style.left=(p.x-22)+'px'; lb.style.top=(p.y-22)+'px'; } } }
  // E prompt for the nearest vehicle on foot (checked 5 times a second)
  { const vp=$('vehPrompt'); let txt='';
    if(state.onBus&&life) txt=life.prompt(hero.group.position,true)||'';
    else if(state.inVehicle&&poi&&poi.prompt()) txt=poi.prompt();
    else if(!state.inVehicle&&!state.flying&&!state.onTrain&&!state.onMrt&&!climbing){
      state.vehCheckT=(state.vehCheckT||0)-dt;
      if(state.vehCheckT<=0){ state.vehCheckT=0.2; state.vehNear=vehicleCandidate(hero.group.position);
        const hp=hero.group.position;
        state.mrtBoard=mrt&&!mrt.wait?mrt.boardableAt(hp.x,hp.y,hp.z):null;
        state.mrtPlat=mrt&&!state.mrtBoard?mrt.platformInfoAt(hp.x,hp.y,hp.z):null;
        state.mrtNear=mrt&&!mrt.wait&&!state.mrtPlat?mrt.stationInfoNear(hp.x,hp.z):null; }
      const c=state.vehNear;
      if(state.mrtBoard) txt=state.mrtBoard.label;
      else if(state.mrtPlat) txt=state.mrtPlat.label;
      else if(life&&life.prompt(hero.group.position,false)) txt=life.prompt(hero.group.position,false);
      else if(poi&&poi.prompt()) txt=poi.prompt();
      else if(state.mrtNear) txt=state.mrtNear.label+'（跟著招牌走電扶梯進站，或按 E 候車）';
      else if(life&&life.waitingPrompt(hero.group.position)) txt=life.waitingPrompt(hero.group.position);
      else if(c) txt='按 E 上車：'+vehicleName(c);
    }else state.vehNear=null;
    if(state.vehToast&&state.vehToast.t>0){ state.vehToast.t-=dt; txt=state.vehToast.text; }
    if(vp&&vp.textContent!==txt){ vp.textContent=txt; vp.style.display=txt?'block':'none'; } }
  if(state.missionLine) $('speed').innerHTML+='<br><span style="font-size:15px;color:#ffd83d">'+state.missionLine+'</span>';
  if(state.bustPct>0) $('speed').innerHTML+='<br><span style="font-size:15px;color:#ff6a5a">被包圍了，移動或開走就能逃！逮捕進度 '+state.bustPct+'%</span>';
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
      `版本=${BUILD_LABEL} FPS=${state.fps} 鏡頭違規=${state.cameraViolations} 畫質=${state.quality}\n`+
      `chunk 載入=${cs.chunksLoaded}/${cs.totalChunks} 近/中/遠=${cs.near}/${cs.mid}/${cs.far} `+
      `建築=${cs.buildings} 騎樓=${cs.arcades} 模型庫=20x4\n`+
      `車流燈號 EW=${traffic?traffic.lightFor('ew'):'-'} NS=${traffic?traffic.lightFor('ns'):'-'}\n`+
      `全島人口 車=${ambientPop?ambientPop.stats.cars:0} 行人=${ambientPop?ambientPop.stats.npcs:0} 路邊停車=${ambientPop?ambientPop.stats.parked:0} 紅綠燈=${ambientPop?ambientPop.stats.signals:0} 警車=${police?police.stats.units:0} 血量=${Math.round(state.health)} 通緝=${state.wanted}\n`+
      `生活 行為=${ambientPop?JSON.stringify(ambientPop.stats.behavior):'-'} 公車=${ambientPop?JSON.stringify(ambientPop.stats.bus):'-'} 站牌=${life?life.stats.stops:0} 霓虹=${life?life.stats.neon:0} 夜市=${life&&life.stats.market?life.stats.market+' 攤'+life.stats.stalls:'無'} lifeDraw=${life?life.stats.drawCalls:0}\n`+
      `街景 路燈=${streetFurniture?streetFurniture.stats.lamps:0} 行道樹=${streetFurniture?streetFurniture.stats.trees:0} 斑馬線=${streetFurniture?streetFurniture.stats.crossings:0} 人行道=${streetFurniture?Math.round(streetFurniture.stats.sidewalkLen):0}m 任務=${state.missionLine||'無'} POI=${poi?JSON.stringify(poi.stats):'-'}`;
  }
  if(!draw) return;
  // tests: a fixed camera (window.__camOverride = {p:[x,y,z], t:[x,y,z]})
  if(window.__camOverride){ const o=window.__camOverride; camera.position.set(o.p[0],o.p[1],o.p[2]); camera.lookAt(o.t[0],o.t[1],o.t[2]); }
  if(state.postfx&&composer) composer.render(); else renderer.render(scene,camera);
}
addEventListener('resize',()=>{
  camera.aspect=innerWidth/innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth,innerHeight);
  if(composer) composer.setSize(innerWidth,innerHeight);
});
init().catch(e=>{ console.error(e); $('loading').textContent='載入失敗：'+e.message; });
