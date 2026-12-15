// Round-13 verification screenshots: drive the real game in headless
// Chromium (SwiftShader), teleport, simulate, fixed camera, screenshot.
//   npm run build && npm run preview   (port 4173)
//   node tools/shots-r13.mjs
// Output: screenshots/r13-<name>.png + one JSON stats line per shot.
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
await page.evaluate(() => { window.__simK = 2; const g = window.__game;
  g.renderer.setPixelRatio(1);
  // SwiftShader cannot do the 2048 shadow map at playable speed; the
  // screenshots verify layout/population, not shadow quality
  g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; }); });
const cdp = await page.context().newCDPSession(page);
const wait = ms => page.waitForTimeout(ms);
async function snap(name) {
  await wait(900);
  const stats = await page.evaluate(() => {
    const g = window.__game;
    return { ambient: g.ambient ? { cars: g.ambient.stats.cars, npcs: g.ambient.stats.npcs, parked: g.ambient.stats.parked, signals: g.ambient.stats.signals } : null,
      police: g.police ? g.police.stats.units : null,
      calls: g.renderer.info.render.calls, tris: g.renderer.info.render.triangles,
      hero: g.hero.group.position.toArray().map(v => +v.toFixed(1)),
      wanted: g.state.wanted, health: Math.round(g.state.health), hour: +g.state.hour.toFixed(2) };
  });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${out}r13-${name}.png`, Buffer.from(shot.data, 'base64'));
  console.log(name, JSON.stringify(stats));
}
const ev = (fn, arg) => page.evaluate(fn, arg);

// ---- streets outside spawn: traffic + NPCs + parked cars -------------------
for (const [name, lat, lon] of [['sanchong', 25.0625, 121.4935], ['taichung', 24.1620, 120.6470], ['kaohsiung', 22.6320, 120.3020]]) {
  const p = proj(lat, lon);
  await ev(async ([x, z]) => { await window.__game.teleportTo(x, z); }, [p.x, p.z]);
  await wait(7000);
  await ev(() => {
    const g = window.__game, h = g.hero.group.position;
    window.__camOverride = { p: [h.x + 30, h.y + 16, h.z + 30], t: [h.x - 14, h.y + 1, h.z - 14] };
  });
  await snap(name + '-street');
  await ev(() => { window.__camOverride = null; });
}

// ---- underground MRT station: entrance, escalator, platform, train ---------
const ug = await ev(async () => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '板橋' && s.p.kind === 'underground')
    || mrt.stations.find(s => s.p.kind === 'underground');
  await g.teleportTo(S.p.x, S.p.z);
  const door = mrt.doorOf(S);
  return { name: S.st.name, line: S.line.name, x: S.p.x, z: S.p.z, door };
});
console.log('underground station', JSON.stringify(ug));
await wait(4000);
await ev(([x, z]) => {
  const g = window.__game;
  g.playerBody.setTranslation({ x: x + 10, y: g.heightAt(x, z) + 1.1, z: z + 10 }, true);
  g.hero.group.position.set(x + 10, g.heightAt(x, z), z + 10);
  window.__camOverride = { p: [x + 22, g.heightAt(x, z) + 10, z + 22], t: [x, g.heightAt(x, z) + 1, z] };
}, [ug.door.x, ug.door.z]);
await snap('mrt-underground-entrance');
// onto the platform, wait for a train to dwell
const plat = await ev(() => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '板橋' && s.p.kind === 'underground')
    || mrt.stations.find(s => s.p.kind === 'underground');
  const L = mrt.layoutOf(S);
  const w = S.frame(-18, L.vi + 1.6, L.platformTop);
  g.playerBody.setTranslation({ x: w[0], y: w[1] + 1.0, z: w[2] }, true);
  g.hero.group.position.set(w[0], w[1], w[2]);
  const look = S.frame(30, 0, L.platformTop + 1.2);
  window.__camOverride = { p: [w[0], w[1] + 2.6, w[2]], t: look };
  return { platformTop: L.platformTop, eta: mrt.etaAt(S) };
});
console.log('platform', JSON.stringify(plat));
for (let i = 0; i < 40; i++) {
  const st = await ev(() => {
    const g = window.__game, h = g.hero.group.position;
    const info = g.mrt.platformInfoAt(h.x, h.y, h.z);
    return { eta: info ? info.etaSec : null, dwelling: !!(info && info.dwelling), label: info && info.label };
  });
  if (st.dwelling || i % 8 === 0) console.log('  wait train', JSON.stringify(st));
  if (st.dwelling) break;
  await wait(3000);
}
await snap('mrt-underground-platform-train');
// escalator bank: camera in the concourse looking at the entrance escalators
await ev(() => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '板橋' && s.p.kind === 'underground')
    || mrt.stations.find(s => s.p.kind === 'underground');
  const L = mrt.layoutOf(S);
  const w = S.frame(L.escIn ? L.escIn.u0 + 4 : 0, 0, L.concY);
  g.playerBody.setTranslation({ x: w[0], y: w[1] + 1.0, z: w[2] }, true);
  g.hero.group.position.set(w[0], w[1], w[2]);
  const look = S.frame(L.escIn ? L.escIn.u1 : 20, 0, L.groundY);
  window.__camOverride = { p: [w[0], w[1] + 2.4, w[2]], t: look };
  return { concY: L.concY, groundY: L.groundY, escIn: L.escIn };
}).then(r => console.log('concourse', JSON.stringify(r)));
await snap('mrt-underground-escalator');
await ev(() => { window.__camOverride = null; });

// ---- elevated MRT station ---------------------------------------------------
const el = await ev(async () => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '東湖') || mrt.stations.find(s => s.p.kind === 'elevated');
  await g.teleportTo(S.p.x, S.p.z);
  const door = mrt.doorOf(S), L = mrt.layoutOf(S);
  return { name: S.st.name, line: S.line.name, door, platformTop: L.platformTop, groundY: L.groundY };
});
console.log('elevated station', JSON.stringify(el));
await wait(5000);
await ev(([x, z, gy]) => {
  const g = window.__game;
  window.__camOverride = { p: [x + 26, gy + 9, z + 26], t: [x, gy + 4, z] };
}, [el.door.x, el.door.z, el.groundY]);
await snap('mrt-elevated-entrance');
await ev(() => {
  const g = window.__game, mrt = g.mrt;
  const S = mrt.stations.find(s => s.st.name === '東湖') || mrt.stations.find(s => s.p.kind === 'elevated');
  const L = mrt.layoutOf(S);
  const w = S.frame(-16, L.vi + 1.6, L.platformTop);
  g.playerBody.setTranslation({ x: w[0], y: w[1] + 1.0, z: w[2] }, true);
  g.hero.group.position.set(w[0], w[1], w[2]);
  const look = S.frame(34, 0, L.platformTop + 1.4);
  window.__camOverride = { p: [w[0], w[1] + 2.8, w[2]], t: look };
});
await wait(6000);
await snap('mrt-elevated-platform');
await ev(() => { window.__camOverride = null; });

// ---- NTUT metro escalator (忠孝新生 exit) -----------------------------------
await ev(async () => {
  const g = window.__game;
  await g.teleportTo(7, 7);
  const st = g.metro.stairs.find(s => s.kind === 'exit');
  const top = st.top, dir = st.dir;
  const cx = top[0] + dir[0] * 6, cz = top[1] + dir[1] * 6;
  g.playerBody.setTranslation({ x: cx, y: 1.1, z: cz }, true);
  g.hero.group.position.set(cx, 0.15, cz);
  window.__camOverride = { p: [cx - dir[0] * 9 + 5, 5.5, cz - dir[1] * 9 + 5], t: [cx, -1, cz] };
  return { top, dir };
}).then(r => console.log('metro exit', JSON.stringify(r)));
await wait(3000);
await snap('metro-ntut-escalator');
await ev(() => { window.__camOverride = null; });

// ---- police pursuit ----------------------------------------------------------
await ev(async () => {
  const g = window.__game;
  await g.teleportTo(7, 7);
  g.state.wanted = 2; g.state.escapeT = 0;
});
await wait(14000);
await ev(() => {
  const g = window.__game, h = g.hero.group.position;
  window.__camOverride = { p: [h.x + 13, h.y + 7, h.z + 13], t: [h.x, h.y + 1, h.z] };
});
await snap('police-pursuit');
await ev(() => { window.__camOverride = null; window.__game.state.wanted = 0; window.__game.police.clear(); });

// ---- night + F3 ---------------------------------------------------------------
await ev(async () => {
  const g = window.__game;
  await g.teleportTo(7, 7);
  g.state.hour = 21.4; g.state.timeSpeed = 0;
  const h = g.hero.group.position;
  window.__camOverride = { p: [h.x + 18, h.y + 8, h.z + 18], t: [h.x - 10, h.y + 2, h.z - 10] };
});
await wait(4000);
await snap('night-ntut');
await ev(() => {
  const g = window.__game;
  g.state.hour = 12; g.state.debug = true;
  document.getElementById('debug').style.display = 'block';
});
await wait(2500);
await snap('f3-debug');
console.log('errors:', errors.slice(0, 10));
await browser.close();
