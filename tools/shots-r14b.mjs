// Round 14 targeted production screenshots: MRT escalator/concourse/platform
// and Songshan Airport terminal walk-through, driven with real key input
// along the station/airport local frames (tools/shots-r14.mjs covers the
// multi-city visibility probes).
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.argv[2] || 'http://127.0.0.1:4175/';
const out = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR ' + e));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000 });
await page.evaluate(() => {
  window.__simK = 8;
  const g = window.__game;
  g.renderer.setPixelRatio(0.55);
  g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  g.state.hour = 13.5; g.state.timeSpeed = 0; g.state.wanted = 0;
});
const cdp = await page.context().newCDPSession(page);
async function shot(name) {
  const info = await page.evaluate(() => {
    const g = window.__game, h = g.hero.group.position;
    const a = g.mrt ? g.mrt.accessAt(h.x, h.y, h.z) : null;
    return { hero: [+h.x.toFixed(0), +h.y.toFixed(1), +h.z.toFixed(0)],
      access: a ? { zone: a.zone, label: a.label } : null,
      build: g.buildLabel, calls: g.renderer.info.render.calls };
  });
  console.log(name, JSON.stringify(info));
  const s = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${out}r14-${name}.png`, Buffer.from(s.data, 'base64'));
}
// place hero at a station-local (u,v,y), camera looking along +u (du=1)
// or -u (du=-1) in the station frame
async function placeAtStation(station, u, v, y, du = 1) {
  await page.evaluate(([name, u, v, y, du]) => {
    const g = window.__game;
    const S = g.mrt.stations.find(s => s.st.name === name);
    const L = g.mrt.layoutOf(S);
    const [x, , z] = S.frame(u, v, y);
    const l = Math.hypot(S.p.dx, S.p.dz) || 1;
    const dx = S.p.dx / l * du, dz = S.p.dz / l * du;
    g.playerBody.setTranslation({ x, y: y + 0.95, z }, true);
    g.hero.group.position.set(x, y, z);
    g.hero.group.rotation.y = Math.atan2(dx, dz);
    g.state.camYaw = Math.atan2(-dx, -dz);
    g.state.camPitch = 0.22; g.state.camDist = 7;
    g.state.teleported = 0.5;
    return { x, z, concY: L.concY, platformTop: L.platformTop };
  }, [station, u, v, y, du]);
}
async function stationFrame(station) {
  return page.evaluate(name => {
    const g = window.__game;
    const S = g.mrt.stations.find(s => s.st.name === name);
    const L = g.mrt.layoutOf(S);
    return { kind: S.p.kind, door: L.door, entrance: L.entrance, concY: L.concY,
      platformTop: L.platformTop, groundY: L.groundY, vo: L.vo, vi: L.vi,
      bankPlus: L.bankPlus, pillar: L.pillar };
  }, station);
}

for (const [station, tag] of [['松山機場', 'mrt-songshan'], ['中山國中', 'mrt-zhongshan']]) {
  const F = await stationFrame(station);
  console.log(tag, JSON.stringify(F));
  // street, 14 m before the door, looking at the entrance sign pillar
  await page.evaluate(async ([x, z]) => { await window.__game.teleportTo(x, z); },
    await page.evaluate(([name, u, v]) => {
      const g = window.__game, S = g.mrt.stations.find(s => s.st.name === name);
      g.mrt.layoutOf(S); const [x, , z] = S.frame(u, v, 0); return [x, z];
    }, [station, F.door.u - 14, F.door.v]));
  await placeAtStation(station, F.door.u - 14, F.door.v, F.groundY, 1);
  await page.waitForTimeout(2500);
  await shot(tag + '-sign');
  // align with the towards-concourse escalator lane and walk in
  const lane = F.entrance.lanes[0];
  const laneV = (lane.v0 + lane.v1) / 2;
  await placeAtStation(station, F.entrance.u0 - 2.5, laneV, F.groundY, 1);
  await page.keyboard.down('ShiftLeft');
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(6000);
  await shot(tag + '-escalator');
  // keep walking until concourse/platform access or timeout
  await page.waitForFunction(() => {
    const g = window.__game, h = g.hero.group.position;
    const a = g.mrt.accessAt(h.x, h.y, h.z);
    return a && (a.zone === 'concourse' || a.zone === 'platform');
  }, null, { timeout: 90000 }).catch(() => console.log(tag, 'concourse timeout'));
  await shot(tag + '-concourse');
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ShiftLeft');
  // platform: place on the plus platform looking along it, wait for a train
  await placeAtStation(station, -18, (F.vi + F.vo) / 2, F.platformTop, 1);
  await page.waitForTimeout(3000);
  await shot(tag + '-platform');
  await page.waitForFunction(name => {
    const g = window.__game;
    const S = g.mrt.stations.find(s => s.st.name === name);
    return S.line.trains.some(tr => tr.at && tr.at.st === S.st && tr.doors > 0.5);
  }, station, { timeout: 120000 }).catch(() => console.log(tag, 'train timeout'));
  await shot(tag + '-train');
}

// ---- Songshan Airport terminal walk ---------------------------------------
{
  const t = await page.evaluate(() => {
    const ti = window.__game.aviation.airport.terminalInfo;
    const e = ti.entrances[Math.floor(ti.entrances.length / 2)], h = ti.hallCentre;
    return { e, h, yaw: Math.atan2(e.x - h.x, e.z - h.z) };
  });
  console.log('airport', JSON.stringify(t));
  await page.evaluate(async ([x, z]) => { await window.__game.teleportTo(x, z); },
    [t.e.x + Math.sin(t.yaw) * 30, t.e.z + Math.cos(t.yaw) * 30]);
  await page.evaluate(([x, z, yaw]) => {
    const g = window.__game;
    g.playerBody.setTranslation({ x, y: 1.1, z }, true);
    g.hero.group.position.set(x, 0.15, z);
    g.hero.group.rotation.y = yaw + Math.PI;
    g.state.camYaw = yaw; g.state.camPitch = 0.2; g.state.camDist = 8;
    g.state.teleported = 0.5;
  }, [t.e.x + Math.sin(t.yaw) * 30, t.e.z + Math.cos(t.yaw) * 30, t.yaw]);
  await page.waitForTimeout(3000);
  await shot('airport-entrance');
  await page.keyboard.down('ShiftLeft');
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(9000);
  await shot('airport-lobby');
  await page.waitForTimeout(14000);
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ShiftLeft');
  await shot('airport-apron');
}

console.log('errors', JSON.stringify(errors.slice(0, 5)));
await browser.close();
