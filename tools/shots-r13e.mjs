// Round-13 self-playtest part 5 (fixes from part 4): escalator carry,
// police bust with no-progress respawn, spray shop beside the road,
// night lamp glow, spawn draw calls. Screenshots r13e-*.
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
  writeFileSync(`${out}r13e-${name}.png`, Buffer.from(shot.data, 'base64'));
  console.log('shot', name);
}

// spawn draw calls (after perf work)
await wait(8000);
console.log('spawn render', JSON.stringify(await ev(() => {
  const g = window.__game;
  return { calls: g.renderer.info.render.calls, tris: g.renderer.info.render.triangles };
})));

// 1) bust at spawn standing still
await ev(() => { const g = window.__game; g.state.wanted = 1; g.state.escapeT = 0; });
let bust = null;
for (let i = 0; i < 45; i++) {
  const st = await ev(() => { const g = window.__game;
    return { units: g.police.stats.units, nearest: g.police.stats.nearest === Infinity ? null : +g.police.stats.nearest.toFixed(1),
      bust: +g.police.bust.toFixed(2), wanted: g.state.wanted, money: g.state.money }; });
  if (i % 4 === 0) console.log('  bust wait', JSON.stringify(st));
  if (st.wanted === 0 && i > 2) { bust = st; break; }
  await wait(3000);
}
console.log('bust result', JSON.stringify(bust));

// 2) escalator carry at Banqiao: scan fine, place feet on floor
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
  for (let u = -70; u < 70; u += 0.4) for (let v = -9; v < 9; v += 0.2) {
    for (let y = L.concY + 0.3; y < L.groundY - 0.3; y += 0.25) {
      const w = S.frame(u, v, y);
      const a = mrt.accessAt(w[0], y, w[2]);
      if (a && a.zone === 'escalator' && a.escalatorVel && Math.abs(a.floorY - y) < 0.26) {
        g.playerBody.setTranslation({ x: w[0], y: a.floorY + 0.97, z: w[2] }, true);
        g.hero.group.position.set(w[0], a.floorY + 0.02, w[2]);
        return { u, v, floorY: a.floorY, vel: a.escalatorVel };
      }
    }
  }
  return null;
});
console.log('escalator spot', JSON.stringify(esc));
if (esc) {
  const p0 = await ev(() => window.__game.hero.group.position.toArray());
  await wait(18000);
  const p1 = await ev(() => window.__game.hero.group.position.toArray());
  console.log('escalator carry delta', p1.map((v, i) => +(v - p0[i]).toFixed(2)));
}

// 3) spray shop beside road (Taipei)
const spray = await ev(() => window.__game.economy.mapPoints().filter(p => p.kind === 'spray')[0]);
await ev(async ([x, z]) => { await window.__game.teleportTo(x, z); }, [spray.x, spray.z]);
await wait(8000);
console.log('spray after snap', JSON.stringify(await ev(() =>
  window.__game.economy.mapPoints().filter(p => p.kind === 'spray')[0])));
await ev(() => { const g = window.__game, h = g.hero.group.position;
  window.__camOverride = { p: [h.x + 22, h.y + 12, h.z + 22], t: [h.x, h.y + 1, h.z] }; });
await snap('spray-shop');
await ev(() => { window.__camOverride = null; });

// 4) night lamp glow, Taichung (wait for fade)
const tc = proj(24.1477, 120.6736);
await ev(async ([x, z]) => { const g = window.__game; g.state.hour = 21.5; await g.teleportTo(x, z); }, [tc.x, tc.z]);
await wait(16000);
console.log('street night stats', JSON.stringify(await ev(() => window.__game.streetFurniture.stats)));
await ev(() => { const g = window.__game, h = g.hero.group.position;
  window.__camOverride = { p: [h.x + 20, h.y + 8, h.z + 20], t: [h.x, h.y + 1.5, h.z] }; });
await snap('taichung-night-lamps');
await ev(() => { window.__camOverride = null; });
console.log('errors:', errors.slice(0, 5));
await browser.close();
