// Round-13 self-playtest, part 3: ride an escalator standing still, take
// and drive a bus, get busted, ground light-rail station, highway traffic,
// Songshan airport. Prints measured results, screenshots r13c-*.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
const out = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const proj = (lat, lon) => ({
  x: (lon - 121.53535) * 111320 * Math.cos(25.04216 * Math.PI / 180),
  z: -(lat - 25.04216) * 110574,
});
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR ' + e));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000 });
await page.evaluate(() => { window.__simK = 3; const g = window.__game;
  g.renderer.setPixelRatio(1); g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; }); });
const cdp = await page.context().newCDPSession(page);
const wait = ms => page.waitForTimeout(ms);
const ev = (fn, arg) => page.evaluate(fn, arg);
async function snap(name) {
  await wait(900);
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${out}r13c-${name}.png`, Buffer.from(shot.data, 'base64'));
  console.log('shot', name);
}

// 1) escalator carries a standing walker (Banqiao underground, entrance bank)
await ev(async () => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '板橋' && s.p.kind === 'underground');
  await g.teleportTo(S.p.x, S.p.z);
});
await wait(5000);
const esc = await ev(() => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '板橋' && s.p.kind === 'underground');
  const L = mrt.layoutOf(S);
  // scan the entrance bank for a point accessAt calls an escalator with vel
  for (let u = -60; u < 60; u += 0.8) for (let v = -8; v < 8; v += 0.4) {
    for (const y of [L.groundY - 1, L.groundY - 2.5, L.concY + 2.5, L.concY + 1]) {
      const w = S.frame(u, v, y);
      const a = mrt.accessAt(w[0], y, w[2]);
      if (a && a.zone === 'escalator' && a.escalatorVel) {
        g.playerBody.setTranslation({ x: w[0], y: y + 1.0, z: w[2] }, true);
        g.hero.group.position.set(w[0], y, w[2]);
        return { u, v, y, vel: a.escalatorVel, floorY: a.floorY };
      }
    }
  }
  return null;
});
console.log('escalator spot', JSON.stringify(esc));
if (esc) {
  const y0 = await ev(() => window.__game.hero.group.position.y);
  await wait(12000);
  const y1 = await ev(() => window.__game.hero.group.position.y);
  console.log('escalator ride: hero y', y0.toFixed(2), '->', y1.toFixed(2));
  await ev(() => { const g = window.__game, h = g.hero.group.position;
    window.__camOverride = { p: [h.x + 7, h.y + 3.4, h.z + 7], t: [h.x, h.y + 0.8, h.z] }; });
  await snap('escalator-ride');
  await ev(() => { window.__camOverride = null; });
}

// 2) take and drive a bus (city traffic bus near spawn, else ambient)
await ev(async () => { await window.__game.teleportTo(7, 7); });
await wait(6000);
let busInfo = null;
for (let i = 0; i < 20 && !busInfo; i++) {
  busInfo = await ev(() => {
    const g = window.__game;
    const all = [...(g.traffic ? g.traffic.cars : []), ...(g.ambient ? g.ambient.cars : [])];
    const bus = all.find(c => c.type === 'bus' && !c.dead && !c.gone);
    if (!bus) return null;
    const p = bus.v.group.position;
    g.playerBody.setTranslation({ x: p.x + 3.2, y: p.y + 1.1, z: p.z }, true);
    g.hero.group.position.set(p.x + 3.2, p.y + 0.15, p.z);
    return { x: p.x, z: p.z, speed: bus.speed };
  });
  if (!busInfo) await wait(4000);
}
console.log('bus found', JSON.stringify(busInfo));
if (busInfo) {
  await wait(1500);
  await page.keyboard.press('KeyE');
  await wait(2500);
  const st = await ev(() => ({ inVehicle: window.__game.state.inVehicle,
    kind: window.__game.state.vehicleKind, carClass: window.__game.carClass }));
  console.log('after E', JSON.stringify(st));
  await page.keyboard.down('KeyW');
  await wait(14000);
  await page.keyboard.up('KeyW');
  const drv = await ev(() => ({ speedKmh: Math.abs(window.__game.carPhys.forwardSpeed) * 3.6,
    pos: window.__game.carVisual.group.position.toArray().map(v => +v.toFixed(1)) }));
  console.log('bus drive', JSON.stringify(drv));
  await ev(() => { const g = window.__game, p = g.carVisual.group.position;
    window.__camOverride = { p: [p.x + 15, p.y + 7, p.z + 15], t: [p.x, p.y + 1.6, p.z] }; });
  await snap('driving-bus');
  await ev(() => { window.__camOverride = null; });
  await page.keyboard.press('KeyE');
  await wait(1500);
}

// 3) ground light-rail station (Kaohsiung)
await ev(async () => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '凱旋公園') || mrt.stations.find(s => s.p.kind === 'ground');
  await g.teleportTo(S.p.x, S.p.z);
  const door = mrt.doorOf(S), L = mrt.layoutOf(S);
  window.__camOverride = { p: [door.x + 24, L.groundY + 10, door.z + 24], t: [S.p.x, L.platformTop + 1, S.p.z] };
  return { name: S.st.name, line: S.line.name };
}).then(r => console.log('ground station', JSON.stringify(r)));
await wait(7000);
await snap('lrt-ground-station');
await ev(() => { window.__camOverride = null; });

// 4) highway traffic (National Freeway 1 near Taichung)
const hw = proj(24.1850, 120.6150);
await ev(async ([x, z]) => { await window.__game.teleportTo(x, z); }, [hw.x, hw.z]);
await wait(9000);
await ev(() => {
  const g = window.__game, cars = g.ambient.cars.filter(c => !c.gone && !c.dead);
  const best = cars.sort((a, b) =>
    Math.hypot(a.x - g.hero.group.position.x, a.z - g.hero.group.position.z) -
    Math.hypot(b.x - g.hero.group.position.x, b.z - g.hero.group.position.z))[0];
  if (best) {
    const hx = best.hx || 0, hz = best.hz || 1;
    window.__camOverride = { p: [best.x - hx * 24 - hz * 12, best.y + 11, best.z - hz * 24 + hx * 12],
      t: [best.x + hx * 30, best.y + 1, best.z + hz * 30] };
  }
  return { cars: g.ambient.stats.cars, npcs: g.ambient.stats.npcs };
}).then(r => console.log('highway', JSON.stringify(r)));
await snap('highway-traffic');
await ev(() => { window.__camOverride = null; });

// 5) Songshan airport
const ap = proj(25.0697, 121.5525);
await ev(async ([x, z]) => { await window.__game.teleportTo(x, z); }, [ap.x, ap.z]);
await wait(8000);
await ev(() => { const g = window.__game, h = g.hero.group.position;
  window.__camOverride = { p: [h.x + 34, h.y + 16, h.z + 34], t: [h.x - 20, h.y + 2, h.z - 20] }; });
await snap('songshan-airport');
await ev(() => { window.__camOverride = null; });

// 6) busted: stand still with one star at spawn
await ev(async () => {
  const g = window.__game;
  await g.teleportTo(7, 7);
  g.state.wanted = 1; g.state.escapeT = 0;
});
let bustResult = null;
for (let i = 0; i < 40; i++) {
  const st = await ev(() => { const g = window.__game;
    return { units: g.police.stats.units, nearest: g.police.stats.nearest,
      bust: +g.police.bust.toFixed(2), wanted: g.state.wanted, money: g.state.money,
      toast: g.state.vehToast && g.state.vehToast.text }; });
  if (i % 6 === 0) console.log('  bust wait', JSON.stringify(st));
  if (st.wanted === 0 && i > 2) { bustResult = st; break; }
  await wait(3000);
}
console.log('bust result', JSON.stringify(bustResult));
console.log('errors:', errors.slice(0, 10));
await browser.close();
