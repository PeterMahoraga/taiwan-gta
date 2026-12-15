// Round 15 street-life production screenshots + play probes.
// Usage: npm run build && npm run preview -- --port 4193 --host 127.0.0.1
//        node tools/shots-r15-life.mjs [baseUrl]
// Scenes: daytime bus stop with the service bus dwelling (door open,
// passengers exchanging), player boarding with a real E keypress and
// alighting at the next stop, daytime NPC behaviour, night neon street,
// Shilin night market at night. The bus is staged 55 m before a stop so
// the dwell happens on camera; everything after that is the real system.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.argv[2] || 'http://127.0.0.1:4193/';
const out = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const proj = (lat, lon) => ({
  x: (lon - 121.53535) * 111320 * Math.cos(25.04216 * Math.PI / 180),
  z: -(lat - 25.04216) * 110574,
});
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const sceneFilter = process.argv[3] || 'all';
const page = await browser.newPage({ viewport: { width: 560, height: 315 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR ' + e));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000 });
await page.evaluate((lowQ) => {
  window.__simK = 4;
  if (lowQ) { // bus scene: low quality keeps SwiftShader memory in check
    const g0 = window.__game;
    if (g0.ambient) g0.ambient.setQuality('low');
    if (g0.life) g0.life.setQuality('low');
    if (g0.streetFurniture) g0.streetFurniture.setQuality('low');
  }
  const g = window.__game;
  g.renderer.setPixelRatio(0.35);
  g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  g.state.hour = 13.5; g.state.timeSpeed = 0;
}, true);
const cdp = await page.context().newCDPSession(page);
async function shot(name) {
  const probe = await page.evaluate(() => {
    const g = window.__game, h = g.hero.group.position;
    return {
      hero: [+h.x.toFixed(0), +h.y.toFixed(1), +h.z.toFixed(0)],
      hour: g.state.hour, onBus: !!g.state.onBus,
      behavior: g.ambient ? g.ambient.stats.behavior : null,
      bus: g.ambient ? g.ambient.stats.bus : null,
      life: g.life ? g.life.stats : null,
      calls: g.renderer.info.render.calls,
      tris: g.renderer.info.render.triangles,
    };
  });
  console.log(name, JSON.stringify(probe));
  const s = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${out}r15-life-${name}.png`, Buffer.from(s.data, 'base64'));
  return probe;
}
async function teleport(lat, lon) {
  const p = proj(lat, lon);
  await page.evaluate(async ([x, z]) => {
    await window.__game.teleportTo(x, z);
    window.__game.state.camYaw = window.__game.hero.group.rotation.y + Math.PI;
  }, [p.x, p.z]);
}
const waitLife = () => page.waitForFunction(() => {
  const g = window.__game;
  return g.life && g.life.stats.stops >= 4 && g.ambient &&
    g.ambient.stats.npcs >= 10;
}, null, { timeout: 180000 }).catch(() => console.log('life fill timeout'));

if (sceneFilter === 'spawn') {
  // no teleport: Taipei-area NPC behaviour at the NTUT spawn
  await page.waitForTimeout(4000);
  await page.evaluate(() => {
    const g = window.__game;
    const pair = g.npcs.find(n => n.mode === 'chat') || g.npcs[0];
    const p = pair.c.group.position;
    window.__camOverride = { p: [p.x + 4.2, p.y + 2.1, p.z + 4.2],
      t: [p.x, p.y + 1.1, p.z] };
  });
  await page.waitForTimeout(600);
  await shot('npc-spawn-day');
  await page.evaluate(() => { window.__camOverride = null; });
}
if (sceneFilter === 'all' || sceneFilter === 'bus') {
// ---- 1. daytime 板橋： NPC behaviour + bus stop dwell -----------------------
await teleport(25.0143, 121.4672);
await waitLife();
await page.waitForTimeout(6000);
// stage the service bus 55 m before the nearest stop, hero at the shelter
await page.evaluate(() => { window.__simK = 24; });
const staged = await page.evaluate(async () => {
  const g = window.__game, amb = g.ambient, life = g.life;
  const h = g.hero.group.position;
  const stop = [...life.stops].sort((a, b) =>
    Math.hypot(a.x - h.x, a.z - h.z) - Math.hypot(b.x - h.x, b.z - h.z))[0];
  const svc = amb.busCar();
  svc.edge = stop.edge; svc.dir = stop.dir;
  svc.s = Math.max(4, stop.s - stop.dir * 25);
  svc.speed = 9; svc.next = null;
  svc.bus.state = 'drive'; svc.bus.lastStopId = null; svc.bus.cool = 0;
  amb.placeCar(svc, 0, true);
  // clear the approach so the dwell is not hidden behind a traffic queue
  for (const c of amb.cars) {
    if (c !== svc && !c.gone &&
        Math.hypot(c.x - stop.x, c.z - stop.z) < 70) amb.hideCar(c);
  }
  // hero waits at the shelter (not in the bus lane, or the bus yields)
  await g.teleportTo(stop.x + stop.rx * 0.5, stop.z + stop.rz * 0.5);
  // camera across the street looking at shelter + arriving bus
  window.__camOverride = {
    p: [stop.x - stop.rx * 13 - Math.sin(stop.yaw) * 9, stop.y + 3.6,
        stop.z - stop.rz * 13 - Math.cos(stop.yaw) * 9],
    t: [stop.x + Math.sin(stop.yaw) * 1, stop.y + 1.5,
        stop.z + Math.cos(stop.yaw) * 1],
  };
  return { stop: stop.name, x: stop.x, z: stop.z };
});
console.log('staged bus to stop', JSON.stringify(staged));
for (let i = 0; i < 60; i++) {
  const st = await page.evaluate(() => {
    const g = window.__game, amb = g.ambient, svc = amb.busCar();
    // keep the approach clear of respawned traffic queues
    for (const c of amb.cars) {
      if (c !== svc && !c.gone && svc &&
          Math.hypot(c.x - svc.x, c.z - svc.z) < 80) amb.hideCar(c);
    }
    // no crossing pedestrian directly in the bus path during staging
    for (const n of amb.npcs) {
      if (!n.gone && n.cross && svc &&
          Math.hypot(n.x - svc.x, n.z - svc.z) < 18) n.cross = null;
    }
    const h = g.hero.group.position;
    const rel = (o) => { const dx = o.x - svc.x, dz = o.z - svc.z;
      return { f: +(dx * svc.hx + dz * svc.hz).toFixed(1),
        lat: +(dx * -svc.hz + dz * svc.hx).toFixed(1) }; };
    return { ...amb.stats.bus, heroD: svc ? Math.round(Math.hypot(
      svc.x - h.x, svc.z - h.z)) : -1,
      heroRel: svc ? rel(h) : null,
      stopRel: svc && svc.bus.nextStop ? rel(svc.bus.nextStop) : null,
      targetStop: amb.busTargetStop ? amb.busTargetStop.id : null,
      nextStopId: svc && svc.bus.nextStop ? svc.bus.nextStop.id : null,
      carsAhead: amb.cars.filter(c => c !== svc && !c.gone)
        .map(c => ({ ...rel(c), speed: +c.speed.toFixed(1), type: c.type }))
        .filter(c => c.f > 0 && c.f < 25 && Math.abs(c.lat) < 4),
      crossAhead: amb.npcs.filter(n => !n.gone && n.cross)
        .map(n => ({ ...rel(n), mode: n.mode }))
        .filter(n => n.f > 0 && n.f < 20 && Math.abs(n.lat) < 4) };
  });
  console.log('bus approach', JSON.stringify(st));
  if (st.state === 'dwell' && st.door > 0.9) break;
  await page.waitForTimeout(5000);
}
await page.evaluate(() => { window.__simK = 3; });
await page.waitForTimeout(400);
await shot('bus-stop-day');

// ---- 2. board with a real E press, ride, alight at the next stop ----------
await page.evaluate(() => { window.__camOverride = null; });
await page.keyboard.press('KeyE');
await page.waitForTimeout(800);
const onBus = await page.evaluate(() => window.__game.state.onBus);
console.log('player boarded bus:', onBus);
await page.evaluate(() => { window.__simK = 24; });
await shot('bus-riding');
// wait for the next dwell, then alight
for (let i = 0; i < 60; i++) {
  const st = await page.evaluate(() => {
    const g = window.__game;
    return { onBus: g.state.onBus, ...g.ambient.stats.bus };
  });
  console.log('bus ride', JSON.stringify(st));
  if (st.onBus && st.state === 'dwell' && st.door > 0.9) break;
  await page.waitForTimeout(5000);
}
await page.evaluate(() => { window.__simK = 3; });
await page.keyboard.press('KeyE');
await page.waitForTimeout(800);
console.log('player alighted:', await page.evaluate(() => !window.__game.state.onBus));
await shot('bus-alighted');

}
if (sceneFilter === 'all' || sceneFilter === 'npc') {
// ---- 3. daytime NPC behaviour close-up --------------------------------------
await teleport(25.0143, 121.4672);
await waitLife();
await page.waitForTimeout(5000);
await page.evaluate(() => {
  const g = window.__game, h = g.hero.group.position;
  const still = g.ambient.npcs.filter(n => !n.gone &&
    ['chat', 'phone', 'wait'].includes(n.mode))
    .sort((a, b) => Math.hypot(a.x - h.x, a.z - h.z) -
      Math.hypot(b.x - h.x, b.z - h.z))[0];
  if (still) {
    window.__camOverride = {
      p: [still.x + 4.5, still.y + 2.2, still.z + 4.5],
      t: [still.x, still.y + 1.1, still.z],
    };
  }
});
await page.waitForTimeout(600);
await shot('npc-behavior-day');
await page.evaluate(() => { window.__camOverride = null; });

}
if (sceneFilter === 'all' || sceneFilter === 'neon') {
// ---- 4. night neon street ----------------------------------------------------
await page.evaluate(() => { window.__game.state.hour = 21.5; });
await teleport(25.0625, 121.4935);   // 三重
await waitLife();
await page.waitForTimeout(6000);
await page.evaluate(() => {
  const g = window.__game, h = g.hero.group.position;
  const signs = (g.life.neonSigns || []).filter(sg =>
    Math.hypot(sg.x - h.x, sg.z - h.z) > 18 &&
    Math.hypot(sg.x - h.x, sg.z - h.z) < 90);
  const sg = signs[0];
  if (sg) {
    // across the street, looking along the facade so blade signs stack up
    window.__camOverride = {
      p: [sg.x - sg.ox * 11 - sg.dx * 13, sg.y + 1.2, sg.z - sg.oz * 11 - sg.dz * 13],
      t: [sg.x + sg.dx * 10, sg.y - 0.6, sg.z + sg.dz * 10],
    };
  }
});
await page.waitForTimeout(600);
await shot('neon-night');
await page.evaluate(() => { window.__camOverride = null; });

}
if (sceneFilter === 'all' || sceneFilter === 'market') {
// ---- 5. Shilin night market ---------------------------------------------------
const market = proj(25.086887, 121.52536);
await page.evaluate(() => { window.__game.state.hour = 21.5; });
// one teleport only (double island-prepare OOMs under parallel agents);
// vendors fill by goto/direct assignment while we wait
await page.evaluate(async ([x, z]) => {
  await window.__game.teleportTo(x + 55, z + 25);
}, [market.x, market.z]);
for (let i = 0; i < 30; i++) {
  const st = await page.evaluate(() => {
    const g = window.__game;
    return { life: g.life.stats, behavior: g.ambient.stats.behavior,
      npcs: g.ambient.stats.npcs };
  });
  console.log('market poll', JSON.stringify(st));
  if (st.life.market && st.life.stalls >= 10 && st.behavior.vendor >= 3) break;
  await page.waitForTimeout(8000);
}
await page.evaluate(() => {
  const g = window.__game, row = g.life.marketRow, h = g.hero.group.position;
  if (row) {
    window.__camOverride = {
      p: [row.x - row.dx * 11, row.y + 3.0, row.z - row.dz * 11],
      t: [row.x + row.dx * 9, row.y + 1.6, row.z + row.dz * 9],
    };
  } else {
    window.__camOverride = { p: [h.x + 9, h.y + 5.5, h.z + 16],
      t: [h.x - 4, h.y + 1.8, h.z - 14] };
  }
});
await page.waitForTimeout(600);
await shot('night-market');
await page.evaluate(() => { window.__camOverride = null; });

}
console.log('errors:', errors.slice(0, 8));
await browser.close();
