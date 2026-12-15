// Round-13 verification screenshots, part 2: NTUT metro escalator, police
// pursuit, night, F3, a street with actual traffic in frame, and a train
// dwelling at an underground platform (board with E, ride, alight).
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
  const stats = await page.evaluate(() => {
    const g = window.__game;
    return { ambient: g.ambient ? { cars: g.ambient.stats.cars, npcs: g.ambient.stats.npcs, parked: g.ambient.stats.parked } : null,
      police: g.police ? g.police.stats.units : null, calls: g.renderer.info.render.calls,
      tris: g.renderer.info.render.triangles, wanted: g.state.wanted, hour: +g.state.hour.toFixed(2),
      onMrt: !!g.state.onMrt };
  });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${out}r13-${name}.png`, Buffer.from(shot.data, 'base64'));
  console.log(name, JSON.stringify(stats));
}

// NTUT metro escalator: nearest exit stair to spawn
await ev(() => {
  const g = window.__game;
  const st = g.metro.stairs.filter(s => s.kind === 'exit')
    .sort((a, b) => Math.hypot(a.top[0], a.top[1]) - Math.hypot(b.top[0], b.top[1]))[0];
  const [tx, tz] = st.top, [dx, dz] = st.dir;
  const cx = tx - dx * 3, cz = tz - dz * 3;
  g.playerBody.setTranslation({ x: cx, y: 1.1, z: cz }, true);
  g.hero.group.position.set(cx, 0.15, cz);
  window.__camOverride = { p: [cx - dx * 8 - dz * 6, 5, cz - dz * 8 + dx * 6], t: [tx + dx * 8, -2.5, tz + dz * 8] };
  return { top: st.top, dir: st.dir, name: st.name || '' };
}).then(r => console.log('metro exit', JSON.stringify(r)));
await wait(3500);
await snap('metro-ntut-escalator');
await ev(() => { window.__camOverride = null; });

// police pursuit at spawn
await ev(async () => {
  const g = window.__game;
  await g.teleportTo(7, 7);
  g.state.wanted = 2; g.state.escapeT = 0;
});
for (let i = 0; i < 30; i++) {
  const st = await ev(() => { const g = window.__game;
    return { units: g.police.stats.units, nearest: g.police.stats.nearest, bust: g.police.bust }; });
  if (i % 5 === 0) console.log('  police', JSON.stringify(st));
  if (st.units >= 2 && st.nearest < 45) break;
  await wait(3000);
}
await ev(() => {
  const g = window.__game, h = g.hero.group.position;
  const u = g.police.units[0];
  const mx = u ? (h.x + u.x) / 2 : h.x, mz = u ? (h.z + u.z) / 2 : h.z;
  window.__camOverride = { p: [mx + 16, h.y + 9, mz + 16], t: [mx, h.y + 1, mz] };
});
await snap('police-pursuit');
await ev(() => { window.__camOverride = null; window.__game.state.wanted = 0; window.__game.police.clear(); });

// night + F3
await ev(() => {
  const g = window.__game, h = g.hero.group.position;
  g.state.hour = 21.4; g.state.timeSpeed = 0;
  window.__camOverride = { p: [h.x + 18, h.y + 8, h.z + 18], t: [h.x - 12, h.y + 2, h.z - 12] };
});
await wait(4000);
await snap('night-ntut');
await ev(() => {
  const g = window.__game;
  g.state.hour = 12; g.state.debug = true;
  document.getElementById('debug').style.display = 'block';
});
await wait(3000);
await snap('f3-debug');
await ev(() => { window.__camOverride = null; window.__game.state.debug = false;
  document.getElementById('debug').style.display = 'none'; });

// street with traffic in frame (Taichung): camera at the densest car cluster
const tc = proj(24.1620, 120.6470);
await ev(async ([x, z]) => { await window.__game.teleportTo(x, z); }, [tc.x, tc.z]);
for (let i = 0; i < 24; i++) {
  const n = await ev(() => window.__game.ambient.stats.cars);
  if (n >= 20) break;
  await wait(3000);
}
await wait(6000);
await ev(() => {
  const g = window.__game, cars = g.ambient.cars.filter(c => !c.gone && !c.dead);
  let best = cars[0], bn = -1;
  for (const c of cars) {
    const n = cars.filter(o => Math.hypot(o.x - c.x, o.z - c.z) < 70).length
      + g.ambient.npcs.filter(o => !o.gone && Math.hypot(o.x - c.x, o.z - c.z) < 70).length;
    if (n > bn) { bn = n; best = c; }
  }
  const hx = best.hx || 0, hz = best.hz || 1;
  window.__camOverride = {
    p: [best.x - hx * 20 - hz * 10, best.y + 9, best.z - hz * 20 + hx * 10],
    t: [best.x + hx * 26, best.y + 1, best.z + hz * 26] };
  return { cluster: bn, type: best.type, x: best.x, z: best.z };
}).then(r => console.log('traffic cluster', JSON.stringify(r)));
await snap('taichung-traffic');

// train dwelling at Banqiao underground platform; board with E
await ev(async () => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '板橋' && s.p.kind === 'underground');
  await g.teleportTo(S.p.x, S.p.z);
  const L = mrt.layoutOf(S);
  const w = S.frame(-10, L.vi + 1.6, L.platformTop);
  g.playerBody.setTranslation({ x: w[0], y: w[1] + 1.0, z: w[2] }, true);
  g.hero.group.position.set(w[0], w[1], w[2]);
  const look = S.frame(40, 0, L.platformTop + 1.2);
  window.__camOverride = { p: [w[0], w[1] + 2.6, w[2]], t: look };
});
let dwelling = false;
for (let i = 0; i < 60; i++) {
  const st = await ev(() => {
    const g = window.__game, h = g.hero.group.position;
    const info = g.mrt.platformInfoAt(h.x, h.y, h.z);
    return { eta: info ? +info.etaSec.toFixed(1) : null, dwelling: !!(info && info.dwelling) };
  });
  if (i % 6 === 0) console.log('  train', JSON.stringify(st));
  if (st.dwelling) { dwelling = true; break; }
  await wait(3000);
}
console.log('dwelling', dwelling);
await snap('mrt-train-dwelling');
if (dwelling) {
  const placed = await ev(() => {
    const g = window.__game, mrt = g.mrt;
    const S = mrt.stations.find(s => s.st.name === '板橋' && s.p.kind === 'underground');
    const L = mrt.layoutOf(S);
    for (const side of [1, -1]) for (let u = -70; u <= 70; u += 1.5) {
      const w = S.frame(u, side * (L.vi + 1.2), L.platformTop);
      const b = mrt.boardableAt(w[0], w[1], w[2]);
      if (b) {
        g.playerBody.setTranslation({ x: w[0], y: w[1] + 1.0, z: w[2] }, true);
        g.hero.group.position.set(w[0], w[1], w[2]);
        const look = S.frame(u, 0, L.platformTop + 1.3);
        window.__camOverride = { p: [w[0] - (look[0] - w[0]) * 0.4, w[1] + 2.4, w[2] - (look[2] - w[2]) * 0.4], t: look };
        return { label: b.label, u, side };
      }
    }
    return null;
  });
  console.log('boardable spot', JSON.stringify(placed));
  await wait(2500);
  await snap('mrt-boardable-door');
  await ev(() => { window.__camOverride = null; });
  await page.keyboard.press('KeyE');
  await wait(4000);
  await snap('mrt-inside-train');
  const rode = await ev(() => ({ onMrt: !!window.__game.state.onMrt }));
  console.log('rode', JSON.stringify(rode));
}
console.log('errors:', errors.slice(0, 10));
await browser.close();
