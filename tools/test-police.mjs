// node tools/test-police.mjs : police pursuit + SA wanted stars (src/police.js)
// r15: SA decay (過幾分鐘星星消失、除非五顆星), arrest needs boxed-in stopped.
// r16 (Peter: 星星還是太容易得到了): everyday driving never stars you;
// only serious witnessed crimes do, and stars fade faster.
import { stepUnit, unitsForWanted, POLICE, Police, WantedSystem, WANTED,
  policeMayRam, bustedFine, wastedFine } from '../src/police.js';
import { wantedStyle } from '../src/hud.js';
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

ok(unitsForWanted(0) === 0 && unitsForWanted(1) === 1 && unitsForWanted(5) === POLICE.maxUnits,
  'units by stars: 0->0, 1->1, 5->' + unitsForWanted(5));

// chase a fleeing car: closes in and stays with it
{
  const u = { x: 0, z: -140, yaw: 0, speed: 0 };
  const t = { x: 0, z: 0, vx: 0, vz: 13 };
  let min = 1e9;
  for (let i = 0; i < 60 * 30; i++){ t.z += t.vz / 60; const { dist } = stepUnit(u, 1 / 60, t, { wanted: 2 }); min = Math.min(min, dist); }
  ok(min < 12, 'catches a 47 km/h fleeing car (closest ' + min.toFixed(1) + ' m)');
}
// walker: stops in a ring, does not run him over
{
  const u = { x: 0, z: -80, yaw: 0, speed: 0 };
  const t = { x: 0, z: 0, vx: 0, vz: 0 };
  let min = 1e9, last = null;
  for (let i = 0; i < 60 * 20; i++){ last = stepUnit(u, 1 / 60, t, { wanted: 1, onFoot: true }); min = Math.min(min, last.dist); }
  ok(min > 4 && last.dist < POLICE.bustRadius && Math.abs(u.speed) < 1,
    'stops in the bust ring (closest ' + min.toFixed(1) + ' m, final ' + last.dist.toFixed(1) + ' m, speed ' + u.speed.toFixed(1) + ')');
}
// target behind: reverses round instead of driving away forever
{
  const u = { x: 0, z: 0, yaw: 0, speed: 8 };
  const t = { x: 0, z: -14, vx: 0, vz: 0 };
  let min = 1e9;
  for (let i = 0; i < 60 * 12; i++){ const { dist } = stepUnit(u, 1 / 60, t, { wanted: 1, onFoot: true }); min = Math.min(min, dist); }
  ok(min < POLICE.bustRadius, 'turns round to a target behind (closest ' + min.toFixed(1) + ' m)');
}
// r14: 2 stars must mean 2 units within 60 m inside 10 s, even when
// main's spawnPoint answers with a far-away road (the old spawn->despawn
// loop that left units=0 in Peter's screenshot) or with nothing at all.
function policeSim(spawnPoint, { wanted = 2, seconds = 12, obstacle = null } = {}) {
  const scene = { add() {}, remove() {} };
  const pol = new Police(scene, { groundAt: () => 0, spawnPoint, obstacle });
  const focus = { x: 0, y: 0, z: 0 };
  let bothNearT = -1, minUnits = Infinity, maxSpawnD = 0;
  for (let i = 0; i < seconds * 30; i++) {
    pol.update(1 / 30, { focus, pos: focus, vel: { x: 0, z: 0 }, wanted,
      onFoot: true, inVehicle: false, flying: false });
    if (i === 0) for (const u of pol.units)
      maxSpawnD = Math.max(maxSpawnD, Math.hypot(u.x, u.z));
    minUnits = Math.min(minUnits, pol.units.length);
    if (bothNearT < 0 && pol.units.length >= 2 &&
        pol.units.every(u => Math.hypot(u.x, u.z) <= 60)) bothNearT = (i + 1) / 30;
  }
  return { pol, bothNearT, minUnits, maxSpawnD,
    dists: pol.units.map(u => Math.hypot(u.x, u.z)) };
}
{
  // spawnPoint snaps to a road 400 m away (nearestRoad search radius)
  const r = policeSim((f, ang) => ({ x: f.x + Math.sin(ang) * 400, z: f.z + Math.cos(ang) * 400, yaw: 0 }));
  ok(r.minUnits === 2 && r.bothNearT > 0 && r.bothNearT <= 10,
    `far spawnPoint: 2 units kept, both within 60 m by ${r.bothNearT.toFixed(1)} s ` +
    `(spawn ${r.maxSpawnD.toFixed(0)} m, final ${r.dists.map(d => d.toFixed(0)).join('/')} m)`);
}
{
  const r = policeSim(() => null);
  ok(r.minUnits === 2 && r.bothNearT > 0 && r.bothNearT <= 10,
    `null spawnPoint: fallback ring, both within 60 m by ${r.bothNearT.toFixed(1)} s ` +
    `(spawn ${r.maxSpawnD.toFixed(0)} m)`);
}
{
  const r = policeSim((f, ang, dist) => ({ x: f.x + Math.sin(ang) * dist, z: f.z + Math.cos(ang) * dist, yaw: ang + Math.PI }));
  ok(r.minUnits === 2 && r.bothNearT > 0 && r.bothNearT <= 10 && r.maxSpawnD <= 95,
    `road spawnPoint: spawn <=95 m, both within 60 m by ${r.bothNearT.toFixed(1)} s`);
}
{
  // permanently veering obstacle: arrival guarantee still lands them close
  const r = policeSim(() => null, { obstacle: () => 1 });
  ok(r.minUnits === 2 && r.bothNearT > 0 && r.bothNearT <= 10,
    `blocked streets: both within 60 m by ${r.bothNearT.toFixed(1)} s (final ${r.dists.map(d => d.toFixed(0)).join('/')} m)`);
}
{
  const r = policeSim(() => null, { wanted: 1 });
  ok(r.pol.units.length === 1, '1 star: exactly 1 unit');
  const scene = { add() {}, remove() {} };
  const pol = new Police(scene, { groundAt: () => 0, spawnPoint: () => null });
  const focus = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 90; i++) pol.update(1 / 30, { focus, pos: focus, vel: { x: 0, z: 0 },
    wanted: 2, onFoot: true, inVehicle: false, flying: false });
  for (let i = 0; i < 90; i++) pol.update(1 / 30, { focus, pos: focus, vel: { x: 0, z: 0 },
    wanted: 0, onFoot: true, inVehicle: false, flying: false });
  ok(pol.units.length === 0, 'wanted cleared: units despawn');
}
// ---- r16 wanted system (Peter: 星星還是太容易得到了) ---------------------
{
  // everyday driving is FREE: city-speed shunts into cars/walls/lamp posts
  // never give a star or even attention, witnessed or not, however often
  const w = new WantedSystem();
  for (let k = 0; k < 20; k++){
    w.report('collision', { dv: 2.5 + (k % 5), witnessed: true });  // dv 2.5-6.5
    for (let i = 0; i < 5 * 30; i++) w.update(1 / 30, { seen: true });
  }
  ok(w.stars === 0 && w.attention === 0,
    `20 witnessed city crashes (dv<=6.5): zero stars, zero attention`);
  // deliberate high-speed ramming in view of police slowly builds: dv=17
  // (61 km/h delta) four times inside ~17 s = 1 star, three is not enough
  const w2 = new WantedSystem();
  for (let k = 0; k < 3; k++){ w2.report('collision', { dv: 17, witnessed: true });
    for (let i = 0; i < 4.2 * 30; i++) w2.update(1 / 30, { seen: true }); }
  ok(w2.stars === 0, `three witnessed dv=17 rams: still no star (attention ${w2.attention.toFixed(2)})`);
  w2.report('collision', { dv: 17, witnessed: true });
  ok(w2.stars === 1, 'fourth witnessed dv=17 ram in quick succession: 1 star');
  // unwitnessed violence barely counts; one huge witnessed hit is 0.7 heat
  const w3 = new WantedSystem(); w3.report('collision', { dv: 22, witnessed: true });
  const w4 = new WantedSystem(); w4.report('collision', { dv: 22, witnessed: false });
  const w5 = new WantedSystem(); w5.report('kill', {});
  ok(w3.stars === 0 && w4.attention < 0.2 && w5.stars === 1,
    `one dv=22 witnessed: attention ${w3.attention.toFixed(2)} no star; unwitnessed ${w4.attention.toFixed(2)}; kill -> 1 star`);
  // shooting: a burst is one offence; sustained witnessed fire stars you,
  // firing where no police can see barely registers
  const w6 = new WantedSystem();
  for (let k = 0; k < 11; k++) w6.report('shoot', { witnessed: true });  // 1 s SMG burst, same instant
  ok(w6.stars === 0 && w6.attention <= 0.31, `SMG burst: one offence, attention ${w6.attention.toFixed(2)}`);
  for (let k = 0; k < 3; k++){ for (let i = 0; i < 30; i++) w6.update(1 / 30, { seen: true });
    w6.report('shoot', { witnessed: true }); }
  ok(w6.stars === 1, 'sustained witnessed shooting over ~3 s: 1 star');
  const w7 = new WantedSystem();
  for (let k = 0; k < 4; k++){ w7.report('shoot', { witnessed: false });
    for (let i = 0; i < 30; i++) w7.update(1 / 30, { seen: false }); }
  ok(w7.stars === 0 && w7.attention < 0.25, `unwitnessed shooting: attention ${w7.attention.toFixed(2)}, no star`);
  // hurting people is what counts: punch x3 witnessed, carjack x2, base = 2
  const wp = new WantedSystem();
  for (let k = 0; k < 3; k++){ wp.report('punch', { witnessed: true });
    for (let i = 0; i < 27; i++) wp.update(1 / 30, { seen: true }); }
  ok(wp.stars === 1, 'three witnessed punches: 1 star');
  const wc = new WantedSystem(); wc.report('carjack', { witnessed: true });
  ok(wc.stars === 0, 'one witnessed carjack: attention only');
  wc.report('carjack', { witnessed: true });
  ok(wc.stars === 1, 'second witnessed carjack: 1 star');
  const wb = new WantedSystem(); wb.report('base', {});
  const wsp = new WantedSystem(); wsp.report('stealPolice', {});
  ok(wb.stars === 2 && wsp.stars === 1, 'military base trespass: 2 stars; stealing police car: 1 star');
  // attention fades fast (~18 s for a full point)
  const wf = new WantedSystem(); wf.report('collision', { dv: 13, witnessed: true });
  for (let i = 0; i < 8 * 30; i++) wf.update(1 / 30, { seen: false });
  ok(wf.attention === 0, 'attention from a hard crash gone in 8 s');
}
{
  // stars decay with time even while seen; faster unseen; flashing tells
  const seen = new WantedSystem(); seen.setStars(1);
  let t = 0; while (seen.stars > 0 && t < 300){ seen.update(1 / 30, { seen: true }); t += 1 / 30; }
  ok(t > 35 && t < 45, `1 star seen the whole time: gone in ${t.toFixed(0)} s (r16: faster than r15's 50)`);
  const hid = new WantedSystem(); hid.setStars(2);
  let th = 0, flashed = false;
  while (hid.stars > 0 && th < 300){ hid.update(1 / 30, { seen: false }); th += 1 / 30;
    if (hid.stars > 0 && hid.flashing) flashed = true; }
  ok(th < 35 && flashed, `2 stars unseen: both gone in ${th.toFixed(0)} s, stars flashed while losing them`);
  const w = new WantedSystem(); w.setStars(2);
  w.update(0.1, { seen: true });
  const solid = !w.flashing;
  w.update(0.1, { seen: false });
  ok(solid && w.flashing, 'solid while seen, flashing once police lose sight (HUD state)');
  ok(wantedStyle(2, { flashing: true, t: 0 }).opacity === 1
    && wantedStyle(2, { flashing: true, t: 0.5 }).opacity < 0.3
    && wantedStyle(2).opacity === 1,
    'HUD stars blink when flashing, solid otherwise');
  // 5 stars never decay on their own
  const five = new WantedSystem(); five.setStars(5);
  for (let i = 0; i < 600 * 30; i++) five.update(1 / 30, { seen: false });
  ok(five.stars === 5 && !five.flashing, '5 stars: still 5 after 10 min unseen (spray/bribe/cheat only)');
  // a fresh crime stops the decay clock
  const w7 = new WantedSystem(); w7.setStars(1);
  for (let i = 0; i < 8 * 30; i++) w7.update(1 / 30, { seen: false });
  w7.report('kill', {});
  ok(w7.stars === 2 && w7.decayT > 45, 'new serious crime: star up, decay clock restarted');
}
{
  // ram gating + light penalties
  ok(!policeMayRam(1, 20) && !policeMayRam(2, 10) && policeMayRam(2, 20)
    && policeMayRam(3, 8) && !policeMayRam(5, 0),
    'ram: never 1 star, 2 stars only vs fast fleeing, 3+ yes, never vs stopped');
  ok(bustedFine(1, 5000) === 100 && bustedFine(5, 5000) === 500 && bustedFine(3, 150) === 150
    && wastedFine(5000) === 300 && wastedFine(100) === 100,
    'penalties light: busted $100/star cap $500, wasted cap $300');
}
{
  // arrest needs boxed-in + stopped for seconds; moving off escapes.
  // Player in a stopped car, 1 star: warn first, bust only after ~9 s.
  const scene = { add() {}, remove() {} };
  const pol = new Police(scene, { groundAt: () => 0, spawnPoint: () => null });
  const focus = { x: 0, y: 0, z: 0 };
  let warnT = -1, bustT = -1, maxBustMoving = 0;
  for (let i = 0; i < 40 * 30 && bustT < 0; i++){
    const moving = i < 10 * 30;      // first 10 s: driving slowly past police
    const evs = pol.update(1 / 30, { focus, pos: focus, vel: { x: 0, z: moving ? 6 : 0 },
      speed: moving ? 6 : 0, wanted: 1, onFoot: false, inVehicle: true, flying: false });
    if (moving) maxBustMoving = Math.max(maxBustMoving, pol.bust);
    for (const e of evs){
      if (e.type === 'warn' && warnT < 0) warnT = i / 30;
      if (e.type === 'busted') bustT = i / 30;
      if (e.type === 'ram') ok(false, '1 star must never ram');
    }
  }
  ok(maxBustMoving === 0, 'driving past police at 1 star: bust meter never builds');
  ok(warnT > 10 && bustT > warnT + 6,
    `stopped boxed in at 1 star: warned at ${warnT.toFixed(1)} s, busted at ${bustT.toFixed(1)} s (not instant)`);
  // escape: bust meter drains when you drive off
  const pol2 = new Police(scene, { groundAt: () => 0, spawnPoint: () => null });
  for (let i = 0; i < 16 * 30; i++)
    pol2.update(1 / 30, { focus, pos: focus, vel: { x: 0, z: 0 }, speed: 0,
      wanted: 2, onFoot: true, inVehicle: false, flying: false });
  const built = pol2.bust;
  for (let i = 0; i < 3 * 30; i++)
    pol2.update(1 / 30, { focus, pos: focus, vel: { x: 0, z: 7 }, speed: 7,
      wanted: 2, onFoot: true, inVehicle: false, flying: false });
  ok(built > 0.3 && pol2.bust < built * 0.3,
    `on foot boxed in bust builds (${built.toFixed(2)}), sprinting off drains it (${pol2.bust.toFixed(2)})`);
}
console.log(fail ? 'SOME FAILED' : 'ALL PASS'); process.exit(fail ? 1 : 0);
