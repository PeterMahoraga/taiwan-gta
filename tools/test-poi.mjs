// node tools/test-poi.mjs : POI facilities (src/poiInteriors.js,
// src/config/poi.js) — enterable convenience stores / gas stations,
// hospital/school/temple/station entrance annexes on real footprints,
// generic airport terminals at the verified anchors.
// Geometry is checked in the facility local frame (door openings must be
// collider-free, walls/glass solid, drive lanes clear); streaming and
// siting run against synthetic roads and then the real shipped data
// (Taipei chunks + island tiles read from public/data).
import fs from 'node:fs';
import { PoiFacilities, buildConvenienceStore, buildGasStation, buildRestaurant,
  buildPharmacy, buildBank, SHOP_KINDS,
  buildFacadeAnnex, buildAirportTerminal, poiLocalToWorld } from '../src/poiInteriors.js';
import { encodeChunk, POI_KINDS } from '../src/chunkbin.js';
import { applyEconomyEvents } from '../src/economy.js';
import { POI, AIRPORT_TERMINALS } from '../src/config/poi.js';
import { IslandData } from '../src/islandData.js';
import { decodeChunk, HIGHWAY_TYPES } from '../src/chunkbin.js';
import { ISLAND_LOOK, AERO_KINDS } from '../src/config/island.js';

let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const fakeScene = () => ({ children: [], add(o){ this.children.push(o); },
  remove(o){ const i = this.children.indexOf(o); if (i >= 0) this.children.splice(i, 1); } });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// is local point (x,z) at head height inside any collider (with margin)?
const blocked = (f, x, z, y = 1.0, margin = 0.3) => f.colliders.some(c =>
  Math.abs(x - c.x) < c.hx + margin && Math.abs(z - c.z) < c.hz + margin && c.y0 < y && c.y1 > y);
function doorClear(f, label){
  let all = f.doors.length > 0;
  for (const d of f.doors){
    for (const t of [-d.w / 2 + 0.4, 0, d.w / 2 - 0.4])
      if (blocked(f, d.x + t, d.z)) all = false;
    // walk-through line: outside -> door -> inside (front doors face +z,
    // airside doors face -z; try both directions, one must be clear)
    const clear = sgn => {
      for (let s = -3; s <= 3; s += 0.4)
        if (blocked(f, d.x, d.z + sgn * s, 1.0, 0.25)) return false;
      return true;
    };
    if (!clear(1) && !clear(-1)) all = false;
  }
  ok(all, label + ': ' + f.doors.length + ' door opening(s) collider-free with a walk-through line');
}

// ---- builder geometry -----------------------------------------------------
{
  const conv = buildConvenienceStore({});
  doorClear(conv, 'convenience');
  ok(blocked(conv, 0, -POI.store.d / 2), 'convenience back wall is solid');
  ok(blocked(conv, 2.6, POI.store.d / 2), 'convenience glass pane is solid');
  ok(conv.signs.some(s => s.includes('便利商店')) && conv.signs.some(s => s.includes('24H')),
    'convenience signs: ' + conv.signs.join(' / '));
  ok(conv.parts.shelves >= 3 && conv.parts.fridges >= 5 && conv.parts.counters === 1,
    'convenience interior: shelves/fridges/counter ' + JSON.stringify(conv.parts));
  let meshes = 0; conv.group.traverse(o => { if (o.isMesh) meshes++; });
  ok(meshes <= 9, 'convenience draw calls bounded (' + meshes + ' meshes)');

  const gas = buildGasStation({});
  doorClear(gas, 'gas mini shop');
  ok(gas.parts.pumps === 4 && gas.parts.islands === 2, 'gas: 2 pump islands, 4 pumps');
  ok(gas.signs.some(s => s.includes('95無鉛')), 'gas price totem sign present');
  // drive lanes either side of the islands must be collider-free at car height
  let lanes = true;
  for (const lx of [-8.0, 8.0]) for (let z = -POI.gas.lotD / 2 + 1; z < POI.gas.lotD / 2; z += 1)
    if (blocked(gas, lx, z, 0.8, 0.9)) lanes = false;
  ok(lanes, 'gas drive-through lanes clear of colliders');
  ok(blocked(gas, -4.6 + 0.85, 0, 0.8, 0.1), 'gas pump itself is solid');

  // r15 shops: restaurant / pharmacy / bank geometry + signs + zones
  const rest = buildRestaurant({});
  doorClear(rest, 'restaurant');
  ok(rest.signs.some(x => x.includes('餐廳')) && rest.signs.some(x => x.includes('菜單')) &&
     rest.signs.some(x => x.includes('今日特餐')), 'restaurant signs: ' + rest.signs.join(' / '));
  ok(rest.parts.tables >= 4 && rest.parts.counters === 1 && rest.zones.some(z => z.kind === 'meal'),
    'restaurant interior: tables/counter/meal zone ' + JSON.stringify(rest.parts));
  ok(blocked(rest, 0, -POI.shop.restaurant.d / 2), 'restaurant back wall is solid');
  const pharm = buildPharmacy({});
  doorClear(pharm, 'pharmacy');
  ok(pharm.signs.some(x => x.includes('藥局')) && pharm.signs.some(x => x.includes('處方箋櫃檯')),
    'pharmacy signs: ' + pharm.signs.join(' / '));
  ok(pharm.parts.shelves >= 3 && pharm.zones.some(z => z.kind === 'medicine'),
    'pharmacy interior: shelves/medicine zone ' + JSON.stringify(pharm.parts));
  const bank = buildBank({});
  doorClear(bank, 'bank');
  ok(bank.signs.some(x => x.includes('銀行')) && bank.signs.some(x => x.includes('ATM')) &&
     bank.signs.some(x => x.includes('櫃檯')), 'bank signs: ' + bank.signs.join(' / '));
  ok(bank.parts.tellers === 3 && bank.parts.atms === 2 &&
     bank.zones.some(z => z.kind === 'bank') && bank.zones.some(z => z.kind === 'atm'),
    'bank interior: tellers/ATMs/deposit+withdraw zones ' + JSON.stringify(bank.parts));
  for (const f of [rest, pharm, bank]){
    let m = 0; f.group.traverse(o => { if (o.isMesh) m++; });
    ok(m <= 11, f.kind + ' draw calls bounded (' + m + ' meshes)');
    ok(POI.brands[f.kind].includes(f.name), f.kind + ' fictional brand: ' + f.name);
  }
  // chunkbin already carries the three kind codes; roundtrip must keep them
  ok(['restaurant', 'pharmacy', 'bank'].every(k => POI_KINDS.includes(k)),
    'chunkbin POI_KINDS includes restaurant/pharmacy/bank');
  {
    const enc = encodeChunk(0, 0, { pois: SHOP_KINDS.map((kind, i) =>
      ({ id: 100 + i, kind, point: [i * 10, i * -10] })) });
    const dec = decodeChunk(enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength));
    ok(dec.pois.map(p => p.kind).join() === SHOP_KINDS.join(),
      'chunkbin roundtrip keeps shop kinds: ' + dec.pois.map(p => p.kind).join());
  }

  for (const [kind, name, depth] of [['hospital', '測試醫院', 9.5], ['school', '測試國小', 6.5],
                                     ['temple', '測試宮', 11], ['station', '臺中車站', 9.5]]){
    const f = buildFacadeAnnex({ kind, name, width: 22, depth });
    doorClear(f, kind + ' lobby');
    ok(f.lobby && f.signs.includes(name), kind + ' lobby annex with name sign ' + name);
  }
  const hosp = buildFacadeAnnex({ kind: 'hospital', name: '測試醫院', width: 22, depth: 9.5 });
  ok(hosp.signs.some(s => s.includes('急診')) && hosp.zones.some(z => z.kind === 'heal'),
    'hospital: 急診 sign + heal zone');
  const flat = buildFacadeAnnex({ kind: 'hospital', name: '測試醫院', width: 22, depth: 0 });
  ok(!flat.lobby && flat.signs.includes('入口') && flat.signs.includes('測試醫院'),
    'hospital facade-only fallback still has sign + 入口 (tight street)');
  const temple = buildFacadeAnnex({ kind: 'temple', name: '測試宮', width: 20, depth: 11 });
  ok(temple.parts.altar === 1 && temple.signs.includes('正殿'), 'temple: 廟埕/正殿/altar');

  const term = buildAirportTerminal({ name: '桃園國際機場', sub: '第一航廈 Terminal 1' });
  doorClear(term, 'terminal');
  ok(term.doors.length === 6, 'terminal: 3 landside + 3 airside doors');
  ok(term.signs.some(s => s.includes('桃園國際機場')) && term.signs.some(s => s.includes('登機門')) &&
     term.signs.some(s => s.includes('安檢')) && term.signs.some(s => s.includes('往停機坪')),
    'terminal signs: name/gates/security/apron');
  ok(term.parts.counters === 6 && term.parts.gates === 3, 'terminal counters + gates');
  // through-route: landside centre door -> hall -> airside centre door
  let route = true;
  for (let z = POI.terminal.d / 2 + 3; z >= -POI.terminal.d / 2 - 3; z -= 0.5)
    if (blocked(term, 0, z, 1.0, 0.3)) route = false;
  ok(route, 'terminal through-route landside->apron collider-free');
}

// ---- streaming + interact on synthetic roads ------------------------------
function fakeRapier(){
  const bodies = new Set();
  const chain = () => { const o = { setTranslation(){ return o; }, setRotation(){ return o; },
    setFriction(){ return o; } }; return o; };
  return { bodies,
    RAPIER: { RigidBodyDesc: { fixed: chain }, ColliderDesc: { cuboid: chain } },
    world: { createRigidBody(){ const b = {}; bodies.add(b); return b; },
      createCollider(){ return {}; },
      removeRigidBody(b){ bodies.delete(b); } } };
}
// grid roads every 300 m; cover 1 on the carriageway, 0 elsewhere
const gridRoad = (x, z) => {
  const vx = Math.round(x / 300) * 300, hz = Math.round(z / 300) * 300;
  return Math.abs(x - vx) < Math.abs(z - hz)
    ? { x: vx, z, cx: vx, cz: z, w: 11, yaw: 0 }
    : { x, z: hz, cx: x, cz: hz, w: 11, yaw: Math.PI / 2 };
};
const gridCover = (x, z) => {
  const vx = Math.round(x / 300) * 300, hz = Math.round(z / 300) * 300;
  return Math.min(Math.abs(x - vx), Math.abs(z - hz)) < 7 ? 1 : 0;
};
{
  const scene = fakeScene(), phys = fakeRapier();
  const poi = new PoiFacilities(scene, { roadPoint: gridRoad, coverAt: gridCover, groundAt: () => 0 });
  poi.addColliders(phys.RAPIER, phys.world);
  const focus = { x: -85561, z: 100087 };   // Taichung, outside the Taipei rect
  const snap = { night: false, inVehicle: false, speed: 0, money: 1000, health: 60, carHealth: 50 };
  for (let i = 0; i < 8; i++) poi.update(0.7, focus, snap);
  const st = poi.stats;
  ok(st.convenience >= 2 && st.convenience <= POI.stream.convenience.cap,
    'streaming: ' + st.convenience + ' convenience stores around player (cap ' + POI.stream.convenience.cap + ')');
  ok(st.gas >= 1 && st.gas <= POI.stream.gas.cap, 'streaming: ' + st.gas + ' gas station(s)');
  ok(phys.bodies.size === st.colliders && st.colliders > 0,
    'collider bodies created for streamed facilities (' + phys.bodies.size + ')');
  for (const kind of SHOP_KINDS)
    ok(st[kind] >= 1 && st[kind] <= POI.stream[kind].cap,
      'streaming: ' + st[kind] + ' ' + kind + '(s) around player (cap ' + POI.stream[kind].cap + ')');
  ok(st.drawCalls <= st.convenience * 9 + st.gas * 10 +
     (st.restaurant + st.pharmacy + st.bank) * 11 + 2,
    'draw calls bounded: ' + st.drawCalls + ' for ' + poi.active.size + ' facilities');
  // shops keep their spacing from each other and from convenience stores
  {
    const shops = [...poi.active.values()].filter(f => SHOP_KINDS.includes(f.kind));
    let minD = 1e9;
    for (const a of shops) for (const b of poi.active.values())
      if (a !== b && (SHOP_KINDS.includes(b.kind) || b.kind === 'convenience'))
        minD = Math.min(minD, Math.hypot(a.x - b.x, a.z - b.z));
    ok(minD >= 85, 'shop spacing vs shops/convenience >= 85 m (min ' + Math.round(minD) + ' m)');
    ok(shops.every(f => f.source === 'procedural cell'),
      'shops sited procedurally (no shipped POI data): ' + shops.map(f => f.kind).join(','));
  }
  // no facility footprint sits on a carriageway
  let onRoad = false;
  for (const f of poi.active.values())
    for (const [lx, lz] of [[0, 0], [-4, -3], [4, 3], [-4, 3], [4, -3]]){
      const [wx, wz] = poiLocalToWorld(f, lx, lz);
      if (gridCover(wx, wz) === 1) onRoad = true;
    }
  ok(!onRoad, 'sited facilities clear of carriageways');
  ok(poi.mapPoints().length === poi.active.size, 'mapPoints covers active facilities');
  ok(poi.doors().length >= st.convenience + st.gas, 'doors() reports entrances');

  // interact at a convenience counter
  const conv = [...poi.active.values()].find(f => f.kind === 'convenience');
  const buy = conv.zones.find(z => z.kind === 'buy');
  const [bx, bz] = poiLocalToWorld(conv, buy.x, buy.z);
  poi.update(0.1, { x: bx, z: bz }, snap);
  ok(poi.prompt().includes('按 F'), 'prompt at counter: ' + poi.prompt());
  const evs = poi.interact();
  ok(evs.some(e => e.type === 'money' && e.delta === -POI.prices.snack) &&
     evs.some(e => e.type === 'health' && e.delta === POI.prices.snackHealth),
    'buy: money/health events ' + JSON.stringify(evs.map(e => e.type)));
  poi.update(0.1, { x: bx, z: bz }, { ...snap, money: 5 });
  ok(!poi.interact().some(e => e.type === 'money'), 'buy denied when broke (toast only)');
  poi.update(0.1, { x: bx, z: bz }, { ...snap, health: 100 });
  ok(!poi.interact().some(e => e.type === 'money'), 'buy skipped at full health');

  // interact at a gas pump, in a damaged car
  const gas = [...poi.active.values()].find(f => f.kind === 'gas');
  const [gx, gz] = poiLocalToWorld(gas, 0, 2.9);
  poi.update(0.1, { x: gx, z: gz }, { ...snap, inVehicle: true, speed: 0 });
  ok(poi.prompt().includes('加油') && poi.prompt().includes('修車'), 'pump prompt: ' + poi.prompt());
  ok(poi.interact().some(e => e.type === 'fuel'), 'F at pump emits fuel event');
  ok(poi.interact('repair').some(e => e.type === 'repairVehicle'), 'H at pump emits repairVehicle');
  poi.update(0.1, { x: gx, z: gz }, { ...snap, inVehicle: true, speed: 9 });
  ok(poi.prompt() === '', 'no pump prompt while moving');

  // interact at the r15 shops: meal, medicine, bank deposit + ATM withdraw
  const atZone = (kind, zoneKind, snapIn) => {
    // moving to a shop re-streams around it; let builds finish, then take
    // the nearest shop of the kind and stand in its zone
    let f = [...poi.active.values()].find(v => v.kind === kind);
    let zone = f.zones.find(z => z.kind === zoneKind);
    let [zx, zz] = poiLocalToWorld(f, zone.x, zone.z);
    for (let i = 0; i < 6; i++) poi.update(0.7, { x: zx, z: zz }, snapIn);
    f = [...poi.active.values()].filter(v => v.kind === kind)
      .sort((a, b) => Math.hypot(a.x - zx, a.z - zz) - Math.hypot(b.x - zx, b.z - zz))[0];
    zone = f.zones.find(z => z.kind === zoneKind);
    [zx, zz] = poiLocalToWorld(f, zone.x, zone.z);
    poi.update(0.1, { x: zx, z: zz }, snapIn);
    return f;
  };
  atZone('restaurant', 'meal', snap);
  ok(poi.prompt().includes('點餐'), 'restaurant prompt: ' + poi.prompt());
  {
    const evs = poi.interact();
    ok(evs.some(e => e.type === 'money' && e.delta === -POI.prices.meal) &&
       evs.some(e => e.type === 'health' && e.delta === POI.prices.mealHealth),
      'meal: money/health events');
  }
  atZone('restaurant', 'meal', { ...snap, health: 100 });
  ok(!poi.interact().some(e => e.type === 'money'), 'meal skipped at full health');
  atZone('pharmacy', 'medicine', snap);
  ok(poi.prompt().includes('買藥'), 'pharmacy prompt: ' + poi.prompt());
  {
    const evs = poi.interact();
    ok(evs.some(e => e.type === 'money' && e.delta === -POI.prices.medicine) &&
       evs.some(e => e.type === 'health' && e.delta === POI.prices.medicineHealth),
      'medicine: money/health events');
  }
  atZone('pharmacy', 'medicine', { ...snap, money: 5 });
  ok(!poi.interact().some(e => e.type === 'money'), 'medicine denied when broke');
  {
    // bank: deposit at the counter, withdraw at the ATM, through the real
    // economy applier so state.money / state.bankBalance stay consistent
    const state = { money: 1250, bankBalance: 0, health: 60 };
    const bsnap = () => ({ ...snap, money: state.money, bankBalance: state.bankBalance });
    atZone('bank', 'bank', bsnap());
    ok(poi.prompt().includes('存款'), 'bank counter prompt: ' + poi.prompt());
    let evs = poi.interact();
    ok(evs.some(e => e.type === 'bank' && e.balance === POI.prices.bankStep) &&
       evs.some(e => e.type === 'money' && e.delta === -POI.prices.bankStep),
      'deposit: money+bank events ' + JSON.stringify(evs.map(e => e.type)));
    // mashing F before the next snapshot must not deposit the same cash twice
    evs = poi.interact();
    ok(evs.some(e => e.type === 'bank' && e.balance === POI.prices.bankStep * 2),
      'second deposit capped by remaining cash (balance ' + poi.bankBalance + ')');
    evs = poi.interact();
    ok(!evs.some(e => e.type === 'bank') || poi.bankBalance <= 1250,
      'deposits never exceed cash on hand (balance ' + poi.bankBalance + ')');
    applyEconomyEvents(state, [{ type: 'money', delta: -poi.bankBalance },
      { type: 'bank', balance: poi.bankBalance }]);
    ok(state.money === 1250 - poi.bankBalance && state.bankBalance === poi.bankBalance,
      'economy applier: cash/balance consistent (' + state.money + '/' + state.bankBalance + ')');
    atZone('bank', 'atm', bsnap());
    ok(poi.prompt().includes('ATM 提款'), 'ATM prompt: ' + poi.prompt());
    const before = poi.bankBalance;
    evs = poi.interact();
    ok(evs.some(e => e.type === 'money' && e.delta === Math.min(POI.prices.bankStep, before)) &&
       poi.bankBalance === before - Math.min(POI.prices.bankStep, before),
      'ATM withdraw: cash back, balance ' + before + ' -> ' + poi.bankBalance);
    // drain the account, then withdrawal is a toast only
    for (let i = 0; i < 6 && poi.bankBalance > 0; i++) poi.interact();
    ok(poi.bankBalance === 0 && !poi.interact().some(e => e.type === 'money'),
      'ATM withdraw denied at zero balance');
    ok(poi.debugState().bankBalance === 0 && poi.stats.bankBalance === 0,
      'bank balance exposed in stats/debugState');
  }
  // low quality shrinks the shop caps (fresh instance: caps limit new builds)
  {
    const low = new PoiFacilities(fakeScene(), { roadPoint: gridRoad, coverAt: gridCover, groundAt: () => 0 });
    low.setQuality('low');
    for (let i = 0; i < 10; i++) low.update(0.7, focus, snap);
    ok(low.stats.restaurant <= 2 && low.stats.pharmacy <= 1 && low.stats.bank <= 1 &&
       low.stats.restaurant >= 1,
      'low quality shop caps: ' + low.stats.restaurant + '/' + low.stats.pharmacy + '/' + low.stats.bank);
    low.dispose();
  }

  // night toggle reaches night-only glow meshes
  poi.update(0.1, focus, { ...snap, night: true });
  let nightOn = false;
  for (const f of poi.active.values()) f.group.traverse(o => { if (o.userData.nightOnly && o.visible) nightOn = true; });
  ok(nightOn, 'night glow visible at night');

  // streaming away drops facilities and their bodies
  const bodiesBefore = phys.bodies.size;
  const idsBefore = new Set(poi.active.keys());
  for (let i = 0; i < 8; i++) poi.update(0.7, { x: focus.x + 6000, z: focus.z + 6000 }, snap);
  ok(![...poi.active.values()].some(f => Math.hypot(f.x - focus.x, f.z - focus.z) < 900),
    'facilities behind the player are dropped');
  ok(![...poi.active.keys()].some(id => idsBefore.has(id)) &&
     phys.bodies.size === poi.stats.colliders,
    'collider bodies recycled on drop (' + bodiesBefore + ' -> ' + phys.bodies.size +
    ', old facilities gone)');
  poi.dispose();
  ok(poi.active.size === 0 && phys.bodies.size === 0, 'dispose removes everything');
}

// ---- real shipped data -----------------------------------------------------
const fsFetch = url => {
  const path = 'public/' + url.replace(/^data\//, 'data/');
  const buf = fs.readFileSync(path);
  return Promise.resolve({ ok: true,
    json: () => Promise.resolve(JSON.parse(buf.toString('utf8'))),
    arrayBuffer: () => Promise.resolve(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)) });
};
const islandData = await new IslandData().load(fsFetch);
// nearest road from loaded island tiles (what main's island.nearestRoad does)
function tileRoad(x, z, maxR = 500){
  let best = null, bd = maxR * maxR;
  for (const t of islandData.tiles.values()){
    if (Math.hypot(t.cx - x, t.cz - z) > maxR + 800) continue;
    for (const r of t.roads){
      if (r.flags & 3) continue;
      const w = ISLAND_LOOK.roadWidth[HIGHWAY_TYPES[r.hw]] ?? 4;
      if (w < 3) continue;
      for (let k = 0; k + 3 < r.pts.length; k += 2){
        const ax = r.pts[k] + t.cx, az = r.pts[k + 1] + t.cz;
        const bx = r.pts[k + 2] + t.cx, bz = r.pts[k + 3] + t.cz;
        const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
        const qx = ax + dx * u, qz = az + dz * u, d2 = (qx - x) ** 2 + (qz - z) ** 2;
        if (d2 < bd){ bd = d2; best = { x: qx, z: qz, cx: qx, cz: qz, w, yaw: Math.atan2(dx, dz), name: r.name }; }
      }
    }
  }
  return best;
}
async function runAt(poi, x, z, snap, rounds = 26){
  await islandData.preload(x, z, 1100);
  for (let i = 0; i < rounds; i++){ poi.update(0.7, { x, z }, snap); await sleep(15); }
}
const snap0 = { night: false, inVehicle: false, speed: 0, money: 1000, health: 80, carHealth: 80 };
{
  // Taipei / NTUT: real OSM convenience POIs + facades from chunk buildings
  const poi = new PoiFacilities(fakeScene(), { islandData, roadPoint: tileRoad,
    groundAt: () => 0, fetchImpl: fsFetch });
  await runAt(poi, 0, 0, snap0);
  const convs = [...poi.active.values()].filter(f => f.kind === 'convenience');
  const poiConvs = convs.filter(f => f.source.startsWith('OSM POI'));
  ok(poiConvs.length >= 1 && convs.length >= 3,
    'Taipei: ' + convs.length + ' convenience store(s) near NTUT, ' + poiConvs.length +
    ' from real OSM POIs (' + poiConvs.map(f => f.source).join(', ') + '), rest procedural fill');
  const facades = [...poi.active.values()].filter(f => ['hospital', 'school', 'temple', 'station'].includes(f.kind));
  ok(facades.length >= 1, 'Taipei: ' + facades.length + ' facade annex(es): ' +
    facades.map(f => f.kind + ':' + f.name + (f.lobby ? '(lobby)' : '(facade)')).join(' '));
  for (const kind of SHOP_KINDS){
    const shops = [...poi.active.values()].filter(f => f.kind === kind);
    const near = shops.length ? Math.min(...shops.map(f => Math.hypot(f.x, f.z))) : 1e9;
    ok(shops.length >= 1 && near < 650,
      'Taipei: ' + shops.length + ' ' + kind + '(s), nearest ' + Math.round(near) + ' m (' +
      shops.map(f => f.name).join(' ') + ')');
  }
  poi.dispose();
}
{
  // Taichung station area: island-tile footprints + station label name
  const poi = new PoiFacilities(fakeScene(), { islandData, roadPoint: tileRoad,
    groundAt: (x, z) => islandData.heightAt(x, z), fetchImpl: fsFetch });
  await runAt(poi, -85574, 100080, snap0);
  const facades = [...poi.active.values()].filter(f => ['hospital', 'school', 'temple', 'station'].includes(f.kind));
  ok(facades.length >= 2, 'Taichung: ' + facades.length + ' facade annex(es): ' +
    facades.map(f => f.kind + ':' + f.name + (f.lobby ? '(lobby)' : '(facade)')).join(' '));
  ok(facades.some(f => f.kind === 'station' && f.name.includes('臺中')),
    'Taichung station facade named from label: ' +
    facades.filter(f => f.kind === 'station').map(f => f.name).join(','));
  ok(poi.stats.convenience + poi.stats.gas >= 2,
    'Taichung: procedural stores/gas present (' + poi.stats.convenience + ' conv, ' + poi.stats.gas + ' gas)');
  ok(SHOP_KINDS.every(k => poi.stats[k] >= 1),
    'Taichung: shops present (' + SHOP_KINDS.map(k => k + ' ' + poi.stats[k]).join(', ') + ')');
  poi.dispose();
}
{
  // Kaohsiung: same checks in the south
  const poi = new PoiFacilities(fakeScene(), { islandData, roadPoint: tileRoad,
    groundAt: (x, z) => islandData.heightAt(x, z), fetchImpl: fsFetch });
  await runAt(poi, -124334, 265668, snap0);
  const facades = [...poi.active.values()].filter(f => ['hospital', 'school', 'temple', 'station'].includes(f.kind));
  ok(facades.length >= 1, 'Kaohsiung: ' + facades.length + ' facade annex(es): ' +
    facades.map(f => f.kind + ':' + f.name + (f.lobby ? '(lobby)' : '(facade)')).join(' '));
  ok(SHOP_KINDS.every(k => poi.stats[k] >= 1),
    'Kaohsiung: shops present (' + SHOP_KINDS.map(k => k + ' ' + poi.stats[k]).join(', ') + ')');
  poi.dispose();
}
// r15 small airfields: five placed from aero-layer anchors; 金門/馬祖
// deliberately absent (outside the shipped island data, see config/poi.js)
ok(['tnn', 'cyi', 'ttt', 'hun', 'mzg'].every(id => AIRPORT_TERMINALS.some(t => t.id === id)),
  'r15 terminals listed: 臺南/嘉義/臺東/花蓮/澎湖');
ok(!AIRPORT_TERMINALS.some(t => /金門|馬祖/.test(t.name)),
  '金門/馬祖 not placed (no island tiles there; documented in config/poi.js)');
// point inside an apron/helipad outline? coverAt only stamps the outline
// band, so a footprint inside a big apron reads as free cover (r15 花蓮）
function inApronPoly(x, z){
  for (const tile of islandData.tiles.values()){
    if (Math.hypot(tile.cx - x, tile.cz - z) > 1600) continue;
    for (const a of tile.aero){
      const kind = AERO_KINDS[a.kind];
      if (kind !== 'apron' && kind !== 'helipad') continue;
      let inside = false;
      const q = a.pts;
      for (let i = 0, j = q.length - 2; i < q.length; j = i, i += 2){
        const xi = q[i] + tile.cx, zi = q[i + 1] + tile.cz;
        const xj = q[j] + tile.cx, zj = q[j + 1] + tile.cz;
        if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
      }
      if (inside) return true;
    }
  }
  return false;
}
for (const t of AIRPORT_TERMINALS){
  const poi = new PoiFacilities(fakeScene(), { islandData, roadPoint: tileRoad,
    groundAt: (x, z) => islandData.heightAt(x, z), fetchImpl: fsFetch });
  await runAt(poi, t.x, t.z, snap0, 30);
  const term = [...poi.active.values()].find(f => f.kind === 'terminal');
  ok(!!term, t.name + t.sub + ': terminal placed');
  if (term){
    ok(term.placement !== 'fallback-anchor',
      t.id + ' placement searched on real data (' + term.placement + ' at ' +
      Math.round(term.x) + ',' + Math.round(term.z) + ', ' +
      Math.round(Math.hypot(term.x - t.x, term.z - t.z)) + ' m from anchor)');
    // footprint clear of buildings / roads / apron
    let dirty = 0, samples = 0;
    const w = POI.terminal.w * (term.scale || 1), d = POI.terminal.d * (term.scale || 1);
    for (let lx = -w / 2; lx <= w / 2; lx += 6) for (let lz = -d / 2; lz <= d / 2; lz += 5){
      const [wx, wz] = poiLocalToWorld(term, lx, lz);
      const cov = islandData.coverAt(wx, wz);
      samples++;
      if (cov === 1 || cov === 2 || cov === 3) dirty++;
    }
    ok(dirty === 0, t.id + ' footprint clear of road/building/apron cover (' + dirty + '/' + samples + ' dirty)');
    // apron reachable ahead of the airside doors
    let apron = false;
    for (const ahead of [30, 60, 100, 150, 220, 300]){
      const [ax, az] = poiLocalToWorld(term, 0, -d / 2 - ahead);
      if (islandData.coverAt(ax, az) === 3) apron = true;
    }
    ok(apron, t.id + ' airside doors face apron cover within 300 m');
    ok(term.doors.length === 6 && term.signs.some(s => s.includes(t.name)),
      t.id + ' doors + name sign');
    // footprint not inside an apron outline (cover alone cannot see it)
    let inApron = 0;
    for (const [lx, lz] of [[0, 0], [-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]]){
      const [wx, wz] = poiLocalToWorld(term, lx, lz);
      if (inApronPoly(wx, wz)) inApron++;
    }
    ok(inApron === 0, t.id + ' footprint outside apron outlines (' + inApron + '/5 points inside)');
    // door openings + through-route at the placed scale
    doorClear(term, t.id + ' terminal');
    let route = true;
    for (let lz = d / 2 + 3; lz >= -d / 2 - 3; lz -= 0.5)
      if (blocked(term, 0, lz, 1.0, 0.3)) route = false;
    ok(route, t.id + ' through-route landside->apron collider-free at scale ' + (term.scale || 1));
    if (['tnn', 'cyi', 'ttt', 'hun', 'mzg'].includes(t.id)){
      // strict r15 siting: searched (not weak/fallback), entrance near a
      // road, airside walk reaches aero cover with no building in between
      ok(term.placement === 'searched', t.id + ' placement searched (not weak/fallback)');
      const [fx, fz] = poiLocalToWorld(term, 0, d / 2 + 4);
      const rp = tileRoad(fx, fz, 400);
      const roadD = rp ? Math.hypot(rp.cx - fx, rp.cz - fz) : 999;
      ok(roadD < 160, t.id + ' entrance ' + Math.round(roadD) + ' m from a road (' +
        (rp ? (rp.name || 'unnamed') : 'none') + ')');
      let reached = 0, blockedBy = 0;
      for (let ahead = 10; ahead <= 300 && !reached; ahead += 10){
        const [ax, az] = poiLocalToWorld(term, 0, -d / 2 - ahead);
        const cov = islandData.coverAt(ax, az);
        if (cov === 3) reached = ahead;
        else if (cov === 2) blockedBy = ahead;
      }
      ok(reached > 0 && !blockedBy,
        t.id + ' airside walk reaches apron/taxiway cover at ' + reached +
        ' m with no building before it' + (blockedBy ? ' (building at ' + blockedBy + ' m)' : ''));
    }
  }
  poi.dispose();
}

console.log(fail ? 'SOME FAILED (' + fail + ')' : 'ALL PASS');
process.exit(fail ? 1 : 0);
