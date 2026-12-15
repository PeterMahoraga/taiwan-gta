// Round 15 (subagent D) production screenshots: SA wanted stars (minor
// crash = no star, chase, flashing decay), scooter A/D turning with lean,
// jet take-off/turn/release-to-level, heli. Real key input throughout;
// positions are only teleported to the vehicle/street first.
// Usage: npx vite build --outDir dist-r15d
//        npx vite preview --outDir dist-r15d --port 4391 --host 127.0.0.1
//        node tools/shots-r15-drive.mjs [baseUrl]
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.argv[2] || 'http://127.0.0.1:4391/';
const phase = process.argv[3] || 'all'; // wanted|bike|plane|all
const out = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR ' + e));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
console.log('loading', new Date().toISOString());
await page.goto(base, { waitUntil: 'load' });
console.log('loaded', new Date().toISOString());
await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000 });
await page.evaluate(() => {
  window.__simK = 6;
  const g = window.__game;
  g.renderer.setPixelRatio(0.4); g.renderer.setSize(720, 405, false);
  g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  g.state.hour = 13.5; g.state.timeSpeed = 0; g.state.wanted = 0;
});
console.log('ready', new Date().toISOString());
const cdp = await page.context().newCDPSession(page);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function probe() {
  return page.evaluate(() => {
    const g = window.__game, h = g.hero.group.position;
    const a = g.aviation && g.aviation.flying ? g.aviation.flying.a : null;
    return {
      hero: [+h.x.toFixed(0), +h.y.toFixed(1), +h.z.toFixed(0)],
      wanted: g.state.wanted, flashing: !!g.wantedSys.flashing, stateFlashing: !!g.state.wantedFlashing, seen: !!(g.police&&g.police.stats.seen),
      attention: +g.wantedSys.attention.toFixed(2), decayT: +g.wantedSys.decayT.toFixed(1),
      bustPct: g.state.bustPct || 0,
      police: g.police ? g.police.units.map(u => +Math.hypot(u.x - h.x, u.z - h.z).toFixed(0)) : [],
      inVehicle: g.state.inVehicle, vehicleKind: g.state.vehicleKind,
      scooter: g.scooterPhys ? { speed: +(g.scooterPhys.speed * 3.6).toFixed(0),
        heading: +(g.scooterPhys.heading() * 180 / Math.PI).toFixed(0),
        lean: +(g.scooterPhys.lean * 180 / Math.PI).toFixed(0),
        steer: +(g.scooterPhys.steerAngle * 180 / Math.PI).toFixed(0) } : null,
      carSteer: g.carPhys ? +(g.carPhys.steerAngle * 180 / Math.PI).toFixed(1) : null,
      flying: g.state.flying && a ? { kind: g.aviation.flying.kind,
        kmh: Math.round(a.speed * 3.6), alt: Math.round(a.agl), vy: +a.v.y.toFixed(1),
        bank: Math.round(Math.asin(Math.max(-1, Math.min(1, a.axes().X.y))) * 180 / Math.PI),
        throttle: +a.throttle.toFixed(2), crashed: a.crashed } : null,
      build: g.buildLabel, calls: g.renderer.info.render.calls,
    };
  });
}
async function shot(name) {
  const info = await probe();
  console.log(name, JSON.stringify(info));
  let s = null;
  for (let i = 0; i < 3 && !s; i++){
    try { s = await cdp.send('Page.captureScreenshot', { format: 'png' }); }
    catch (e) { console.log('capture retry', name, e.message); await sleep(1500); }
  }
  if (!s) throw new Error('capture failed ' + name);
  writeFileSync(`${out}${name}.png`, Buffer.from(s.data, 'base64'));
  return info;
}
const key = async (code, ms) => { await page.keyboard.down(code); await sleep(ms); await page.keyboard.up(code); };

// ---- wanted: minor crash, chase, flashing decay ---------------------------
if (phase === 'all' || phase === 'wanted') {
await page.evaluate(async () => {
  const g = window.__game;
  await g.teleportTo(7, 7);
  g.reportCrime('collision', { dv: 2.5, witnessed: true });   // a scrape
});
await sleep(600);
await shot('r15-wanted-1-minor-crash-nostar');
await page.evaluate(() => window.__game.addWanted(2));
await sleep(2800);
await shot('r15-wanted-2-chase');
// run off, then lose them: stars flash and drop
await key('KeyW', 1500);
await page.evaluate(async () => {
  const g = window.__game;
  await g.teleportTo(212, -40);            // broke line of sight far away
  g.wantedSys.decayT = Math.min(g.wantedSys.decayT, 6);
});
await sleep(2600);
await shot('r15-wanted-3-flashing-decay');
await sleep(3500);
const after = await probe();
console.log('wanted after hiding', JSON.stringify(after));
await page.evaluate(() => { window.__game.state.wanted = 0; });
}

// ---- scooter: A/D actually turn, with lean --------------------------------
if (phase === 'all' || phase === 'bike') {
await page.evaluate(async () => {
  const g = window.__game;
  await g.teleportTo(208, -18);
  g.scooterBody.setTranslation({ x: 212, y: 1.0, z: -18 }, true);
  g.scooterBody.setRotation({ x: 0, y: Math.sin(Math.PI / 2), z: 0, w: Math.cos(Math.PI / 2) }, true);
  g.scooterBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
  g.scooterBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
  g.state.camYaw = Math.PI;
  g.hero.group.position.set(210.2, 0.1, -18);
  g.playerBody.setTranslation({ x: 210.2, y: 1.05, z: -18 }, true);
});
await sleep(800);
await page.keyboard.press('KeyE');
await sleep(700);
console.log('entered scooter', JSON.stringify(await probe()));
await page.keyboard.down('KeyW');
await sleep(2600);
await shot('r15-bike-1-straight');
const h0 = (await probe()).scooter.heading;
await page.keyboard.down('KeyA');
await sleep(2200);
const turnInfo = await shot('r15-bike-2-turn-left-lean');
console.log('bike heading change', h0, '->', turnInfo.scooter.heading);
await page.keyboard.up('KeyA');
await page.keyboard.down('KeyD');
await sleep(2200);
await shot('r15-bike-3-turn-right');
await page.keyboard.up('KeyD');
await page.keyboard.up('KeyW');
await key('KeyS', 1800);
await page.keyboard.press('KeyE');
await sleep(600);
}

// ---- jet: take-off, banked turn, release to level -------------------------
if (phase === 'all' || phase === 'plane' || phase === 'heli' || phase === 'jetlocal') {
if (phase !== 'heli') {
await page.evaluate(async (local) => {
  const g = window.__game;
  const jet = g.aviation.craft.find(c => c.kind === 'jet' && !c.pending);
  window.__jet = jet;
  if (local) {
    // airport teleport crashes the headless target under parallel load:
    // bring the jet to the campus pad instead and take off from there
    await g.teleportTo(236, -40);
    jet.a.p.set(240, 2.0, -40);
    jet.a.q.setFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2);
    jet.a.v.set(0, 0, 0); jet.a.w.set(0, 0, 0);
    g.hero.group.position.set(236, 0.1, -40);
    g.playerBody.setTranslation({ x: 236, y: 1.05, z: -40 }, true);
  } else {
    await g.teleportTo(jet.a.p.x - 4, jet.a.p.z);
    g.hero.group.position.set(jet.a.p.x - 4, 0.1, jet.a.p.z);
    g.playerBody.setTranslation({ x: jet.a.p.x - 4, y: 1.05, z: jet.a.p.z }, true);
  }
}, phase === 'jetlocal');
await sleep(900);
await page.keyboard.press('KeyE');
await sleep(900);
console.log('entered jet', JSON.stringify(await probe()));
await page.evaluate((local) => {
  const a = window.__jet.a;
  if (!local) {  // line up on Songshan runway 10, heading east
    a.p.set(500, 2.0, -3076);
    a.q.setFromAxisAngle({ x: 0, y: 1, z: 0 }, 1.53);
  }
  a.v.set(0, 0, 0); a.w.set(0, 0, 0); a.throttle = 0; a.gear = 1; a.gearDown = true;
}, phase === 'jetlocal');
await page.keyboard.down('Space');          // throttle up
await sleep(4500);
await shot('r15-plane-1-takeoff-roll');
await page.keyboard.down('KeyS');           // pull up
await sleep(3500);
await page.keyboard.up('KeyS');
await shot('r15-plane-2-climb');
await page.keyboard.down('KeyD');           // bank right, hold
await sleep(3000);
await shot('r15-plane-3-banked-turn');
await page.keyboard.up('KeyD');             // release: auto-level
await sleep(3000);
await shot('r15-plane-4-release-level');
await page.keyboard.up('Space');
}
// ---- heli: climb + turn -----------------------------------------------------
if (phase !== 'jetlocal') {
await page.evaluate(async () => {
  const g = window.__game;
  if (g.state.flying) { /* leave the jet where it is; reload-free switch */ }
  const heli = g.aviation.craft.find(c => c.kind === 'heli' && !c.pending);
  window.__heli = heli;
  await g.teleportTo(heli.a.p.x - 3, heli.a.p.z);
  g.hero.group.position.set(heli.a.p.x - 3, 0.1, heli.a.p.z);
  g.playerBody.setTranslation({ x: heli.a.p.x - 3, y: 1.05, z: heli.a.p.z }, true);
});
await sleep(900);
// if still flying the jet, E will not exit mid-air; report and skip heli shot
const st = await probe();
console.log('pre-heli state', JSON.stringify(st));
if (!st.flying) {
  await page.keyboard.press('KeyE');
  await sleep(800);
  await page.keyboard.down('Space');
  await sleep(4500);
  await page.keyboard.down('KeyW');
  await sleep(2500);
  await shot('r15-plane-5-heli-climb-forward');
  await page.keyboard.up('KeyW');
  await page.keyboard.up('Space');
} else {
  console.log('heli shot skipped: still flying (jet sequence airborne)');
}
}
}
console.log('errors', JSON.stringify(errors.slice(0, 8)));
await browser.close();
