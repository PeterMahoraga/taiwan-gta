// Round 15 (subagent B) production screenshots: restaurant / pharmacy /
// bank POI shops — street view of the sign, walk in through the door with
// real key input, F interaction at the counter / ATM.
// Usage: npx vite build --outDir dist-r15b
//        npx vite preview --outDir dist-r15b --port 4315 --host 127.0.0.1
//        node tools/shots-r15-shops.mjs [baseUrl]
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.argv[2] || 'http://127.0.0.1:4315/';
const out = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR ' + e));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true, null, { timeout: 600000 });
await page.evaluate(() => {
  window.__simK = 4;
  const g = window.__game;
  g.renderer.setPixelRatio(0.45);
  g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  g.state.hour = 13.5; g.state.timeSpeed = 0; g.state.wanted = 0;
  g.state.health = 50; g.state.money = 1250; g.state.bankBalance = 0;
});
const cdp = await page.context().newCDPSession(page);
async function shot(name) {
  const info = await page.evaluate(() => {
    const g = window.__game, h = g.hero.group.position;
    return { hero: [+h.x.toFixed(0), +h.y.toFixed(1), +h.z.toFixed(0)],
      money: g.state.money, bankBalance: g.state.bankBalance, health: g.state.health,
      poi: g.poi ? g.poi.stats : null, prompt: g.poi ? g.poi.prompt() : '',
      build: g.buildLabel, calls: g.renderer.info.render.calls };
  });
  console.log(name, JSON.stringify(info));
  let s = await cdp.send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
  if (!s || s.data.length < 120000) {
    await page.waitForTimeout(4000);
    s = await cdp.send('Page.captureScreenshot', { format: 'png' });
  }
  writeFileSync(`${out}r15-shops-${name}.png`, Buffer.from(s.data, 'base64'));
  return info;
}
// nearest active facility of a kind: door world pos + front direction
// headless SwiftShader + parallel agents make sim time crawl, so drive
// the POI streamer directly (same update() the frame loop calls) until
// shops around the hero are built; walking/F below use real keys.
async function primePoi() {
  await page.evaluate(async () => {
    const g = window.__game, h = g.hero.group.position;
    for (let i = 0; i < 50; i++) {
      g.poi.update(0.7, { x: h.x, z: h.z },
        { night: false, inVehicle: false, speed: 0, money: g.state.money,
          bankBalance: g.state.bankBalance, health: g.state.health, carHealth: 100 });
      await new Promise(r => setTimeout(r, 40));
      const st = g.poi.stats;
      if (st.restaurant && st.pharmacy && st.bank) break;
    }
  });
}
async function findShop(kind) {
  await primePoi();
  await page.waitForFunction(k => {
    const poi = window.__game.poi;
    return poi && [...poi.active.values()].some(f => f.kind === k);
  }, kind, { timeout: 60000 });
  return page.evaluate(k => {
    const g = window.__game, h = g.hero.group.position;
    const f = [...g.poi.active.values()].filter(v => v.kind === k)
      .sort((a, b) => Math.hypot(a.x - h.x, a.z - h.z) - Math.hypot(b.x - h.x, b.z - h.z))[0];
    const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
    const toWorld = (lx, lz) => [f.x + c * lx + s * lz, f.z - s * lx + c * lz];
    const door = f.doors[0];
    const [dx, dz] = toWorld(door.x, door.z);
    return { id: f.id, name: f.name, x: f.x, z: f.z, y: f.y, yaw: f.yaw,
      door: [dx, dz], front: [s, c], dist: Math.hypot(f.x - h.x, f.z - h.z),
      zones: f.zones.map(z => ({ kind: z.kind, at: toWorld(z.x, z.z) })) };
  }, kind);
}
async function place(x, z, y, lookDx, lookDz) {
  await page.evaluate(([x, z, y, dx, dz]) => {
    const g = window.__game;
    g.playerBody.setTranslation({ x, y: y + 0.95, z }, true);
    g.hero.group.position.set(x, y, z);
    g.hero.group.rotation.y = Math.atan2(dx, dz);
    g.state.camYaw = Math.atan2(-dx, -dz);
    g.state.camPitch = 0.22; g.state.camDist = 7;
    g.state.teleported = 0.5;
  }, [x, z, y, lookDx, lookDz]);
}

for (const kind of (process.argv[3] ? process.argv[3].split(',') : ['restaurant', 'pharmacy', 'bank'])) {
  let shop = await findShop(kind);
  console.log(kind, JSON.stringify(shop));
  // teleport to the street in front so the area streams in, then re-find
  await page.evaluate(async ([x, z]) => { await window.__game.teleportTo(x, z); },
    [shop.door[0] + shop.front[0] * 16, shop.door[1] + shop.front[1] * 16]);
  await page.waitForTimeout(3000);
  shop = await findShop(kind);
  console.log(kind + ' after teleport', JSON.stringify(shop));
  // street view: 13 m in front of the door, looking at the sign
  await place(shop.door[0] + shop.front[0] * 13, shop.door[1] + shop.front[1] * 13,
    shop.y, -shop.front[0], -shop.front[1]);
  await page.waitForTimeout(4500);
  await shot(kind + '-street');
  // walk in through the door with real keys
  await place(shop.door[0] + shop.front[0] * 2.4, shop.door[1] + shop.front[1] * 2.4,
    shop.y, -shop.front[0], -shop.front[1]);
  await page.waitForTimeout(600);
  await page.evaluate(() => { window.__simK = 16; });   // walk fast, shoot slow
  await page.keyboard.down('ShiftLeft');
  await page.keyboard.down('KeyW');
  const inside = await page.waitForFunction(([x, z, yaw]) => {
    const h = window.__game.hero.group.position;
    const dx = h.x - x, dz = h.z - z, c = Math.cos(yaw), s = Math.sin(yaw);
    const lx = c * dx - s * dz, lz = s * dx + c * dz;
    return Math.abs(lx) < 7 && lz < 4.0;
  }, [shop.x, shop.z, shop.yaw], { timeout: 60000 }).then(() => true).catch(() => false);
  await page.waitForTimeout(1200);
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ShiftLeft');
  await page.evaluate(() => { window.__simK = 4; });
  console.log(kind + ' walked inside:', inside);
  await shot(kind + '-inside');
  // F at each interaction zone (bank: counter deposit, then ATM withdraw)
  for (const zone of shop.zones) {
    await place(zone.at[0], zone.at[1], shop.y, -shop.front[0], -shop.front[1]);
    await page.evaluate(() => {
      const g = window.__game, h = g.hero.group.position;
      g.poi.update(0.1, { x: h.x, z: h.z },
        { night: false, inVehicle: false, speed: 0, money: g.state.money,
          bankBalance: g.state.bankBalance, health: g.state.health, carHealth: 100 });
    });
    await page.waitForTimeout(1500);
    const before = await shot(kind + '-' + zone.kind + '-prompt');
    await page.keyboard.press('KeyF');
    await page.waitForTimeout(900);
    const after = await page.evaluate(() => {
      const g = window.__game;
      return { money: g.state.money, bankBalance: g.state.bankBalance, health: g.state.health };
    });
    console.log(kind + ' ' + zone.kind + ' F:', JSON.stringify(
      { money: before.money, bankBalance: before.bankBalance, health: before.health }), '->', JSON.stringify(after));
    await shot(kind + '-' + zone.kind + '-after');
  }
}
console.log('errors', JSON.stringify(errors.slice(0, 10)));
await browser.close();
