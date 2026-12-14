// Real screenshots of the game at 5 fixed camera positions.
//   1) npm run build && npm run preview     (keep it running, port 4173)
//   2) npx playwright install chromium      (once)
//   3) node tools/screenshots.mjs [prefix]  (e.g. "before" / "after")
// Each shot opens ?shot=<name>: the game loads every chunk around that spot,
// renders ONE frame with the main loop stopped, then sets window.__shotReady.
// Output: screenshots/<prefix>-<name>.png (or <name>.png without prefix).
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const prefix = process.argv[2] ? process.argv[2] + '-' : '';
const base = process.env.SHOT_URL || 'http://127.0.0.1:4173/';
const SHOTS = ['ntut-gate', 'zhongxiao-xinsheng', 'xinsheng-viaduct', 'huashan', 'bade'];
const outDir = join(root, 'screenshots');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
let failed = 0;
for (const name of SHOTS) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e)));
  try {
    await page.goto(base + '?shot=' + name, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__shotReady === true || window.__shotError, null,
      { timeout: 240000 });
    const file = join(outDir, prefix + name + '.png');
    await page.screenshot({ path: file });
    console.log('OK  ', file);
  } catch (e) {
    failed++;
    console.log('FAIL', name, String(e).split('\n')[0]);
  }
  if (errors.length) console.log('     console:', errors.slice(0, 6).join(' | '));
  await page.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
