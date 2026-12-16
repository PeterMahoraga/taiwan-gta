// Round 17 production verification: aircraft ground handling with REAL keys.
// Peter's r16 screenshot: fighter summoned on Zhongxiao East Rd at 0 km/h,
// 「我要怎麽退後然後左右轉頭」. This reproduces that spot (spawn = NTUT gate
// on Zhongxiao East Rd Sec. 3): FIGHTER summon (road-aligned), enter,
// Shift-hold reverse, A/D pivot at a standstill, Space taxi forwards,
// Shift brake, then a take-off roll down the road.
// Usage: npx vite build --outDir dist-r17
//        npx vite preview --outDir dist-r17 --port 4393 --host 127.0.0.1
//        node tools/shots-r17.mjs [baseUrl]
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.argv[2] || 'http://127.0.0.1:4393/';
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
  window.__simK = 8;
  const g = window.__game;
  g.renderer.setPixelRatio(0.35); g.renderer.setSize(800, 450, false);
  g.renderer.shadowMap.enabled = false;
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  g.state.hour = 13.5; g.state.timeSpeed = 0;
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
const dhDeg = (a, b) => { let d = (a - b) * 180 / Math.PI; return ((d + 540) % 360) - 180; };
async function probe() {
  return page.evaluate(() => {
    const g = window.__game, c = g.aviation.flying;
    const jet = g.aviation.craft.find(x => x.cheat && x.kind === 'jet');
    const a = c ? c.a : jet ? jet.a : null;
    return {
      build: g.buildLabel, flying: c ? c.kind : null,
      toast: g.state.vehToast ? g.state.vehToast.text : '',
      pos: a ? [+a.p.x.toFixed(1), +a.p.y.toFixed(1), +a.p.z.toFixed(1)] : null,
      heading: a ? +a.heading.toFixed(3) : null,
      speed: a ? +a.speed.toFixed(1) : null,
      fwd: a ? +a.v.dot(a.axes().Z).toFixed(1) : null,
      throttle: a ? +a.throttle.toFixed(2) : null,
      contacts: a ? a.contacts : null, pushing: a ? !!a.pushing : null, stillT: a ? +(a.stillT || 0).toFixed(2) : null, fps: g.state.fps,
      crashed: a ? a.crashed : null, agl: a ? +a.agl.toFixed(1) : null,
      hud: document.getElementById('speed').textContent.replace(/\s+/g, ' '),
    };
  });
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
async function hold(code, ms) {
  await page.keyboard.down(code); await sleep(ms); await page.keyboard.up(code);
}

let p = await probe();
console.log('start', JSON.stringify(p));
ok(p.build.includes('r17'), 'build stamp r17: ' + p.build);

// summon the fighter on the street at spawn, like Peter did
await page.keyboard.type('FIGHTER', { delay: 95 });
await sleep(900);
p = await probe();
console.log('summoned', JSON.stringify(p));
ok(p.toast.includes('戰鬥機'), 'FIGHTER toast: ' + p.toast);
await shot('r17-fighter-summoned-road.png');

// walk up (position only) and enter with real E
await page.evaluate(() => {
  const g = window.__game;
  const jet = g.aviation.craft.find(c => c.cheat && c.kind === 'jet');
  g.hero.group.position.set(jet.a.p.x + 4, jet.a.p.y - 1.9, jet.a.p.z + 2);
  g.playerBody.setTranslation({ x: jet.a.p.x + 4, y: jet.a.p.y - 0.8, z: jet.a.p.z + 2 }, true);
});
await sleep(500);
await page.keyboard.press('KeyE');
await page.waitForFunction(() => { const c = window.__game.aviation.flying; return c && c.a.contacts > 0; }, null, { timeout: 60000 }).catch(() => {});
await sleep(600);
p = await probe();
console.log('entered', JSON.stringify(p));
ok(p.flying === 'jet' && p.contacts > 0 && p.speed < 1, 'in the jet on the street at a standstill');
ok(p.hud.includes('倒退') && p.hud.includes('左右轉向'), 'ground HUD shows reverse + steer keys: ' + p.hud);

// reverse: hold Shift at idle
const p0 = p.pos, hd0 = p.heading;
await page.keyboard.down('ShiftLeft');
for (let i = 0; i < 24; i++) { await sleep(900); p = await probe();
  const mb = -((p.pos[0] - p0[0]) * Math.sin(hd0) + (p.pos[2] - p0[2]) * Math.cos(hd0));
  if (mb > 3.5 || p.crashed) break; }
console.log('shift held', JSON.stringify(p));
await page.keyboard.up('ShiftLeft'); await sleep(300);
const movedBack = -((p.pos[0] - p0[0]) * Math.sin(hd0) + (p.pos[2] - p0[2]) * Math.cos(hd0));
console.log('reversed', JSON.stringify(p), 'movedBack', movedBack.toFixed(1));
ok(!p.crashed && movedBack > 3, `hold Shift reverses the fighter ${movedBack.toFixed(1)} m`);
await sleep(1200);   // let it stop

// pivot left with A, then right with D, at a standstill
p = await probe(); const hA = p.heading;
await page.keyboard.down('KeyA');
for (let i = 0; i < 20; i++) { await sleep(800); p = await probe(); if (dhDeg(p.heading, hA) > 22 || p.crashed) break; }
await page.keyboard.up('KeyA');
const dhA = dhDeg(p.heading, hA);
console.log('pivot A', JSON.stringify(p), 'dh', dhA.toFixed(0));
ok(!p.crashed && dhA > 15, `hold A pivots nose left ${dhA.toFixed(0)} deg at a standstill`);
const hD = p.heading;
await page.keyboard.down('KeyD');
for (let i = 0; i < 45; i++) { await sleep(700); p = await probe(); if (dhDeg(p.heading, hD) < -22 || p.crashed) break; }
await page.keyboard.up('KeyD');
const dhD = dhDeg(p.heading, hD);
ok(!p.crashed && dhD < -15, `hold D pivots nose right ${dhD.toFixed(0)} deg at a standstill`);

// taxi forwards with Space, brake with Shift
await page.keyboard.down('Space');
for (let i = 0; i < 45; i++) { await sleep(700); p = await probe(); if (p.fwd > 5 || p.crashed) break; }
await page.keyboard.up('Space');
console.log('taxi', JSON.stringify(p));
ok(!p.crashed && p.fwd > 4, `Space taxis forwards at ${(p.fwd * 3.6).toFixed(0)} km/h`);
await page.keyboard.down('ShiftLeft');
for (let i = 0; i < 45; i++) { await sleep(700); p = await probe(); if (Math.abs(p.fwd) < 1.8 || p.crashed) break; }
await page.keyboard.up('ShiftLeft'); await sleep(400); p = await probe();
console.log('braked', JSON.stringify(p));
ok(!p.crashed && Math.abs(p.fwd) < 2.5, `Shift brakes to ${(p.fwd * 3.6).toFixed(1)} km/h`);

// take-off roll down the road: Space held, S to rotate past ~150 km/h
await page.keyboard.down('Space');
let airborne = false;
for (let i = 0; i < 700; i++) {
  await sleep(500);
  p = await probe();
  // steer back to the road heading with A/D, like a player would
  const dh = dhDeg(p.heading, -1.718);
  if (dh > 3) { await page.keyboard.up('KeyA'); await page.keyboard.down('KeyD'); }
  else if (dh < -3) { await page.keyboard.up('KeyD'); await page.keyboard.down('KeyA'); }
  else { await page.keyboard.up('KeyA'); await page.keyboard.up('KeyD'); }
  if (p.speed > 42) await page.keyboard.down('KeyS');
  if (p.contacts === 0 && p.agl > 6) { airborne = true; break; }
  if (p.crashed) break;
}
await page.keyboard.up('KeyS'); await page.keyboard.up('Space'); await page.keyboard.up('KeyA'); await page.keyboard.up('KeyD');
p = await probe();
console.log('takeoff', JSON.stringify(p));
ok(!p.crashed && (airborne || p.speed > 35),
  `take-off roll down the street: airborne=${airborne} speed=${(p.speed * 3.6).toFixed(0)} km/h agl=${p.agl} m`);
await shot('r17-fighter-takeoff.png');

console.log(errors.length ? 'ERRORS ' + errors.slice(0, 5).join(' | ') : 'no page errors');
console.log(fail ? `${fail} FAILED` : 'ALL PASS');
await browser.close();
process.exit(fail ? 1 : 0);
