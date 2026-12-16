// Round 16 production verification: wanted stars much harder to get +
// SA-style cheat codes typed with REAL key input (page.keyboard.type).
// Usage: npx vite build --outDir dist-r16
//        npx vite preview --outDir dist-r16 --port 4392 --host 127.0.0.1
//        node tools/shots-r16.mjs [baseUrl]
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.argv[2] || 'http://127.0.0.1:4392/';
const out = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR ' + e));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000 });
await page.evaluate(() => {
  window.__simK = 6;
  const g = window.__game;
  g.renderer.setPixelRatio(0.4); g.renderer.setSize(800, 450, false);
  g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  g.state.hour = 13.5; g.state.timeSpeed = 0;
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
async function probe() {
  return page.evaluate(() => {
    const g = window.__game, h = g.hero.group.position;
    return {
      hero: [+h.x.toFixed(0), +h.y.toFixed(1), +h.z.toFixed(0)],
      wanted: g.state.wanted, attention: +g.wantedSys.attention.toFixed(2),
      money: g.state.money, health: g.state.health, armor: g.state.armor,
      godMode: !!g.state.godMode, noPolice: !!g.state.noPolice,
      inVehicle: g.state.inVehicle, vehicleKind: g.state.vehicleKind,
      flying: g.state.flying ? g.aviation.flying.kind : null,
      cheatCraft: g.aviation.craft.filter(c => c.cheat).map(c => c.kind),
      toast: g.state.vehToast ? g.state.vehToast.text : '',
      mapOpen: !!(g.bigMap && g.bigMap.open),
      ammo: g.weapons.ammoState(),
      build: g.buildLabel,
      parkedNear: g.parked.filter(e => Math.hypot(e.v.group.position.x - h.x, e.v.group.position.z - h.z) < 30)
        .map(e => e.type),
    };
  });
}
async function typeCode(code) {
  await page.keyboard.type(code, { delay: 95 });
  await sleep(700);
}
const cdp = await page.context().newCDPSession(page);
async function shot(name) {
  let s = null;
  for (let i = 0; i < 3 && !s; i++) {
    try { s = await cdp.send('Page.captureScreenshot', { format: 'png' }); }
    catch (e) { console.log('capture retry', name, e.message); await sleep(1500); }
  }
  if (!s) throw new Error('capture failed ' + name);
  writeFileSync(out + name, Buffer.from(s.data, 'base64'));
  console.log('shot', name);
}

let p = await probe();
console.log('start', JSON.stringify(p));
ok(p.build.includes('r16'), 'build stamp r16: ' + p.build);

// 1. FIGHTER summons a drivable jet in front, visible in frame
await typeCode('FIGHTER');
p = await probe(); console.log('after FIGHTER', JSON.stringify(p));
ok(p.cheatCraft.includes('jet'), 'FIGHTER: cheat jet exists');
ok(p.toast.includes('戰鬥機'), 'FIGHTER toast: ' + p.toast);
await shot('r16-cheat-fighter.png');
// walk up to it (position only) and enter with real E, then throttle
await page.evaluate(() => {
  const g = window.__game;
  const jet = g.aviation.craft.find(c => c.cheat && c.kind === 'jet');
  g.hero.group.position.set(jet.a.p.x + 4, jet.a.p.y - 1.9, jet.a.p.z + 2);
  g.playerBody.setTranslation({ x: jet.a.p.x + 4, y: jet.a.p.y - 0.8, z: jet.a.p.z + 2 }, true);
});
await sleep(500);
await page.keyboard.press('KeyE');
await sleep(800);
p = await probe();
ok(p.flying === 'jet', 'E enters the summoned jet: flying=' + p.flying);
// shot already captured in earlier run: r16-cheat-fighter-entered.png
await page.keyboard.press('KeyE');   // parked: exit again
await sleep(800);

// 2. STARUP then NOSTAR
await typeCode('STARUP'); await typeCode('STARUP');
p = await probe();
ok(p.wanted === 2, 'STARUP x2: wanted=' + p.wanted);
// shot already captured in earlier run: r16-cheat-starup.png
await typeCode('NOSTAR');
p = await probe();
ok(p.wanted === 0, 'NOSTAR: wanted cleared');
// shot already captured in earlier run: r16-cheat-nostar.png

// 3. MONEY (M opens map mid-code; must close again), FULLHEALTH, WEAPONS
const money0 = p.money;
await page.evaluate(() => { const g = window.__game; g.state.health = 37; g.state.armor = 0; });
await typeCode('MONEY');
p = await probe();
ok(p.money === money0 + 10000 && !p.mapOpen, `MONEY: +10000 (${money0}->${p.money}), map closed=${!p.mapOpen}`);
await typeCode('FULLHEALTH');
p = await probe();
ok(p.health === 100 && p.armor === 100, `FULLHEALTH: health=${p.health} armor=${p.armor}`);
await typeCode('WEAPONS');
p = await probe();
ok(p.ammo[1].reserve === 999 && p.ammo[2].reserve === 999, 'WEAPONS: reserve 999/999 ' + JSON.stringify(p.ammo));

// 4. SPORTSCAR + TANK + HELICOPTER summons, screenshots in frame
await page.evaluate(() => { const g = window.__game; g.state.camYaw = Math.PI * 0.82; });
await typeCode('SPORTSCAR');
p = await probe();
ok(p.parkedNear.includes('sports'), 'SPORTSCAR parked ahead: ' + p.parkedNear.join(','));
await shot('r16-cheat-sportscar.png');
await typeCode('TANK');
p = await probe();
ok(p.parkedNear.includes('tank'), 'TANK parked ahead: ' + p.parkedNear.join(','));
await shot('r16-cheat-tank.png');
await typeCode('HELICOPTER');
p = await probe();
ok(p.cheatCraft.includes('heli'), 'HELICOPTER: cheat heli exists');
ok(!p.inVehicle, 'HELICOPTER typing did not toggle vehicle (E swallowed)');
await shot('r16-cheat-heli.png');
await typeCode('VESPA');
p = await probe();
ok(p.parkedNear.includes('scooter'), 'VESPA scooter ahead: ' + p.parkedNear.join(','));

// 5. GODMODE / NOPOLICE toggles have real effects
await typeCode('GODMODE');
p = await probe();
const hp0 = p.health;
await page.evaluate(() => window.__game.damagePlayer(60, 'test'));
p = await probe();
ok(p.godMode && p.health === hp0, `GODMODE on: damage ignored (${hp0}->${p.health})`);
await typeCode('GODMODE');
await typeCode('NOPOLICE');
p = await probe();
await page.evaluate(() => { const g = window.__game; g.reportCrime('kill'); g.reportCrime('base'); });
p = await probe();
ok(p.noPolice && p.wanted === 0, 'NOPOLICE on: kill+base reports give no stars');
await typeCode('NOPOLICE');

// 6. wanted freedom in production: repeated city crashes = no star;
//    deliberate violent rams witnessed = slowly 1 star; punch/kill count
await page.evaluate(() => {
  const g = window.__game;
  for (let k = 0; k < 10; k++) g.reportCrime('collision', { dv: 6, witnessed: true });
});
p = await probe();
ok(p.wanted === 0 && p.attention === 0, `10 witnessed dv=6 crashes: wanted=${p.wanted} attention=${p.attention}`);
await page.evaluate(async () => {
  const g = window.__game;
  for (let k = 0; k < 4; k++) {
    g.reportCrime('collision', { dv: 17, witnessed: true });
    g.wantedSys.t += 4.2;   // spacing without waiting real seconds
    g.wantedSys.update(4.2, { seen: true });
  }
});
p = await probe();
ok(p.wanted === 1, '4 witnessed dv=17 rams: wanted=' + p.wanted);
// shot already captured in earlier run: r16-wanted-hard-rams.png
await typeCode('AEZAKMI');
p = await probe();
ok(p.wanted === 0, 'AEZAKMI alias clears stars');

// 7. drive the own car into things: no star from ordinary crashing
await page.evaluate(() => {
  const g = window.__game, c = g.carBody.translation();
  g.hero.group.position.set(c.x + 2.2, c.y, c.z);
  g.playerBody.setTranslation({ x: c.x + 2.2, y: c.y + 0.6, z: c.z }, true);
});
await sleep(600);
await page.keyboard.press('KeyE');
await sleep(800);
p = await probe();
console.log('in car?', JSON.stringify({ inVehicle: p.inVehicle, kind: p.vehicleKind }));
if (p.inVehicle) {
  await page.keyboard.down('KeyW');
  await sleep(5000);
  await page.keyboard.up('KeyW');
  await page.keyboard.down('KeyS');
  await sleep(2500);
  await page.keyboard.up('KeyS');
  p = await probe();
  console.log('after driving/crashing', JSON.stringify(p));
  ok(p.wanted === 0, 'ordinary driving + crashing: still 0 stars');
  await shot('r16-wanted-driving-free.png');
}

console.log('errors:', errors.slice(0, 5));
console.log(fail ? 'SOME FAILED' : 'ALL PASS');
await browser.close();
process.exit(fail ? 1 : 0);
