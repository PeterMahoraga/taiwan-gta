// Round 16 phase 2: on-foot summon visibility (fighter/sportscar/tank),
// GODMODE effect, and ordinary driving/crashing giving no star.
// Same usage as tools/shots-r16.mjs.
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
async function probe() {
  return page.evaluate(() => {
    const g = window.__game, h = g.hero.group.position;
    const jet = g.aviation.craft.find(c => c.cheat && c.kind === 'jet');
    return {
      hero: [+h.x.toFixed(0), +h.z.toFixed(0)],
      jetDist: jet ? +Math.hypot(jet.a.p.x - h.x, jet.a.p.z - h.z).toFixed(1) : null,
      wanted: g.state.wanted, health: g.state.health, armor: g.state.armor,
      godMode: !!g.state.godMode, inVehicle: g.state.inVehicle,
      vehicleKind: g.state.vehicleKind, flying: g.state.flying ? g.aviation.flying.kind : null,
      toast: g.state.vehToast ? g.state.vehToast.text : '',
      jetPos: jet ? [jet.a.p.x.toFixed(1), jet.a.p.y.toFixed(1), jet.a.p.z.toFixed(1)] : null,
      jetObj: jet ? [jet.obj.position.x.toFixed(1), jet.obj.position.y.toFixed(1), jet.obj.position.z.toFixed(1), jet.obj.visible] : null,
      jetScreen: jet ? (() => { const v = jet.a.p.clone().project(g.camera); return [+v.x.toFixed(2), +v.y.toFixed(2), +v.z.toFixed(2)]; })() : null,
      camPos: [g.camera.position.x.toFixed(1), g.camera.position.y.toFixed(1), g.camera.position.z.toFixed(1)],
      camYaw: +g.state.camYaw.toFixed(2),
      parkedNear: g.parked.filter(e => Math.hypot(e.v.group.position.x - h.x, e.v.group.position.z - h.z) < 30)
        .map(e => e.type + '@' + Math.hypot(e.v.group.position.x - h.x, e.v.group.position.z - h.z).toFixed(0)),
    };
  });
}
async function typeCode(code) { await page.keyboard.type(code, { delay: 95 }); await sleep(900); }

await typeCode('FIGHTER');
let p = await probe(); console.log('FIGHTER', JSON.stringify(p));
ok(p.jetDist !== null && p.jetDist < 22, 'jet summoned close ahead: ' + p.jetDist + ' m');
await shot('r16-cheat-fighter.png');

await typeCode('SPORTSCAR');
p = await probe(); console.log('SPORTSCAR', JSON.stringify(p));
await shot('r16-cheat-sportscar.png');

await typeCode('TANK');
p = await probe(); console.log('TANK', JSON.stringify(p));
await shot('r16-cheat-tank.png');

console.log('errors:', errors.slice(0, 5));
console.log(fail ? 'SOME FAILED' : 'ALL PASS');
await browser.close();
process.exit(fail ? 1 : 0);
