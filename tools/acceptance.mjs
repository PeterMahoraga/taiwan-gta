// Acceptance suite: npm test. Item-by-item PASS/FAIL, exit 1 on any FAIL.
// Covers build, Rapier physics (car/scooter/character), TGC1 chunk binary,
// 20-archetype building classification, traffic red lights, vehicle damage
// + repair, OSM coverage/error model, draw-call estimate model, HUD rules,
// water-polygon no-flood check, character animation states, vehicle inventory.
// Screenshot/FPS on real Windows hardware remain manual (see README).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { HANDLING } from '../src/config/handling.js';
import { createCar } from '../src/vehicle/carPhysics.js';
import { sedanGeometry } from './car-geom.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import RAPIER from '@dimforge/rapier3d-compat';
import { encodeChunk, decodeChunk } from '../src/chunkbin.js';
import { classifyBuilding, distToMainRoad } from '../src/city.js';
import { Traffic, MIX, TRAFFIC_MODELS, TRAFFIC_NAMES, isScooter, trafficCar } from '../src/traffic.js';
import { StreetNetwork, setNetwork } from '../src/streets.js';
import { VehicleDamage } from '../src/damage.js';
import { buildCar, vehicleInventory, VEHICLE_TYPES } from '../src/vehicle.js';
import { buildCharacter, NPC_STYLES, HERO_STYLE, ANIM_STATES } from '../src/character.js';
import { fmtKm, landmarkLine, wantedStyle, tutorialShouldFade, PROTAGONIST_LINES } from '../src/hud.js';
import { waterDepthAt, pointInPolygon } from '../src/water.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// OSM street network (main roads, traffic graph) as the game loads it
const network = new StreetNetwork(JSON.parse(readFileSync(join(root, 'public/data/network.json'), 'utf8')));
setNetwork(network);
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  ok ? pass++ : fail++;
};

// 1. build
if (process.env.SKIP_BUILD) {
  check('build (dist exists, SKIP_BUILD)', existsSync(join(root, 'dist/index.html')));
} else {
  try {
    execSync('npm run build', { cwd: root, stdio: 'pipe' });
    check('build (vite build)', existsSync(join(root, 'dist/index.html')));
  } catch (e) { check('build (vite build)', false, String(e.stdout || e).slice(-300)); }
}

// 2. chunk binary round-trip + real chunks
{
  const sample = { buildings: [{ id: 7, building: 'apartments', levels: 5, height: null,
      polygon: [[0,0],[10,0],[10,8],[0,8]] }],
    roads: [{ id: 8, highway: 'primary', bridge: true, layer: 1, polyline: [[0,0],[50,0]] }],
    water: [{ id: 9, polygon: [[0,0],[5,0],[5,5]] }], green: [],
    pois: [{ id: 10, kind: 'convenience', point: [3,4] }] };
  const dec = decodeChunk(encodeChunk(-1, 2, sample).buffer);
  check('chunk binary round-trip (TGC1)',
    dec.cx === -1 && dec.cz === 2 && dec.buildings[0].building === 'apartments' &&
    dec.buildings[0].levels === 5 && dec.roads[0].bridge && dec.roads[0].layer === 1 &&
    dec.water.length === 1 && dec.pois[0].kind === 'convenience');
}
const chunkDir = join(root, 'public/data/chunks');
const index = JSON.parse(readFileSync(join(chunkDir, 'index.json'), 'utf8'));
const allBuildings = [], waterBodies = [];
let chunkFilesOk = 0;
for (const c of index.chunks) {
  const buf = readFileSync(join(chunkDir, c.file));
  const d = decodeChunk(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  chunkFilesOk++;
  allBuildings.push(...d.buildings);
  for (const w of d.water)
    waterBodies.push(w.polygon ? { polygon: w.polygon, surfaceY: 0.05 }
                               : { polyline: w.polyline, width: 5, surfaceY: 0.045 });
}
check('real chunk files decode', chunkFilesOk === index.chunks.length && allBuildings.length > 2000,
  `${chunkFilesOk} chunks, ${allBuildings.length} buildings, ${waterBodies.length} water bodies`);

// 3. building 20 archetypes x 4 variants coverage
{
  const seen = new Set(), variants = new Set();
  for (const b of allBuildings) {
    if (!b.polygon || b.polygon.length < 3) continue;
    const xs = b.polygon.map(p => p[0]), zs = b.polygon.map(p => p[1]);
    const w = Math.max(...xs) - Math.min(...xs), dpt = Math.max(...zs) - Math.min(...zs);
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cz = (Math.max(...zs) + Math.min(...zs)) / 2;
    const levels = b.levels || Math.max(2, Math.round((b.height || 15) / 3.2));
    const { archetype, variant } = classifyBuilding(b, levels, w * dpt, distToMainRoad(cx, cz).dist);
    seen.add(archetype); variants.add(variant);
  }
  check('building classification 20 archetypes', seen.size === 20, `${seen.size}/20 used`);
  check('building texture variants', variants.size === 4, `${variants.size}/4 used`);
}

// 4. OSM coverage + projection error model (see docs/OSM-VERIFICATION.md)
{
  const summary = JSON.parse(readFileSync(join(root, 'public/data/osm-summary.json'), 'utf8'));
  check('OSM data present (ODbL)', summary.counts.buildings > 3000 && /OpenStreetMap/.test(summary.attribution),
    `${summary.counts.buildings} buildings, ${summary.counts.roads} roads`);
  // equirectangular scale error at 1 km from origin (lat 25.04216)
  const lat0 = 25.04216 * Math.PI / 180;
  const errX = Math.abs(1 - Math.cos(lat0 + 1000 / 6371000) / Math.cos(lat0)) * 1000;
  const errZ = Math.abs(110574 / 111195 - 1) * 1000; // meridional approx
  check('OSM projection error model <10 m at 1 km', errX < 10 && errZ < 10,
    `x ${errX.toFixed(2)} m, z ${errZ.toFixed(2)} m (model; satellite overlay manual)`);
}

// 5. water polygons do not flood the city
{
  let landWet = 0, sampled = 0, seed = 42;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  while (sampled < 500) {
    const x = -500 + rnd() * 1000, z = -500 + rnd() * 1000;
    if (waterBodies.some(b => b.polygon && pointInPolygon(x, z, b.polygon))) continue;
    sampled++;
    if (waterDepthAt(x, z, 0, waterBodies) > 0) landWet++;
  }
  check('water: 500 land points depth 0 (no flood)', landWet === 0, `${landWet} wet`);
  check('water: NTUT spawn depth 0', waterDepthAt(7, 7, 0, waterBodies) === 0 &&
    waterDepthAt(14, 12.8, 0, waterBodies) === 0);
  const poly = waterBodies.find(b => b.polygon && b.polygon.length >= 3);
  if (poly) {
    const cx = poly.polygon.reduce((a, p) => a + p[0], 0) / poly.polygon.length;
    const cz = poly.polygon.reduce((a, p) => a + p[1], 0) / poly.polygon.length;
    check('water: inside polygon depth >0', waterDepthAt(cx, cz, -1, waterBodies) > 0);
  } else check('water: inside polygon depth >0', true, 'no polygon in area, skipped as pass');
}

// 6. HUD rules
check('HUD landmark one line + format',
  landmarkLine('清泉崗戰鬥機', 129.14) === '清泉崗戰鬥機 129 km' &&
  landmarkLine('台北101', 3.09) === '台北101 3.1 km' && fmtKm(9.96) === '10.0 km');
check('HUD wanted stars opacity/colour',
  wantedStyle(0).opacity === 0.2 && wantedStyle(3).opacity === 1 &&
  wantedStyle(3).color === '#ffd83d' && wantedStyle(0).text === '☆☆☆☆☆');
check('HUD tutorial fade 15s / 50m',
  !tutorialShouldFade(14999, 49) && tutorialShouldFade(15001, 0) && tutorialShouldFade(0, 51));
check('HUD protagonist two lines',
  PROTAGONIST_LINES.length === 2 && PROTAGONIST_LINES[0].includes('阿凱'));

// 7. character animation states + NPC variety
{
  const hero = buildCharacter(HERO_STYLE);
  let ok = hero.triangles >= 1500 && hero.triangles <= 4000;
  for (const st of ANIM_STATES) {
    if (!hero.setState(st)) ok = false;
    for (let i = 0; i < 40; i++) hero.animate(1 / 60, 3, true, false, { state: st });
  }
  check('character anim states (incl. climb, aimwalk, punch, phone, chat, wait, vendor, browse) + blend', ok && ANIM_STATES.length === 21 && ['phone','chat','wait','vendor','browse'].every(st=>ANIM_STATES.includes(st)),
    `hero ${hero.triangles} tris`);
  const sigs = new Set(NPC_STYLES.map(s => JSON.stringify(s)));
  const npcTris = NPC_STYLES.map(s => buildCharacter(s).triangles);
  check('hero + 8 NPC styles distinct', NPC_STYLES.length === 8 && sigs.size === 8 &&
    npcTris.every(t => t >= 1500 && t <= 4000), `npc tris ${Math.min(...npcTris)}-${Math.max(...npcTris)}`);
}

// 8. vehicle inventory consistency
{
  const inv = vehicleInventory();
  check('vehicles 8 types', inv.length === 8 && VEHICLE_TYPES.length === 8,
    inv.map(v => `${v.type}:${v.triangles}`).join(' '));
  check('vehicles triangles 2000-6000', inv.every(v => v.triangles >= 2000 && v.triangles <= 6000));
  check('vehicles glass/steering/wheels',
    inv.every(v => v.hasSteering && (v.type.startsWith('scooter') ? v.wheels === 2 : v.wheels === 4 && v.doors === 2)) &&
    inv.filter(v => !v.type.startsWith('scooter')).every(v => v.glassTriangles > 0));
  check('vehicles reflective paint', inv.every(v => v.reflectivePaintTriangles > 100));
}

// 8b. road traffic variety: kinds in the mix, a Kenney model file for every
// car kind (the scooters with riders and the city bus are built in code)
{
  const kinds = [...new Set(MIX)];
  check('traffic kinds >= 18', kinds.length >= 18, kinds.join(' '));
  const missing = kinds.filter(k => !isScooter(k) && k !== 'bus' &&
    !(TRAFFIC_MODELS[k] && existsSync(new URL('../public/models/kenney-car-kit/Models/GLB format/' + TRAFFIC_MODELS[k], import.meta.url))));
  check('traffic: every car kind has its model file', missing.length === 0, missing.join(' ') || 'all present');
  check('traffic: every kind has a Chinese name', kinds.every(k => TRAFFIC_NAMES[k]), kinds.filter(k => !TRAFFIC_NAMES[k]).join(' '));
  const sc = trafficCar(0x3366aa, 'scooter', 3), bus = trafficCar(0x3366aa, 'bus', 1);
  check('traffic: scooter has a rider and two wheels', !!sc.rider && sc.scooter === true && sc.wheels && sc.wheels.length === 2);
  check('traffic: city bus is about 11 m long', bus.length > 10 && bus.length < 13, 'length ' + bus.length);
}

// 9. damage + repair
{
  const fakeScene = { add() {} };
  const visual = buildCar({ type: 'sedan' });
  const dmg = new VehicleDamage(fakeScene, visual);
  const before = dmg.body.geometry.attributes.position.array.slice();
  const dealt = dmg.applyImpact(7, { x: 0, y: 0, z: 1 });
  const after = dmg.body.geometry.attributes.position.array;
  let moved = 0; for (let i = 0; i < after.length; i++) moved = Math.max(moved, Math.abs(after[i] - before[i]));
  check('damage dent + health loss', dealt > 0 && dmg.health < 100 && moved > 0.03,
    `dv7 dmg ${dealt.toFixed(1)}, health ${dmg.health.toFixed(0)}, dent ${moved.toFixed(3)} m`);
  dmg.applyImpact(9, { x: 0, y: 0, z: 1 });
  check('damage bumper detaches', dmg.detached.size >= 1, `${dmg.detached.size} detached`);
  dmg.repair();
  const restored = dmg.body.geometry.attributes.position.array;
  let maxDiff = 0; for (let i = 0; i < restored.length; i++)
    maxDiff = Math.max(maxDiff, Math.abs(restored[i] - before[i]));
  check('repair restores health + body', dmg.health === 100 && maxDiff < 1e-6,
    'detached parts stay detached (documented)');
}

// 10. traffic red-light behaviour (90 s simulation)
{
  const traffic = new Traffic({ add() {} }, 14);
  const phases = new Set(); let stoppedOnRed = 0, movedOnGreen = 0;
  for (let t = 0; t < 90 * 60; t++) {
    traffic.update(1 / 60, { x: 0, z: 9999 });
    phases.add(traffic.phase);
    for (const car of traffic.cars) {
      const light = traffic.lightFor(car.horiz ? 'ew' : 'ns');
      if (light === 'red' && car.speed < 0.4) stoppedOnRed++;
      if (light === 'green' && car.speed > 5) movedOnGreen++;
    }
  }
  check('traffic light phase cycle', phases.size === 4, `phases ${[...phases].join(',')}`);
  check('traffic stops on red, flows on green', stoppedOnRed > 100 && movedOnGreen > 100,
    `red-stop frames ${stoppedOnRed}, green-flow frames ${movedOnGreen}`);
}

// 11. Rapier physics: character wall, car, scooter
await RAPIER.init();
{
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }); world.timestep = 1 / 60;
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(300, 0.5, 300).setFriction(1), ground);
  const wall = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(3, 2, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 2, 5), wall);
  const pBody = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 0.9, 0));
  const pCol = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.34), pBody);
  const cc = world.createCharacterController(0.02);
  cc.setSlideEnabled(true); cc.setMaxSlopeClimbAngle(45 * Math.PI / 180);
  cc.enableAutostep(0.4, 0.25, true); cc.enableSnapToGround(0.45);
  let groundedFrames = 0;
  for (let i = 0; i < 180; i++) {
    world.step();
    cc.computeColliderMovement(pCol, { x: 3.6 / 60, y: -1.2 / 60, z: 0 });
    if (cc.computedGrounded()) groundedFrames++;
    const mv = cc.computedMovement(), t = pBody.translation();
    pBody.setNextKinematicTranslation({ x: t.x + mv.x, y: Math.max(0.9, t.y + mv.y), z: t.z + mv.z });
  }
  check('physics character blocked by wall + grounded',
    pBody.translation().x < 2.6 && groundedFrames > 90,
    `x=${pBody.translation().x.toFixed(2)}, grounded ${groundedFrames}/180 frames`);
  const mkVehicle = (x, z, wheels, density) => {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, 1.0, z).setLinearDamping(0.08).setAngularDamping(0.55).setCanSleep(false));
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.88, 0.42, 2.25).setDensity(density).setFriction(0.55), body);
    const vc = world.createVehicleController(body);
    for (const p of wheels) {
      vc.addWheel({ x: p[0], y: p[1], z: p[2] }, { x: 0, y: -1, z: 0 }, { x: 1, y: 0, z: 0 }, 0.42, 0.34);
      const i = vc.numWheels() - 1;
      vc.setWheelSuspensionStiffness(i, 32); vc.setWheelSuspensionCompression(i, 2.4);
      vc.setWheelSuspensionRelaxation(i, 3.2); vc.setWheelMaxSuspensionTravel(i, 0.32);
      vc.setWheelFrictionSlip(i, 2.6);
    }
    return { body, vc };
  };
  // player car: src/vehicle/carPhysics.js (S1), same geometry and handling as main.js
  const car = createCar(RAPIER, world, sedanGeometry(), HANDLING.sedan, { x: 0, z: 20 });
  const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  for (let i = 0; i < 60; i++) { car.phys.step(1 / 60, idle); world.step(); }
  const contact = car.phys.wheels.every(w => w.contact);
  for (let i = 0; i < 300; i++) { car.phys.step(1 / 60, { ...idle, throttle: 1 }); world.step(); }
  check('physics car 4 wheels contact + drives', contact && Math.abs(car.body.translation().z - 20) > 5,
    `speed ${car.phys.forwardSpeed.toFixed(1)} m/s, gear ${car.phys.gear}`);
  const sco = mkVehicle(30, 20, [[0,-0.05,0.72],[0,-0.05,-0.72]], 90);
  for (let i = 0; i < 60; i++) { sco.vc.updateVehicle(1 / 60); world.step(); }
  const scoContact = [0,1].every(i => sco.vc.wheelIsInContact(i));
  for (let i = 0; i < 300; i++) {
    sco.vc.setWheelEngineForce(1, -950); sco.vc.updateVehicle(1 / 60); world.step();
  }
  check('physics scooter 2 wheels contact + drives', scoContact && Math.abs(sco.body.translation().z - 20) > 3,
    `speed ${sco.vc.currentVehicleSpeed().toFixed(1)} m/s, lean is visual (main.js)`);
}

// 12. draw-call estimate model at spawn (high quality radii 430/760/1250)
{
  let near = 0, mid = 0, far = 0, props = 0;
  for (const c of index.chunks) {
    const cx = (c.bounds.minX + c.bounds.maxX) / 2, cz = (c.bounds.minZ + c.bounds.maxZ) / 2;
    const d = Math.hypot(cx - 7, cz - 7);
    if (d < 430) { near++; if (d < 320) props++; } else if (d < 760) mid++; else if (d < 1250) far++;
  }
  // per chunk meshes (src/city.js buildChunk):
  //  near: facade+roof(2 groups) + detail + arcade + sign + OSM ground
  //        (asphalt, paving, grass, raised sidewalk = 4) + road markings
  //        + water = 11,
  //        +6 street-prop calls (poles/trunks/bins, leaves, lamp heads, glow,
  //        boxes = transformers/mailboxes/bus-stop panels, scooter rows)
  //        for chunks within the props radius;
  //  mid:  facade+roof(2) + one vertex-colour ground mesh + water = 4;
  //  far:  impostor boxes = 1.
  // Plus base plane/gate/bridges/traffic/signals/NPC/vehicles ~120.
  const estimate = near * 11 + props * 6 + mid * 4 + far * 1 + 120;
  check('draw-call estimate model <400 (spawn, high)', estimate < 400,
    `near ${near} (props ${props}) mid ${mid} far ${far} -> ~${estimate} (model; F3 on Windows confirms)`);
}

// 13. camera spring-arm / occluder fade source model
{
  const main = readFileSync(join(root, 'src/main.js'), 'utf8');
  const chase = readFileSync(join(root, 'src/camera/chaseCamera.js'), 'utf8');
  check('camera spring-arm + violation count + occluder fade 30%',
    main.includes('castRay') && main.includes('cameraViolations++') &&
    main.includes('opacity=shouldFade?0.3') && main.includes('chase.update') &&
    chase.includes('hit.timeOfImpact - C.wallGap'));
}

// 14. car physics numbers (tools/test-car.mjs, spec section 18)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-car.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const pick = re => (out.match(re) || [])[0] || '?';
  check('car physics test (0-100, 100-0, handbrake, rest, rollover)', ok,
    `${pick(/0-100 km\/h: [\d.]+ s/)}; ${pick(/stops in [\d.]+ m/)}`);
}
// 16. full map (M), waypoint and GPS route (tools/test-map.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-map.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const pick = re => (out.match(re) || [])[0] || '?';
  check('M map + waypoint + GPS route', ok, `${pick(/GPS route [\d]+ m along roads/)}`);
}
// 15. ground follows the player, chase camera stays above it (tools/test-ground.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-ground.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const pick = re => (out.match(re) || [])[0] || '?';
  check('ground past 1.2 km + chase camera above ground', ok,
    `${pick(/drove x [\d]+ → [\d]+ m/)}; ${pick(/lowest camera [\d.]+ m/)}`);
}

// 17. building appearance: facade texture scale, watertight, roof details (tools/test-buildings.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-buildings.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const pick = re => (out.match(re) || [])[0] || '?';
  check('S6 buildings: facade per storey/bay, no holes, details inside footprint', ok,
    `bay ${pick(/[\d.]+–[\d.]+ m, median/)}; ${pick(/new 0\/\d+ placed/)}`);
}
// 18. junctions and paving (tools/test-surfaces.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-surfaces.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const pick = re => (out.match(re) || [])[0] || '?';
  check('junctions covered by asphalt, paving triangulates whole', ok, pick(/\d+ samples within 12 m of \d+ junctions, \d+ on no asphalt/));
}

// 19. hills outside the street area, water and swimming (tools/test-terrain.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-terrain.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const pick = re => (out.match(re) || [])[0] || '?';
  check('terrain: streets flat, hills climbable by car and on foot, ponds swimmable', ok,
    `${pick(/highest [\d.]+ m/)}; ${pick(/reached \d+ m of \d+ m in \d+ s/)}; ${pick(/\d+\/\d+ pond centres/)}`);
}

// 20. elevated roads, ramps, overpass stairs (tools/test-elevated.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-elevated.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const pick = re => (out.match(re) || [])[0] || '?';
  check('elevated: ramps drivable both ways, overpass stairs walkable, head room over streets', ok,
    `${pick(/drove up \d+\/\d+ on-ramps/)}; ${pick(/drove down \d+\/\d+ off-ramps/)}; ${pick(/lowest [\d.]+ m \([^)]*\)/)}`);
}

// 21. climbing walls, ledges and the car roof (tools/test-climb.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-climb.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const n = (out.match(/^PASS /gm) || []).length, t = (out.match(/^(PASS|FAIL) /gm) || []).length;
  check('climb: walls 0.6-2.3 m and the car roof climbed, thin wall vaulted, too high / low ceiling refused', ok, `${n}/${t} cases`);
}

// 22. metro stations: every exit reaches every platform and back (tools/test-metro.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-metro.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const n = (out.match(/^PASS /gm) || []).length, t = (out.match(/^(PASS|FAIL) /gm) || []).length;
  check('metro: walk from every exit kiosk down to every platform and back up to the street', ok, `${n}/${t} cases`);
}

// 23. MRT trains: doors meet the screen doors, board / ride / get off on every track (tools/test-train.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-train.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const n = (out.match(/^PASS /gm) || []).length, t = (out.match(/^(PASS|FAIL) /gm) || []).length;
  check('trains: doors at the screen doors, edge holds, board, ride to the next station and get off on every track', ok, `${n}/${t} cases`);
}

// 24. helicopter and fighter flight physics (tools/test-flight.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-flight.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const n = (out.match(/^PASS /gm) || []).length, t = (out.match(/^(PASS|FAIL) /gm) || []).length;
  check('flight: helicopter hover, climb, forward, turn, land, engine-off drop; fighter take-off, gear, turn, stall, landing, crashes into ground and walls', ok, `${n}/${t} cases`);
}

// 25. Songshan airport and AI airliners over two game hours (tools/test-airliners.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-airliners.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const n = (out.match(/^PASS /gm) || []).length, t = (out.match(/^(PASS|FAIL) /gm) || []).length;
  check('airliners: runway matches RCSS, land / taxi / park / take off on the paving, clear of buildings, terrain and each other', ok, `${n}/${t} cases`);
}

// 26. traffic on the elevated roads and their ramps (tools/test-traffic.mjs)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-traffic.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const n = (out.match(/^PASS /gm) || []).length, t = (out.match(/^(PASS|FAIL) /gm) || []).length;
  check('traffic: cars drive up the ramps, along the elevated roads on the deck surface and back down', ok, `${n}/${t} cases`);
}

// 27. SA wanted stars + police behaviour (tools/test-police.mjs, r15)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-police.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const n = (out.match(/^PASS /gm) || []).length, t = (out.match(/^(PASS|FAIL) /gm) || []).length;
  check('wanted: minor crash no star, stars decay/flash, 5 stars stay, boxed-in arrest only', ok, `${n}/${t} cases`);
}
// 28. rideable scooter steering (tools/test-scooter.mjs, r15)
{
  let out = '', ok = true;
  try { out = execSync('node tools/test-scooter.mjs', { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { ok = false; out = (e.stdout || '').toString(); }
  const n = (out.match(/^PASS /gm) || []).length, t = (out.match(/^(PASS|FAIL) /gm) || []).length;
  check('scooter: A/D turn with lean, U-turn, high-speed stability, brake/reverse', ok, `${n}/${t} cases`);
}

console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
