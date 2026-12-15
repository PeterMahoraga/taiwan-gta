// Round 14 production-build acceptance screenshots + visibility probes.
// Usage: npm run build && npm run preview -- --port 4174 --host 127.0.0.1
//        node tools/shots-r14.mjs [baseUrl]
// Acceptance is "visible in the player's view", not entity counters: every
// probe records nearest car/NPC/parked/police distance AND a screenshot that
// a human inspects. MRT/airport routes are walked with real key input where
// feasible; positions are only teleported to the street outside.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.argv[2] || 'http://127.0.0.1:4174/';
const out = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const proj = (lat, lon) => ({
  x: (lon - 121.53535) * 111320 * Math.cos(25.04216 * Math.PI / 180),
  z: -(lat - 25.04216) * 110574,
});

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR ' + e));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000 });
await page.evaluate(() => {
  window.__simK = 8;
  const g = window.__game;
  g.renderer.setPixelRatio(0.55);
  g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  g.state.hour = 13.5; g.state.timeSpeed = 0;
});
const cdp = await page.context().newCDPSession(page);
const results = [];

async function probe(name) {
  const stats = await page.evaluate(() => {
    const g = window.__game, h = g.hero.group.position;
    const near = (list, get) => (list || []).filter(e => !e.gone)
      .map(e => { const p = get(e); return { d: +Math.hypot(p.x - h.x, p.z - h.z).toFixed(0), y: +p.y.toFixed(1), vis: p.vis }; })
      .sort((a, b) => a.d - b.d);
    const amb = g.ambient, sf = g.streetFurniture;
    const sfNear = list => list && list.length
      ? Math.min(...list.map(e => Math.hypot(e.x - h.x, e.z - h.z))) : null;
    return {
      build: g.buildLabel,
      hero: [+h.x.toFixed(0), +h.y.toFixed(1), +h.z.toFixed(0)],
      wanted: g.state.wanted, quality: g.state.quality,
      ambient: amb ? amb.stats : null,
      nearestCar: amb ? near(amb.cars, c => ({ x: c.x, z: c.z, y: c.y, vis: c.v.group.visible }))[0] || null : null,
      nearestNpc: amb ? near(amb.npcs, n => ({ x: n.x, z: n.z, y: n.y, vis: n.c.group.visible }))[0] || null : null,
      nearestParked: amb ? near(amb.parked, p => ({ x: p.x, z: p.z, y: p.y, vis: p.v.group.visible }))[0] || null : null,
      police: g.police ? g.police.units.map(u => +Math.hypot(u.x - h.x, u.z - h.z).toFixed(0)).sort((a, b) => a - b) : [],
      street: sf ? { ...sf.stats, nearestLamp: sfNear(sf.items.lamps), nearestTree: sfNear(sf.items.trees) } : null,
      calls: g.renderer.info.render.calls,
      tris: g.renderer.info.render.triangles,
    };
  });
  console.log(name, JSON.stringify(stats));
  results.push({ name, ...stats });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${out}r14-${name}.png`, Buffer.from(shot.data, 'base64'));
  return stats;
}

async function teleport(lat, lon, yaw) {
  const p = proj(lat, lon);
  await page.evaluate(async ([x, z, y]) => {
    await window.__game.teleportTo(x, z);
    // camera behind the hero looking along the street, as in play
    window.__game.state.camYaw = y !== null ? y
      : window.__game.hero.group.rotation.y + Math.PI;
  }, [p.x, p.z, yaw ?? null]);
}

// ---- 1. Peter's exact situation + other non-spawn places -------------------
const spots = [
  ['xiapiotou', 25.0615, 121.5485],
  ['dunhua-north', 25.0580, 121.5495],
  ['sanchong', 25.0625, 121.4935],
  ['taichung', 24.1620, 120.6470],
  ['kaohsiung', 22.6320, 120.3020],
  ['provincial-hwy', 24.8200, 120.9700],
];
for (const [name, lat, lon] of spots) {
  await page.evaluate(() => { window.__game.state.wanted = 0; });
  await teleport(lat, lon);
  // headless SwiftShader runs few fps: wait for the population/furniture to
  // actually fill (or time out and record the empty probe as evidence)
  await page.waitForFunction(() => {
    const g = window.__game;
    const h = g.hero.group.position;
    const near = list => list && list.length
      ? Math.min(...list.filter(e => !e.gone).map(e => Math.hypot(e.x - h.x, e.z - h.z))) : 1e9;
    return g.ambient && g.ambient.stats.active >= 20 &&
      near(g.ambient.cars) < 70 && near(g.ambient.npcs) < 60 &&
      g.streetFurniture && g.streetFurniture.stats.lamps > 0;
  }, null, { timeout: 180000 }).catch(() => console.log(name, 'fill timeout'));
  await page.waitForTimeout(3000);
  await probe(name);
  await page.evaluate(() => window.__game.addWanted(2));
  await page.waitForFunction(() => {
    const g = window.__game, h = g.hero.group.position;
    return g.police && g.police.units.length >= 2 &&
      Math.min(...g.police.units.map(u => Math.hypot(u.x - h.x, u.z - h.z))) < 75;
  }, null, { timeout: 240000 })
    .catch(() => console.log(name, 'police timeout'));
  await page.waitForTimeout(4000);
  await probe(name + '-wanted2');
  await page.evaluate(() => { window.__game.state.wanted = 0; });
}

// ---- 2. MRT real walk: Songshan Airport + Zhongshan Junior High ------------
// Teleport to the street in front of the entrance, screenshot the sign, then
// hold W toward the door/escalator and screenshot the descent + platform.
async function mrtWalk(stationName, tag) {
  const info = await page.evaluate(name => {
    const g = window.__game;
    const S = g.mrt.stations.find(s => s.st.name === name);
    if (!S) return null;
    const D = g.mrt.doorOf(S);
    return { door: D, kind: S.p.kind, line: S.line.name, eta: g.mrt.etaAt(S) };
  }, stationName);
  console.log(tag, 'station', JSON.stringify(info));
  if (!info) return;
  // stand 26 m out from the door, facing it
  await page.evaluate(async ([dx, dz, yaw]) => {
    const g = window.__game;
    await g.teleportTo(dx - Math.sin(yaw) * 26, dz - Math.cos(yaw) * 26);
    g.state.camYaw = yaw + Math.PI;
  }, [info.door.x, info.door.z, info.door.yaw]);
  await page.waitForTimeout(4000);
  await probe(tag + '-entrance');
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(7000);
  await probe(tag + '-walking-in');
  await page.waitForTimeout(9000);
  await page.keyboard.up('KeyW');
  await probe(tag + '-inside');
  const acc = await page.evaluate(() => {
    const g = window.__game, h = g.hero.group.position;
    const a = g.mrt.accessAt(h.x, h.y, h.z);
    return a ? { zone: a.zone, label: a.label, floorY: a.floorY } : null;
  });
  console.log(tag, 'access', JSON.stringify(acc));
}
await mrtWalk('松山機場', 'mrt-songshan-airport');
await mrtWalk('中山國中', 'mrt-zhongshan-junior');

// ---- 3. Songshan Airport terminal walk -------------------------------------
// Street side (south) of the terminal, facing the entrance, then walk in,
// through the lobby and out to the apron.
{
  const t = await page.evaluate(() => {
    const g = window.__game, a = g.aviation.airport;
    const ti = a && a.terminalInfo;
    if (!ti || !ti.entrances || !ti.entrances.length) return null;
    const e = ti.entrances[Math.floor(ti.entrances.length / 2)], h = ti.hallCentre;
    return { entrance: { x: e.x, z: e.z, yaw: Math.atan2(e.x - h.x, e.z - h.z) }, gates: ti.gates };
  });
  console.log('terminalInfo', JSON.stringify(t));
  if (t && t.entrance) {
    await page.evaluate(async ([x, z, yaw]) => {
      const g = window.__game;
      await g.teleportTo(x - Math.sin(yaw) * 34, z - Math.cos(yaw) * 34);
      g.state.camYaw = yaw + Math.PI;
    }, [t.entrance.x, t.entrance.z, t.entrance.yaw]);
    await page.waitForTimeout(4000);
    await probe('airport-entrance');
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(8000);
    await probe('airport-lobby');
    await page.waitForTimeout(12000);
    await page.keyboard.up('KeyW');
    await probe('airport-apron-side');
  }
}

console.log('errors', JSON.stringify(errors.slice(0, 10)));
writeFileSync(`${out}r14-probes.json`, JSON.stringify(results, null, 1));
await browser.close();
