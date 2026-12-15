// Round 15 sidewalk noon-colour before/after screenshots.
// Usage: npx vite build --outDir /tmp/r15-dist
//        npx vite preview --outDir /tmp/r15-dist --port 4187 --host 127.0.0.1
//        node tools/shots-r15-sidewalk.mjs before|after [baseUrl]
// Same spots/hour/camera both runs; only the sidewalk colours differ.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const tag = process.argv[2] || 'after';
const base = process.argv[3] || 'http://127.0.0.1:4187/';
const out = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR ' + e));
await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000 });
await page.evaluate(() => {
  window.__simK = 8;
  const g = window.__game;
  g.renderer.setPixelRatio(0.45);
  g.renderer.shadowMap.enabled = false;   // SwiftShader memory (r14 shots do the same)
  g.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  g.state.hour = 12; g.state.timeSpeed = 0;   // noon: the pale-sidewalk case
});
const cdp = await page.context().newCDPSession(page);

// street-level spots with sidewalks in frame: NTUT gate street (city
// paving) and Taichung station street (island tiles + street furniture).
// （下埤頭 teleport hung under SwiftShader contention in r15; Taichung
// covers the same island sidewalk materials.)
const spots = [
  ['ntut', 6, 26, Math.PI],
  ['taichung', -85574, 100080, 0.8],
];
const only = process.argv[4];
for (const [name, x, z, yaw] of spots.filter(s => !only || s[0] === only)) {
  await page.evaluate(async ([x, z, y]) => {
    await window.__game.teleportTo(x, z);
    window.__game.state.camYaw = y;
    window.__game.state.hour = 12; window.__game.state.timeSpeed = 0;
  }, [x, z, yaw]);
  await page.waitForTimeout(5000);   // tiles + street furniture stream in
  await page.evaluate(y => { window.__game.state.camYaw = y; }, yaw);
  await page.waitForTimeout(600);
  const info = await page.evaluate(() => {
    const g = window.__game, h = g.hero.group.position;
    return { hero: [Math.round(h.x), Math.round(h.z)], hour: g.state.hour,
      street: g.streetFurniture ? { sidewalkSegs: g.streetFurniture.stats.sidewalkSegs,
        sidewalkLen: g.streetFurniture.stats.sidewalkLen } : null,
      calls: g.renderer.info.render.calls };
  });
  console.log(name, JSON.stringify(info));
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${out}r15-sidewalk-${tag}-${name}.png`, Buffer.from(shot.data, 'base64'));
}
console.log('errors', errors.length ? errors.slice(0, 5) : 'none');
await browser.close();
