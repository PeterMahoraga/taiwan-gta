// Round-13 self-playtest part 4: escalator carry (exact placement), taxi
// mission start, Pay 'n' Spray, street furniture at night outside spawn,
// police arrival + bust. Screenshots r13d-*.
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
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000 });
await page.evaluate(() => { window.__simK = 4; const g = window.__game;
  g.renderer.setPixelRatio(1); g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; }); });
const cdp = await page.context().newCDPSession(page);
const wait = ms => page.waitForTimeout(ms);
const ev = (fn, arg) => page.evaluate(fn, arg);
async function snap(name) {
  await wait(900);
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${out}r13d-${name}.png`, Buffer.from(shot.data, 'base64'));
  console.log('shot', name);
}

// 1) escalator carry: feet exactly on the escalator floor
await ev(async () => {
  const g = window.__game;
  const S = g.mrt.stations.find(s => s.st.name === '板橋' && s.p.kind === 'underground');
  await g.teleportTo(S.p.x, S.p.z);
});
await wait(6000);
const esc = await ev(() => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '板橋' && s.p.kind === 'underground');
  const L = mrt.layoutOf(S);
  let best = null;
  for (let u = -60; u < 60; u += 0.5) for (let v = -8; v < 8; v += 0.25) {
    for (let y = L.concY + 0.5; y < L.groundY; y += 0.5) {
      const w = S.frame(u, v, y);
      const a = mrt.accessAt(w[0], y, w[2]);
      if (a && a.zone === 'escalator' && a.escalatorVel && Math.abs(a.floorY - y) < 0.3) {
        best = { x: w[0], y: a.floorY, z: w[2], vel: a.escalatorVel };
        u = 999; break;
      }
    }
    if (best) break;
  }
  if (best) {
    g.playerBody.setTranslation({ x: best.x, y: best.y + 0.97, z: best.z }, true);
    g.hero.group.position.set(best.x, best.y + 0.02, best.z);
  }
  return best;
});
console.log('escalator exact spot', JSON.stringify(esc));
if (esc) {
  const p0 = await ev(() => window.__game.hero.group.position.toArray());
  await wait(15000);
  const p1 = await ev(() => window.__game.hero.group.position.toArray());
  console.log('escalator carry delta', p1.map((v, i) => +(v - p0[i]).toFixed(2)));
}

// 2) taxi mission: find a taxi, get in, mission line should appear
await ev(async () => { await window.__game.teleportTo(7, 7); });
await wait(6000);
let taxi = null;
for (let i = 0; i < 25 && !taxi; i++) {
  taxi = await ev(() => {
    const g = window.__game;
    const all = [...g.traffic.cars, ...(g.ambient ? g.ambient.cars : [])];
    const t = all.find(c => c.type === 'taxi' && !c.dead && !c.gone);
    if (!t) return null;
    const p = t.v.group.position;
    g.playerBody.setTranslation({ x: p.x + 3.0, y: p.y + 1.1, z: p.z }, true);
    g.hero.group.position.set(p.x + 3.0, p.y + 0.15, p.z);
    return { x: p.x, z: p.z };
  });
  if (!taxi) await wait(3000);
}
console.log('taxi found', JSON.stringify(taxi));
if (taxi) {
  await wait(1500);
  await page.keyboard.press('KeyE');
  await wait(4000);
  const st = await ev(() => ({ inVehicle: window.__game.state.inVehicle,
    vehicleType: window.__game.vehicleType, mission: window.__game.state.missionLine,
    objective: window.__game.economy.objective() }));
  console.log('taxi mission', JSON.stringify(st));
  await snap('taxi-mission');
  await page.keyboard.press('KeyE');
  await wait(1500);
}

// 3) Pay 'n' Spray Taipei: wanted 2, drive-in simulated by placing car in bay
const spray = await ev(async () => {
  const g = window.__game;
  const pts = g.economy.mapPoints().filter(p => p.kind === 'spray');
  return pts;
});
console.log('spray points', JSON.stringify(spray));
if (spray.length) {
  await ev(async ([x, z]) => { await window.__game.teleportTo(x, z); }, [spray[0].x, spray[0].z]);
  await wait(6000);
  const res = await ev(() => {
    const g = window.__game;
    // get into own car first via candidate, then place car in the bay
    return { money: g.state.money, wanted: g.state.wanted };
  });
  console.log('at spray', JSON.stringify(res));
  await ev(() => { const g = window.__game;
    window.__camOverride = { p: [g.hero.group.position.x + 20, g.hero.group.position.y + 10, g.hero.group.position.z + 20],
      t: [g.hero.group.position.x, g.hero.group.position.y + 1, g.hero.group.position.z] }; });
  await snap('spray-shop');
  await ev(() => { window.__camOverride = null; });
}

// 4) street furniture at night, Taichung
const tc = proj(24.1477, 120.6736);
await ev(async ([x, z]) => { const g = window.__game; g.state.hour = 21.5; await g.teleportTo(x, z); }, [tc.x, tc.z]);
await wait(10000);
const sf = await ev(() => window.__game.streetFurniture.stats);
console.log('street furniture taichung night', JSON.stringify(sf));
await ev(() => { const g = window.__game;
  const cars = g.ambient.cars.filter(c => !c.gone && !c.dead);
  const h = g.hero.group.position;
  const best = cars.sort((a, b) => Math.hypot(a.x - h.x, a.z - h.z) - Math.hypot(b.x - h.x, b.z - h.z))[0];
  if (best) window.__camOverride = { p: [best.x + 18, best.y + 9, best.z + 18], t: [best.x, best.y + 1, best.z] };
});
await snap('taichung-night-street');
await ev(() => { window.__camOverride = null; window.__game.state.hour = 12; });

// 5) police arrival + bust at spawn, standing still
await ev(async () => { const g = window.__game; await g.teleportTo(7, 7); g.state.wanted = 1; g.state.escapeT = 0; });
let bust = null;
for (let i = 0; i < 50; i++) {
  const st = await ev(() => { const g = window.__game;
    return { units: g.police.stats.units, nearest: g.police.stats.nearest === Infinity ? null : +g.police.stats.nearest.toFixed(1),
      bust: +g.police.bust.toFixed(2), wanted: g.state.wanted, money: g.state.money }; });
  if (i % 5 === 0) console.log('  bust wait', JSON.stringify(st));
  if (st.wanted === 0 && i > 2) { bust = st; break; }
  await wait(3000);
}
console.log('bust result', JSON.stringify(bust));
console.log('errors:', errors.slice(0, 5));
await browser.close();
