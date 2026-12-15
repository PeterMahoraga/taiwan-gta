// node tools/test-airport.mjs : the Songshan terminal is hollow and walk-in
// (src/airport.js buildTerminal). Checks the signage exists and faces the
// right way, that no collider blocks the three entrance->gate paths while
// the walls between the doors do block, that the interior furniture is
// really there, and -- with a Rapier capsule on the real colliders, using
// the game's character-controller settings -- that a walker can go from the
// south plaza through check-in and security to the apron at every entrance,
// and cannot walk through a wall or a check-in counter. Also checks the
// generic island-airport entrance (buildAirportEntrance). No browser: sign
// meshes carry userData.sign even without a canvas. It does NOT show the
// screen; screenshots are the coordinator's production check.
import RAPIER from '@dimforge/rapier3d-compat';
import { Airport, buildAirportEntrance } from '../src/airport.js';
import { AIRPORT } from '../src/config/aviation.js';

let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };

const T = AIRPORT.terminal;
const ap = new Airport();
const g = ap.build();
let meshes = 0; const signs = [], named = new Set();
g.traverse(o => { if (o.isMesh) meshes++; if (o.userData.sign) signs.push(o); if (o.name) named.add(o.name); });
check(meshes < 160, `airport builds headless with merged geometry (${meshes} meshes, ${ap.colliders.length} colliders)`);
for (const n of ['terminal-exterior', 'terminal-interior', 'terminal-glow', 'terminal-glass', 'terminal-door-glass', 'terminal-guide', 'terminal-plaza', 'terminal-entrance-arrows'])
  check(named.has(n), `merged batch present: ${n}`);

// ---- signage: text, count and facing --------------------------------------
const byText = txt => signs.filter(o => o.userData.sign.includes(txt));
const facing = (o, rotY) => Math.abs(((o.rotation.y - rotY + Math.PI * 3) % (Math.PI * 2)) - Math.PI) < 0.01;
check(byText('松山機場航廈 入口').filter(o => facing(o, 0)).length >= 3,
  `south entrance signs facing the street: ${byText('松山機場航廈 入口').length}`);
check(byText('TAIPEI SONGSHAN').some(o => facing(o, 0)) && byText('TAIPEI SONGSHAN').some(o => facing(o, Math.PI)),
  'roof sign faces both the street (south) and the runway (north)');
check(byText('入口 ENTRANCE').length >= 6, `blade/pylon entrance signs: ${byText('入口 ENTRANCE').length}`);
check(byText('登機門 GATES').filter(o => facing(o, Math.PI)).length >= 3, 'gate signs on the apron face');
check(byText('停機坪').filter(o => facing(o, 0)).length >= 3, 'inside signs point to the apron （停機坪）');
check(byText('值機櫃檯 CHECK-IN').length >= 4, `check-in signs: ${byText('值機櫃檯 CHECK-IN').length}`);
check(byText('安檢 SECURITY').length >= 3, `security signs: ${byText('安檢 SECURITY').length}`);
check(byText('航班資訊').length >= 4, `flight-information boards (double-sided): ${byText('航班資訊').length}`);
check(byText('計程車招呼站').length >= 1 && byText('停車場 PARKING').length >= 1, 'taxi and parking signs on the plaza');
check(ap.terminalInfo && ap.terminalInfo.entrances.length === 3 && ap.terminalInfo.gates.length === 3,
  'terminalInfo exposes 3 entrances and 3 gates in world coordinates for HUD wiring');

// ---- collider logic in the runway frame ------------------------------------
// a collider blocks a walker centre at (s,t) if it spans head height there
const blocks = (s, t, r = 0.34) => ap.colliders.filter(c =>
  c.y0 < 1.0 && c.y1 > 1.0 && Math.abs(s - c.s) < c.hs + r && Math.abs(t - c.t) < c.ht + r);
for (const d of T.southDoors) {
  check(blocks(d, T.t1).length === 0, `south entrance at s=${d} is open (no collider in the doorway)`);
  check(blocks(d, T.t0).length === 0, `north gate at s=${d} is open (no collider in the doorway)`);
  // the whole straight path plaza -> hall -> apron is clear at capsule width
  let hit = null;
  for (let t = T.plazaT1 - 2; t > T.t0 - 12 && !hit; t -= 0.5) {
    const b = blocks(d, t);
    if (b.length) hit = `${b[0].label || 'collider'} at t=${t.toFixed(1)}`;
  }
  check(!hit, `straight walk s=${d}: plaza -> check-in -> security -> apron is clear${hit ? ' (blocked by ' + hit + ')' : ''}`);
}
for (const s of [800, 995, 1185, 1380]) {
  check(blocks(s, T.t1).some(c => c.label === 'terminal-south-wall'), `south wall blocks at s=${s} (between entrances)`);
  check(blocks(s, T.t0).some(c => c.label === 'terminal-north-wall'), `north wall blocks at s=${s} (between gates)`);
}
check(blocks(T.s0, 386).length > 0 && blocks(T.s1, 386).length > 0, 'east and west end walls block');
const count = label => ap.colliders.filter(c => c.label === label).length;
check(count('check-in-counter') >= 40, `check-in counters with colliders: ${count('check-in-counter')}`);
check(count('security-post') >= 18 && count('security-belt') >= 9, `security arches/belts: ${count('security-post')} posts, ${count('security-belt')} belts`);
check(count('gate-seating') >= 8, `gate seating benches: ${count('gate-seating')}`);
check(count('terminal-column') >= 20, `interior columns: ${count('terminal-column')}`);
check(count('sign-pylon') === 2 && count('plaza-planter') >= 6 && count('plaza-lamp') >= 6,
  `plaza pylons/trees/lamps: ${count('sign-pylon')}/${count('plaza-planter')}/${count('plaza-lamp')}`);
check(count('terminal-roof') === 1 && count('terminal-ceiling') === 1 && count('terminal-floor') === 1,
  'roof, ceiling and floor colliders present (hall is enclosed, floor is walkable)');

// ---- a real capsule walks it ------------------------------------------------
await RAPIER.init();
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
{ // ground plane under the airport, as in the game
  const [cx, cz] = ap.W(1090, 400);
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, -0.5, cz));
  world.createCollider(RAPIER.ColliderDesc.cuboid(900, 0.5, 500).setFriction(0.9), body);
}
ap.addColliders(RAPIER, world);
const FEET = 0.95;   // capsule centre above the feet, as in main.js (walkFloor)
const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, FEET, 0));
const col = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.34).setFriction(0.6), body);
const ctrl = world.createCharacterController(0.02);
ctrl.setSlideEnabled(true); ctrl.setMaxSlopeClimbAngle(45 * Math.PI / 180); ctrl.setMinSlopeSlideAngle(50 * Math.PI / 180);
ctrl.enableAutostep(0.4, 0.25, true); ctrl.enableSnapToGround(0.45);
// walk in the runway frame from (s0,t0) toward (s1,t1); returns where it ended
function walk(s0, t0, s1, t1, seconds = 60) {
  const [x0, z0] = ap.W(s0, t0), [x1, z1] = ap.W(s1, t1);
  body.setTranslation({ x: x0, y: FEET + 0.05, z: z0 }, true);
  world.step();
  let vy = 0, minFeet = 1e9;
  for (let k = 0; k < seconds * 60; k++) {
    const p = body.translation(), dx = x1 - p.x, dz = z1 - p.z, d = Math.hypot(dx, dz);
    if (d < 0.6) break;
    vy = Math.max(vy - 9.81 / 60, -20); if (ctrl.computedGrounded() && vy < 0) vy = -1.2;
    const sp = 3.2;
    ctrl.computeColliderMovement(col, { x: dx / d * sp / 60, y: vy / 60, z: dz / d * sp / 60 });
    const mv = ctrl.computedMovement();
    // main.js clamps the capsule centre to walkFloor (0.95 over flat Taipei)
    body.setNextKinematicTranslation({ x: p.x + mv.x, y: Math.max(FEET, p.y + mv.y), z: p.z + mv.z });
    world.step();
    minFeet = Math.min(minFeet, body.translation().y - FEET);
  }
  const p = body.translation(), [s, t] = ap.L(p.x, p.z);
  return { s, t, feet: p.y - FEET, minFeet };
}
for (const d of T.southDoors) {
  const r = walk(d, T.plazaT1 - 4, d, T.t0 - 18);
  check(r.t < T.t0 - 10, `walker enters at s=${d}, crosses the hall and reaches the apron (ended t=${r.t.toFixed(1)}, apron starts t<${T.t0})`);
  check(r.minFeet > -0.05 && r.feet < 0.35, `walker stays on the floor through s=${d} (feet ${r.minFeet.toFixed(2)}..${r.feet.toFixed(2)} m)`);
}
{ const r = walk(995, 432, 995, 386, 25);
  check(r.t > T.t1 + 0.2, `walker cannot pass the south wall between entrances (stopped t=${r.t.toFixed(1)}, wall t=${T.t1})`); }
{ const r = walk(995, 366, 995, 340, 15);   // start in the window corridor, north of the seating
  check(r.t > T.t0 + 0.2, `walker cannot pass the north wall between gates (stopped t=${r.t.toFixed(1)}, wall t=${T.t0})`); }
{ const r = walk(855, 402, 855, 390, 15);
  check(r.t > 397.2, `check-in counter blocks the walker (stopped t=${r.t.toFixed(1)}, counter face t=397)`); }
{ const r = walk(900, 348, 900, 432);   // and back out again, apron -> street
  check(r.t > T.t1 + 12, `walker can leave again through the gate and entrance (ended t=${r.t.toFixed(1)})`); }

// ---- generic entrance for the island airports -------------------------------
{
  const e = buildAirportEntrance({ name: '桃園機場航廈' });
  let eSigns = 0; e.group.traverse(o => { if (o.userData.sign && o.userData.sign.includes('桃園機場航廈 入口')) eSigns++; });
  check(eSigns >= 1, 'generic entrance carries its 「桃園機場航廈 入口」 sign');
  const doorBlocked = e.colliders.some(c => c.y0 < 1 && c.y1 > 1 && Math.abs(c.x) < c.hs + 0.34 && Math.abs(c.z) < c.ht + 0.34);
  check(!doorBlocked, 'generic entrance doorway is open (no collider at its centre)');
  check(e.colliders.some(c => c.label === 'entrance-pier'), 'generic entrance piers collide (only the doorway is open)');
}

console.log(fail ? `\n${fail} FAIL` : '\nALL PASS');
process.exit(fail ? 1 : 0);
