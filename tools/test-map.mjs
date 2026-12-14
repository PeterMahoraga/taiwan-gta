// Full map (M) and GPS test (npm run test-map, also part of npm test).
// Headless: the map is drawn into a recording stand-in for a 2D canvas, so
// this checks the code runs, what it draws and the routes; it does not show
// what the screen looks like.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreetNetwork } from '../src/streets.js';
import { RoadGraph } from '../src/gps.js';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };

// minimal DOM + 2D context that records calls
const calls = { stroke: 0, fill: 0, fillText: [] };
const ctx = new Proxy({}, {
  get(t, k) {
    if (k in t) return t[k];
    if (k === 'stroke') return () => calls.stroke++;
    if (k === 'fill') return () => calls.fill++;
    if (k === 'fillText') return (s) => calls.fillText.push(String(s));
    return () => {};
  },
  set(t, k, v) { t[k] = v; return true; },
});
const listeners = {};
const canvas = { style: {}, clientWidth: 1600, clientHeight: 900, width: 0, height: 0,
  getContext: () => ctx, addEventListener: (k, f) => { listeners[k] = f; }, setPointerCapture() {} };
globalThis.document = { createElement: () => canvas, body: { appendChild() {} } };
globalThis.devicePixelRatio = 1;
const { BigMap } = await import('../src/ui/bigMap.js');

const net = new StreetNetwork(JSON.parse(readFileSync(join(root, 'public/data/network.json'), 'utf8')));
const ORIGIN = { lat: 25.04216, lon: 121.53535 };
const project = (lat, lon) => [(lon - ORIGIN.lon) * 111320 * Math.cos(ORIGIN.lat * Math.PI / 180), -(lat - ORIGIN.lat) * 110574];
const landmarks = [['北科大', 25.04216, 121.53535], ['台北101', 25.03396, 121.56447], ['高雄85大樓', 22.61167, 120.30000]];
const map = new BigMap({ getNetwork: () => net, landmarks, project });
const player = { x: 14, z: 12.8 };

map.toggle(player.x, player.z);
map.draw(player, 0);
check(map.open && calls.stroke > 500, `map opens on the player and draws the streets: ${calls.stroke} strokes, ${calls.fill} fills (${(net.data.map?.green || []).length} parks, ${(net.data.map?.water || []).length} water)`);
check(calls.fillText.some(t => t.includes('北科大')) && !calls.fillText.some(t => t.includes('台北101')), 'landmarks in view are labelled (北科大 yes; 台北101, 2.9 km east, is off screen at this zoom)');

// zoom out with the wheel until the whole island fits: 高雄 shows up
for (let i = 0; i < 40; i++) listeners.wheel({ preventDefault() {}, clientX: 800, clientY: 450, deltaY: 120 });
calls.fillText.length = 0; map.draw(player, 0);
check(map.scale < 0.003 && calls.fillText.some(t => t.includes('高雄')), `zoomed out to ${(map.scale * 1000).toFixed(1)} px/km: 高雄85大樓 is on the map, and it says only the NTUT block has streets (${calls.fillText.some(t => t.includes('只有這一塊'))})`);

// click sets a waypoint, GPS routes to it along the roads
map.scale = 0.45; map.cx = player.x; map.cz = player.z;
const [sx, sy] = map.toScreen(700, -600);
listeners.pointerdown({ clientX: sx, clientY: sy, pointerId: 1 });
listeners.pointerup({ clientX: sx, clientY: sy });
check(map.waypoint && Math.hypot(map.waypoint.x - 700, map.waypoint.z + 600) < 1, `click sets the waypoint at (${map.waypoint?.x.toFixed(0)}, ${map.waypoint?.z.toFixed(0)})`);
const graph = new RoadGraph(net);
let t0 = performance.now();
const r = graph.route(player.x, player.z, map.waypoint.x, map.waypoint.z);
const ms = performance.now() - t0;
const straight = Math.hypot(700 - player.x, -600 - player.z);
check(r && r.metres >= straight && r.metres < straight * 2.2 && ms < 50, `GPS route ${r ? r.metres.toFixed(0) : '-'} m along roads (straight line ${straight.toFixed(0)} m), ${r?.path.length} points, ${ms.toFixed(1)} ms`);
// every route step follows a road: consecutive points no further apart than the longest road segment
let maxGap = 0; for (let i = 1; i < (r?.path.length || 0); i++) maxGap = Math.max(maxGap, Math.hypot(r.path[i][0] - r.path[i - 1][0], r.path[i][1] - r.path[i - 1][1]));
check(r && maxGap < 400, `route has no jumps off the road network (largest step ${maxGap.toFixed(0)} m)`);
// clicking the waypoint again clears it
listeners.pointerdown({ clientX: sx, clientY: sy, pointerId: 1 });
listeners.pointerup({ clientX: sx, clientY: sy });
check(!map.waypoint, 'clicking the waypoint again clears it');
// drag pans, does not set a waypoint
const c0 = map.cx;
listeners.pointerdown({ clientX: 800, clientY: 450, pointerId: 1 });
listeners.pointermove({ clientX: 700, clientY: 450 });
listeners.pointerup({ clientX: 700, clientY: 450 });
check(!map.waypoint && Math.abs(map.cx - c0 - 100 / map.scale) < 1e-6, `drag pans the map (${(map.cx - c0).toFixed(0)} m) without setting a waypoint`);
// bigger-area download (tools/fetch-osm.mjs): tiling and de-duplication,
// tested offline on the NTUT download split into two overlapping halves
{
  const f = await import('./fetch-osm.mjs');
  const o = f.parseArgs(['--area', 'taipei']);
  const tiles = f.tilesOf(o.bbox, 0.02);
  const covers = tiles.every(t => t.north > t.south && t.east > t.west) && Math.min(...tiles.map(t => t.south)) === o.bbox.south && Math.max(...tiles.map(t => t.north)) === o.bbox.north;
  check(tiles.length === 143 && covers, `fetch-osm --area taipei: ${tiles.length} tiles of 0.02° cover ${o.bbox.south}–${o.bbox.north}, ${o.bbox.west}–${o.bbox.east}`);
  const els = JSON.parse(readFileSync(join(root, 'public/data/osm-raw.json'), 'utf8')).elements;
  const merged = f.mergeElements([els.slice(0, 4000), els.slice(2000)]);
  check(merged.length === els.length, `tiles merge without duplicates: ${els.length} elements, overlap of 2000 removed → ${merged.length}`);
}
console.log(fail ? `${fail} FAILED` : 'all map checks passed');
process.exit(fail ? 1 : 0);
