// Street-life test (node tools/test-life.mjs): pedestrian behaviour
// diversity, bus stops + scheduled stopping bus with passenger exchange
// and player boarding, night neon caps, night-market stalls/vendors/crowd.
// Real island tiles, numbers only (no GPU): screenshots are the visual
// acceptance, this proves the state machines.
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { IslandData, decodeTile } from '../src/islandData.js';
import { AmbientPopulation } from '../src/ambient.js';
import { LifeSystem, nightFactorForHour, projectLL } from '../src/life.js';
import { LIFE } from '../src/config/life.js';
import { buildCharacter, ANIM_STATES } from '../src/character.js';

let fail = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) fail++;
};
const rng = seed => () => {
  seed |= 0; seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};
const CITY_RECT = { minX: -893, maxX: 1125, minZ: -1033, maxZ: 626 };
const inCity = (x, z) => x > CITY_RECT.minX - 10 && x < CITY_RECT.maxX + 10 &&
  z > CITY_RECT.minZ - 10 && z < CITY_RECT.maxZ + 10;
const root = new URL('../public/data/island/', import.meta.url);
function loadTiles(data, focus, r = 1) {
  const tx = Math.floor(focus.x / 1024), tz = Math.floor(focus.z / 1024);
  for (let a = tx - r; a <= tx + r; a++) for (let b = tz - r; b <= tz + r; b++) {
    if (data.tiles.has(data.key(a, b))) continue;
    const url = new URL(`t/${a}/${b}.bin`, root);
    if (!existsSync(url)) continue;
    let buf = readFileSync(url);
    if (buf[0] === 0x1f) buf = gunzipSync(buf);
    data.tiles.set(data.key(a, b),
      decodeTile(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)));
  }
}
function makeWorld(lat, lon, seed, quality = 'high') {
  const focus = { ...projectLL(lat, lon), y: 0 };
  const data = new IslandData();
  loadTiles(data, focus);
  focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
  const scene = { add() {}, remove() {} };
  const amb = new AmbientPopulation(scene, {
    islandData: data,
    groundY: (x, z) => Math.max(data.heightAt(x, z), -0.6),
    exclude: inCity, random: rng(seed),
  });
  amb.setQuality(quality);
  const life = new LifeSystem(scene, {
    ambient: amb, groundY: (x, z) => Math.max(data.heightAt(x, z), -0.6),
    exclude: inCity, quality, random: rng(seed + 1),
  });
  return { data, amb, life, focus };
}
function step(w, secs, hour = 13, opts = {}) {
  const dt = 1 / 20;
  for (let t = 0; t < secs; t += dt) {
    w.amb.update(dt, w.focus, { heading: { x: 0.3, z: -0.95 }, ...opts });
    w.life.update(dt, w.focus, { hour });
  }
}

// ---- character poses -------------------------------------------------------
{
  for (const s of ['phone', 'chat', 'wait', 'vendor', 'browse'])
    check(`anim state ${s} exists`, ANIM_STATES.includes(s));
  const c = buildCharacter({});
  const pose = state => {
    for (let i = 0; i < 40; i++) c.animate(1 / 30, 0, true, false, { state });
    return {
      neckX: c.parts.neck.rotation.x, neckY: c.parts.neck.rotation.y,
      shRx: c.parts.armR.sh.rotation.x, elR: c.parts.armR.el.rotation.x,
      torsoX: c.parts.torso.rotation.x,
      phoneVisible: c.parts.armR.el.children.some(o => o.visible && o.children?.length === 2),
    };
  };
  const phone = pose('phone'), wait = pose('wait'), vendor = pose('vendor');
  check('phone pose: head down, phone shown', phone.neckX > 0.35 && phone.phoneVisible,
    `neckX=${phone.neckX.toFixed(2)}`);
  check('wait pose: arms crossed, head turns', wait.elR < -1.7 && !wait.phoneVisible,
    `elR=${wait.elR.toFixed(2)}`);
  check('vendor pose: leaning over counter, arms working',
    vendor.torsoX > 0.15 && vendor.shRx < -0.5, `torsoX=${vendor.torsoX.toFixed(2)}`);
  check('night factor ramp', nightFactorForHour(12) === 0 &&
    nightFactorForHour(21) === 1 && nightFactorForHour(18.25) > 0.4 &&
    nightFactorForHour(18.25) < 0.6);
}

// ---- behaviour diversity + bus stops (板橋） --------------------------------
{
  const w = makeWorld(25.0143, 121.4672, 4242);
  step(w, 16);
  const bc = w.amb.stats.behavior;
  const total = Object.values(bc).reduce((a, b) => a + b, 0);
  console.log('  behavior', JSON.stringify(bc), 'stops', w.life.stats.stops,
    'neon', w.life.stats.neon, 'life draw calls', w.life.stats.drawCalls);
  check('NPCs active', total >= 12, `total=${total}`);
  check('not everyone just walks', bc.walk < total * 0.85,
    `walk=${bc.walk}/${total}`);
  check('phone + chat + wait all present',
    bc.phone >= 1 && bc.chat >= 2 && bc.wait >= 1, JSON.stringify(bc));
  const chatNpcs = w.amb.npcs.filter(n => !n.gone && n.mode === 'chat');
  const paired = chatNpcs.filter(n => n.partner && !n.partner.gone);
  check('chat NPCs are paired face-to-face', paired.length >= 2 &&
    paired.every(n => Math.hypot(n.x - n.partner.x, n.z - n.partner.z) < 2.2),
    `paired=${paired.length}/${chatNpcs.length}`);
  check('bus stops generated on major roads', w.life.stats.stops >= 4,
    `stops=${w.life.stats.stops}`);
  check('stops have names + wait anchors',
    w.life.stops.every(s => s.name) &&
    w.amb.lifeAnchors.wait.length === w.life.stops.length * LIFE.bus.waitersPerStop);
  const sep = Math.min(...w.life.stops.flatMap((a, i) =>
    w.life.stops.slice(i + 1).map(b => Math.hypot(a.x - b.x, a.z - b.z))), Infinity);
  check('stop spacing respected', sep >= 55, `min sep=${sep.toFixed(0)}m`);
  check('neon signs generated (day, muted)', w.life.stats.neon >= 10,
    `neon=${w.life.stats.neon}`);
  check('life draw calls bounded', w.life.stats.drawCalls <= 14,
    `calls=${w.life.stats.drawCalls}`);

  // stationary durations: a phone NPC returns to walking within its bound
  const phoneNpc = w.amb.npcs.find(n => !n.gone && n.mode === 'phone');
  if (phoneNpc) {
    const dur = phoneNpc.modeDur;
    check('phone duration in config bounds',
      dur >= LIFE.behavior.duration.phone[0] && dur <= LIFE.behavior.duration.phone[1],
      `dur=${dur.toFixed(1)}s`);
    phoneNpc.modeT = dur - 0.05;
    step(w, 0.5);
    check('phone NPC resumes walking after duration',
      phoneNpc.gone || phoneNpc.mode !== 'phone', `mode=${phoneNpc.mode}`);
  }
  // frightened stationary NPC flees like a walker
  const still = w.amb.npcs.find(n => !n.gone && !n.dead && n.mode !== 'walk');
  if (still) {
    const x0 = still.x, z0 = still.z;
    still.flee = 2.5;
    step(w, 1.2);
    check('frightened stationary NPC drops it and runs',
      still.mode === 'walk' && Math.hypot(still.x - x0, still.z - z0) > 1.5,
      `mode=${still.mode} moved=${Math.hypot(still.x - x0, still.z - z0).toFixed(1)}m`);
  }
  // night: neon brightens
  step(w, 3, 21.5);
  check('neon bright at night', w.life.night > 0.9 &&
    w.life.mats.neon.color.r > 1.6, `night=${w.life.night.toFixed(2)} k=${w.life.mats.neon.color.r.toFixed(2)}`);
  // low quality caps shrink
  const wLow = makeWorld(25.0143, 121.4672, 4242, 'low');
  step(wLow, 6);
  check('low quality caps below high',
    wLow.life.caps.stops < w.life.caps.stops &&
    wLow.life.caps.neon < w.life.caps.neon &&
    wLow.life.stats.stops <= wLow.life.caps.stops &&
    wLow.life.stats.neon <= wLow.life.caps.neon,
    `low stops=${wLow.life.stats.stops} neon=${wLow.life.stats.neon}`);
  const svcLow = wLow.amb.busCar();
  check('service bus runs even on low quality', !!svcLow && !svcLow.gone,
    svcLow ? `type=${svcLow.type}` : 'none');
}

// ---- scheduled bus: brake, dwell, door, exchange, player boarding ---------
{
  const w = makeWorld(25.0143, 121.4672, 777);
  step(w, 4);
  const amb = w.amb, svc = amb.busCar();
  check('service bus active', !!svc && !svc.gone && svc.type === 'bus');
  // put the bus on a stop's edge, 70 m before the stop, and waiters waiting
  const stop = w.life.stops.find(s => s.edge.len > 120) || w.life.stops[0];
  check('a stop to serve', !!stop, stop ? stop.name : '');
  if (svc && stop) {
    svc.edge = stop.edge; svc.dir = stop.dir;
    svc.s = Math.max(4, stop.s - stop.dir * 70);
    svc.speed = 9; svc.next = null; svc.bus.state = 'drive';
    svc.bus.lastStopId = null; svc.bus.cool = 0;
    amb.placeCar(svc, 0, true);
    // two waiters at this shelter
    const anchors = amb.lifeAnchors.wait.filter(a => a.stopId === stop.id);
    const waiters = amb.npcs.filter(n => !n.gone && n.mode === 'walk').slice(0, 2);
    waiters.forEach((n, i) => amb.setAnchorMode(n, 'wait', anchors[i]));
    // player waits at the stop too
    w.focus = { x: stop.x, y: stop.y, z: stop.z };
    let dwelled = false, doorOpen = 0, boardable = false, minSpeedNear = Infinity;
    for (let t = 0; t < 40 && !dwelled; t += 1 / 20) {
      step(w, 1 / 20);
      if (svc.bus.state === 'dwell') dwelled = true;
      doorOpen = Math.max(doorOpen, svc.bus.door);
      if (amb.boardableBus(w.focus)) boardable = true;
      const d = Math.hypot(svc.x - stop.x, svc.z - stop.z);
      if (d < 25) minSpeedNear = Math.min(minSpeedNear, svc.speed);
    }
    // let the dwell finish the exchange
    for (let t = 0; t < 12; t += 1 / 20) {
      step(w, 1 / 20);
      doorOpen = Math.max(doorOpen, svc.bus.door);
      if (amb.boardableBus(w.focus)) boardable = true;
    }
    console.log('  bus', JSON.stringify(amb.stats.bus),
      'boarded', svc.bus.boarded, 'alighted', svc.bus.alighted);
    check('bus brakes into the stop and dwells', dwelled,
      `minSpeedNear=${minSpeedNear.toFixed(1)}`);
    check('door opens at the stop', doorOpen > 0.9, `door=${doorOpen.toFixed(2)}`);
    check('waiting NPCs board', svc.bus.boarded >= 1, `boarded=${svc.bus.boarded}`);
    check('passengers alight', svc.bus.alighted >= 1, `alighted=${svc.bus.alighted}`);
    check('player can board while dwelling', boardable);
    check('bus departs after dwell', svc.bus.state === 'drive' && svc.bus.door < 0.05,
      `state=${svc.bus.state} door=${svc.bus.door.toFixed(2)}`);
    // routing: player waits at another stop, bus picks a route toward it
    const other = w.life.stops.find(s => s.id !== stop.id && s.edge !== svc.edge);
    if (other) {
      const routed = amb.routeNextBus(svc, other);
      check('bus routes toward the player stop', routed !== null || svc.edge === other.edge,
        routed ? `next edge hw=${routed.e.hw}` : 'already there / no route');
    }
    // taking the bus: replacement is still a bus
    const old = amb.take(svc, w.focus);
    check('taking service bus keeps a bus in service',
      old.type === 'bus' && svc.type === 'bus' && svc.service === true);
  }
}

// ---- night market （士林夜市， verified site) ---------------------------------
{
  const site = LIFE.market.sites[0];
  const w = makeWorld(site.lat, site.lon, 31337);
  const centre = { ...w.focus };
  w.focus = { x: centre.x + 190, y: centre.y, z: centre.z + 60 };
  step(w, 6, 21.5);            // market builds while approaching
  w.focus = centre;
  step(w, 16, 21.5);
  console.log('  market', JSON.stringify(w.life.stats),
    'behavior', JSON.stringify(w.amb.stats.behavior),
    'crowdBoost', w.amb.crowdBoost, 'targetNpcs', w.amb.targets.npcs);
  check('night market built at 士林', w.life.stats.market === '士林夜市' &&
    w.life.stats.stalls >= 10, `stalls=${w.life.stats.stalls}`);
  check('lantern strings up', w.life.stats.lanterns >= 60,
    `lanterns=${w.life.stats.lanterns}`);
  check('vendors behind stalls', w.amb.stats.behavior.vendor >= 3,
    `vendor=${w.amb.stats.behavior.vendor}`);
  check('customers browsing', w.amb.stats.behavior.browse >= 1,
    `browse=${w.amb.stats.behavior.browse}`);
  check('crowd boost at night', w.amb.crowdBoost > 1.3 &&
    w.amb.targets.npcs > 24, `boost=${w.amb.crowdBoost} target=${w.amb.targets.npcs}`);
  check('market draw calls bounded', w.life.stats.drawCalls <= 22,
    `calls=${w.life.stats.drawCalls}`);
  // daytime: stalls stand, lanterns dim, crowd normal-ish
  step(w, 3, 12);
  check('daytime lanterns dim', w.life.night < 0.1 &&
    w.life.mats.lantern.color.r < 0.7, `k=${w.life.mats.lantern.color.r.toFixed(2)}`);
}

console.log(fail ? `\n${fail} FAILED` : '\nALL PASS');
process.exit(fail ? 1 : 0);
