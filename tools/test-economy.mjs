// node tools/test-economy.mjs : gameplay economy (src/economy.js,
// src/config/economy.js) and weapon reserve ammo (src/weapons.js).
// Missions are driven through the public update(dt, snapshot) API with a
// seeded RNG and a fake scene; the snapshot must never be mutated.
import { Economy, applyEconomyEvents, sprayShopMesh } from '../src/economy.js';
import { ECONOMY, SPRAY_SHOPS, taxiFare, missionReward, sprayCost } from '../src/config/economy.js';
import { PlayerWeapons } from '../src/weapons.js';
import { buildCharacter } from '../src/character.js';

let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const fakeScene = () => ({ children: [], add(o) { this.children.push(o); },
  remove(o) { const i = this.children.indexOf(o); if (i >= 0) this.children.splice(i, 1); } });
const snap = over => ({ x: 0, z: 0, speed: 0, inVehicle: false, vehicleType: null,
  money: 1250, wanted: 0, health: 100, armor: 0, carHealth: 100, missionKey: false, ...over });
// drive the fake player to the current objective and stop there
function driveToObjective(eco, s, seconds = 2){
  const o = eco.objective(); if (!o) return [];
  s.x = o.x; s.z = o.z; s.speed = 0;
  let evs = [];
  for (let t = 0; t < seconds; t += 1 / 30) evs = evs.concat(eco.update(1 / 30, s));
  return evs;
}

// ---- pure money maths -------------------------------------------------------
ok(taxiFare(600) > taxiFare(200) && taxiFare(200) > ECONOMY.taxi.base,
  'taxi fare grows with distance: 200m=$' + taxiFare(200) + ' 600m=$' + taxiFare(600));
ok(taxiFare(600, { timeFrac: 1 }) > taxiFare(600, { timeFrac: 1, damage: 60 }),
  'undamaged fast fare earns the tip, damaged does not');
ok(taxiFare(600, { streak: 3 }) > taxiFare(600), 'streak bonus raises the fare');
ok(missionReward('fire', 3) > missionReward('fire', 1), 'mission reward grows with level');
ok(sprayCost(3, 50) > sprayCost(0, 100) && sprayCost(0, 100) === ECONOMY.spray.baseCost,
  'spray cost = base + stars + repair share ($' + sprayCost(3, 50) + ' at 3 stars/50% car)');
ok(SPRAY_SHOPS.length === 3 && SPRAY_SHOPS.every(s => isFinite(s.x) && isFinite(s.z)),
  'three spray shops projected: ' + SPRAY_SHOPS.map(s => s.city + '(' + Math.round(s.x) + ',' + Math.round(s.z) + ')').join(' '));
// r15: readable exterior signs on every spray bay (were blank trim boards)
for (const shop of SPRAY_SHOPS){
  const mesh = sprayShopMesh(shop), signs = [];
  mesh.traverse(o => { if (o.name === 'spray-sign') signs.push(o); });
  const texts = signs.map(o => o.userData.sign || '');
  ok(signs.length === 4 && texts.filter(t => t.includes('噴漆廠 PAINT & SPRAY')).length === 2 &&
     texts.filter(t => t.includes('$' + ECONOMY.spray.baseCost) && t.includes('消星')).length === 2,
    shop.city + '噴漆廠 signs: ' + texts.join(' / '));
  ok(signs.every(o => o.material && o.material.emissiveIntensity >= 0.8),
    shop.city + '噴漆廠 signs emissive (readable at night)');
}

// ---- taxi: auto-start, board, deliver, get paid, next passenger -------------
{
  const eco = new Economy(fakeScene(), { random: rng(42), groundAt: () => 0 });
  const s = snap({ inVehicle: true, vehicleType: 'taxi' });
  const before = JSON.stringify(s);
  let evs = eco.update(1 / 30, s);
  ok(JSON.stringify(s) === before, 'update() does not mutate the snapshot');
  ok(eco.mission && eco.mission.kind === 'taxi' && eco.mission.phase === 'toPickup',
    'getting in a taxi auto-starts the fare (passenger marker up)');
  ok(evs.some(e => e.type === 'mission' && e.phase === 'started'), 'mission started event emitted');
  ok(eco.objective() && eco.hudText().includes('接乘客'), 'hudText/objective point at the passenger: ' + eco.hudText());
  ok(eco.mapPoints().some(p => p.kind === 'objective') && eco.mapPoints().filter(p => p.kind === 'spray').length === 3,
    'mapPoints: objective + 3 spray shops');
  evs = driveToObjective(eco, s, 2.5);                       // stop at passenger, boarding
  ok(eco.mission.phase === 'toDest', 'passenger boards when stopped at the marker');
  const moneyBefore = s.money;
  evs = driveToObjective(eco, s, 2.5);                       // stop at destination, alighting
  const pay = evs.find(e => e.type === 'money' && e.reason === 'taxi');
  ok(!!pay && pay.delta > 0, 'fare paid on drop-off: +$' + (pay && pay.delta));
  const state = { money: moneyBefore, wanted: 0, health: 100, armor: 0 };
  applyEconomyEvents(state, evs);
  ok(state.money === moneyBefore + pay.delta, 'applyEconomyEvents folds the fare into main state');
  ok(eco.mission && eco.mission.phase === 'toPickup' && eco.mission.streak === 1,
    'next passenger spawns, streak=1 (SA shift continues)');
  // cancel with the mission key; auto-start stays suppressed while seated
  s.missionKey = true; eco.update(1 / 30, s); s.missionKey = false;
  ok(!eco.mission, 'mission key cancels the shift');
  eco.update(1 / 30, s);
  ok(!eco.mission, 'taxi does not auto-restart after a cancel until re-entry');
  s.inVehicle = false; eco.update(1 / 30, s);
  s.inVehicle = true; eco.update(1 / 30, s);
  ok(!!eco.mission, 're-entering the taxi starts a new shift');
  // leaving the car mid-fare fails after the grace timer
  s.inVehicle = false;
  for (let t = 0; t < ECONOMY.exitGrace + 1; t += 0.25) eco.update(0.25, s);
  ok(!eco.mission && eco.stats.missionsFailed >= 1, 'abandoning the taxi fails the mission after grace');
}

// ---- ambulance / fire / vigilante via mission key ------------------------------
{
  const eco = new Economy(fakeScene(), { random: rng(7), groundAt: () => 0 });
  const s = snap({ inVehicle: true, vehicleType: 'ambulance' });
  eco.update(1 / 30, s);
  ok(!eco.mission, 'ambulance does not auto-start (free driving stays free)');
  s.missionKey = true; eco.update(1 / 30, s); s.missionKey = false;
  ok(eco.mission && eco.mission.kind === 'ambulance', 'mission key starts ambulance mission');
  driveToObjective(eco, s, 2.5);
  ok(eco.mission.phase === 'toDest', 'patient aboard, hospital leg');
  const evs = driveToObjective(eco, s, 2.5);
  ok(evs.some(e => e.type === 'money' && e.reason === 'ambulance' && e.delta > 0),
    'ambulance leg pays');
}
{
  const eco = new Economy(fakeScene(), { random: rng(9), groundAt: () => 0 });
  const s = snap({ inVehicle: true, vehicleType: 'fire' });
  s.missionKey = true; eco.update(1 / 30, s); s.missionKey = false;
  ok(eco.mission && eco.mission.kind === 'fire', 'mission key starts fire mission');
  const o = eco.objective(); s.x = o.x + 8; s.z = o.z; s.speed = 0;   // park beside the fire
  let evs = [];
  for (let t = 0; t < ECONOMY.fire.extinguishTime + 1; t += 1 / 30) evs = evs.concat(eco.update(1 / 30, s));
  ok(evs.some(e => e.type === 'money' && e.reason === 'fire'), 'holding position puts the fire out and pays');
  ok(eco.mission.level === 2, 'fire mission levels up and chains the next fire');
}
{
  const eco = new Economy(fakeScene(), { random: rng(11), groundAt: () => 0 });
  const s = snap({ inVehicle: true, vehicleType: 'police', speed: 14 });
  s.missionKey = true; eco.update(1 / 30, s); s.missionKey = false;
  ok(eco.mission && eco.mission.kind === 'vigilante', 'mission key starts vigilante mission');
  let evs = [], rams = 0;
  for (let t = 0; t < 30 && eco.mission.level === 1; t += 1 / 30){
    const u = eco.mission.suspect; s.x = u.x; s.z = u.z; s.speed = 14;   // stay on his bumper
    const e = eco.update(1 / 30, s); evs = evs.concat(e);
    rams += e.filter(x => x.type === 'mission' && x.phase === 'ram').length;
  }
  ok(rams >= 2, 'ramming at speed damages the suspect (' + rams + ' hits)');
  ok(evs.some(e => e.type === 'money' && e.reason === 'vigilante'), 'stopping the suspect pays');
}
// sedan has no mission
{
  const eco = new Economy(fakeScene(), { random: rng(3), groundAt: () => 0 });
  const s = snap({ inVehicle: true, vehicleType: 'sedan', missionKey: true });
  const evs = eco.update(1 / 30, s);
  ok(!eco.mission && evs.some(e => e.type === 'toast'), 'sedan: mission key explains there is no mission');
}

// ---- Pay 'n' Spray: pay, clear stars, repair, cooldown --------------------------
{
  const eco = new Economy(fakeScene(), { random: rng(5), groundAt: () => 0 });
  const shop = eco.shops[0];
  const s = snap({ x: shop.x, z: shop.z, inVehicle: true, vehicleType: 'sedan',
    wanted: 3, carHealth: 40, money: 2000 });
  const evs = eco.update(1 / 30, s);
  const cost = sprayCost(3, 40);
  ok(evs.some(e => e.type === 'spray' && e.phase === 'done' && e.cost === cost),
    'driving into the bay sprays for $' + cost);
  ok(evs.some(e => e.type === 'wanted' && e.set === 0), 'spray clears all stars');
  ok(evs.some(e => e.type === 'repairVehicle'), 'spray repairs the car');
  ok(evs.some(e => e.type === 'money' && e.delta === -cost), 'spray charges the player');
  // still inside: no double charge; leave and re-enter during cooldown: denied
  let evs2 = eco.update(1 / 30, { ...s, wanted: 2 });
  ok(!evs2.some(e => e.type === 'spray'), 'sitting in the bay does not re-trigger');
  eco.update(1 / 30, { ...s, x: shop.x + 60 });                       // drive out
  evs2 = eco.update(1 / 30, { ...s, wanted: 2 });                     // back in, cooling down
  ok(!evs2.some(e => e.type === 'spray' && e.phase === 'done')
    && evs2.some(e => e.type === 'toast' && e.text.includes('冷卻')),
    'cooldown blocks an immediate second spray');
  // after cooldown it works again; clean+undamaged is refused free of charge
  for (let t = 0; t < ECONOMY.spray.cooldown + 1; t += 1) eco.update(1, { ...s, x: shop.x + 60 });
  evs2 = eco.update(1 / 30, { ...s, wanted: 0, carHealth: 100 });
  ok(!evs2.some(e => e.type === 'money'), 'clean car + no stars: no charge');
  eco.update(1 / 30, { ...s, x: shop.x + 60 });
  evs2 = eco.update(1 / 30, { ...s, wanted: 1, money: 10 });
  ok(evs2.some(e => e.type === 'spray' && e.phase === 'denied'), 'not enough money: spray denied');
  // on foot / too fast does not trigger
  const eco2 = new Economy(fakeScene(), { random: rng(5), groundAt: () => 0 });
  const sh2 = eco2.shops[0];
  const evs3 = eco2.update(1 / 30, snap({ x: sh2.x, z: sh2.z, wanted: 2 }));
  const evs4 = eco2.update(1 / 30, snap({ x: sh2.x, z: sh2.z, wanted: 2, inVehicle: true, vehicleType: 'sedan', speed: 20 }));
  ok(!evs3.concat(evs4).some(e => e.type === 'spray'), 'on foot or speeding through: no spray');
}

// ---- pickups: spawn ring, take, useless stays, respawn, follow ------------------
{
  const eco = new Economy(fakeScene(), { random: rng(21), groundAt: () => 0 });
  const s = snap({ health: 50, wanted: 2 });
  eco.update(1 / 30, s);
  const total = Object.values(ECONOMY.pickups.counts).reduce((a, b) => a + b, 0);
  ok(eco.pickups.filter(p => p.active).length === total, 'all ' + total + ' pickups spawn in the ring');
  ok(eco.pickups.every(p => Math.hypot(p.x, p.z) >= ECONOMY.pickups.ring[0] - 1),
    'pickups spawn at least ' + ECONOMY.pickups.ring[0] + ' m away (no instant grab)');
  // walk onto the money pickup
  const money = eco.pickups.find(p => p.kind === 'money');
  s.x = money.x; s.z = money.z;
  let evs = eco.update(1 / 30, s);
  ok(evs.some(e => e.type === 'pickup' && e.kind === 'money')
    && evs.some(e => e.type === 'money' && e.delta >= ECONOMY.pickups.money[0]),
    'money pickup pays out');
  ok(!money.active, 'taken pickup deactivates');
  // respawn after its timer, back in the ring round the (moved) player
  s.x += 500; s.z += 500;
  for (let t = 0; t < ECONOMY.pickups.respawn[1] + 1; t += 0.5) eco.update(0.5, s);
  ok(money.active && Math.hypot(money.x - s.x, money.z - s.z) <= ECONOMY.pickups.ring[1] + 1,
    'pickup respawns near the player after moving away');
  // health at full health is left alone; bribe needs stars; weapon gives ammo
  const eco2 = new Economy(fakeScene(), { random: rng(33), groundAt: () => 0 });
  const s2 = snap({ health: 100, wanted: 0 });
  eco2.update(1 / 30, s2);
  const hp = eco2.pickups.find(p => p.kind === 'health');
  s2.x = hp.x; s2.z = hp.z;
  evs = eco2.update(1 / 30, s2);
  ok(hp.active && !evs.some(e => e.type === 'health'), 'full health: medical pickup stays');
  const bribe = eco2.pickups.find(p => p.kind === 'bribe');
  s2.x = bribe.x; s2.z = bribe.z;
  evs = eco2.update(1 / 30, s2);
  ok(bribe.active && !evs.some(e => e.type === 'wanted'), 'no stars: bribe pickup stays');
  s2.wanted = 3;
  evs = eco2.update(1 / 30, s2);
  ok(!bribe.active && evs.some(e => e.type === 'wanted' && e.delta === -1),
    'with stars: bribe removes exactly one');
  const wp = eco2.pickups.find(p => p.kind === 'weapon');
  s2.x = wp.x; s2.z = wp.z;
  evs = eco2.update(1 / 30, s2);
  const wev = evs.find(e => e.type === 'weapon');
  ok(!!wev && wev.ammo > 0 && ['pistol', 'smg'].includes(wev.weaponId),
    'weapon pickup grants reserve ammo (' + (wev && wev.weaponId) + ' +' + (wev && wev.ammo) + ')');
  const armor = eco2.pickups.find(p => p.kind === 'armor');
  s2.x = armor.x; s2.z = armor.z;
  evs = eco2.update(1 / 30, s2);
  ok(evs.some(e => e.type === 'armor' && e.delta === ECONOMY.pickups.armor), 'armour pickup grants armour');
  // drive-over radius is bigger than on-foot
  const eco3 = new Economy(fakeScene(), { random: rng(21), groundAt: () => 0 });
  const s3 = snap({});
  eco3.update(1 / 30, s3);
  const m3 = eco3.pickups.find(p => p.kind === 'money');
  s3.x = m3.x + 2.4; s3.z = m3.z;
  eco3.update(1 / 30, s3);
  const onFoot = m3.active;
  s3.inVehicle = true; s3.vehicleType = 'sedan';
  eco3.update(1 / 30, s3);
  ok(onFoot && !m3.active, 'pickup radius: 2.4 m missed on foot, collected by car');
}

// ---- weapons: reserve ammo, reload, dry fire, pickups ------------------------------
{
  const hero = buildCharacter({});
  const w = new PlayerWeapons(hero);
  w.set(1);                                    // pistol, mag 17, reserve 51
  ok(w.ammo[1] === 17 && w.reserve[1] === 51, 'pistol starts 17 in mag, 51 reserve');
  ok(w.hudText().includes('17 / 51'), 'hud shows mag / reserve: ' + w.hudText());
  ok(!w.reload(), 'full magazine: manual reload refused');
  for (let i = 0; i < 17; i++){ w.trigger = true; w.step(0.3, true); w.trigger = false; w.step(0.01); }
  ok(w.ammo[1] === 0 && w.reloadT > 0, 'emptying the mag auto-starts a reload');
  w.step(2);
  ok(w.ammo[1] === 17 && w.reserve[1] === 34, 'reload refills from reserve (51->34)');
  w.reserve[1] = 5; w.ammo[1] = 0;
  ok(w.reload(), 'manual reload with short reserve starts');
  w.step(2);
  ok(w.ammo[1] === 5 && w.reserve[1] === 0, 'short reserve partly fills the magazine');
  w.ammo[1] = 0;
  const r = w.step(0.1, true);
  ok(r.empty && r.noAmmo && !r.reloading, 'dry fire with no reserve clicks empty');
  ok(w.hudText().includes('沒子彈'), 'hud warns when out of ammo');
  ok(w.addAmmo('pistol', 34) === 34 && w.reserve[1] === 34, 'addAmmo by id (weapon pickup)');
  ok(w.addAmmo('fist', 10) === 0 && w.addAmmo('nope', 10) === 0, 'addAmmo rejects melee/unknown');
  w.set(2);
  ok(w.ammoState()[2].mag === 30 && w.ammoState()[2].reserve === 90, 'smg starts 30 / 90');
  w.set(99); ok(w.index === 2, 'set() ignores out-of-range index');
}

console.log(fail ? 'SOME FAILED (' + fail + ')' : 'ALL PASS');
process.exit(fail ? 1 : 0);
