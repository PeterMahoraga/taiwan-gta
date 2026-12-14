// Airport and AI airliner test (node, no browser): src/airport.js and
// src/airliners.js run for two game hours at 10 steps a second.
// Checks the runway against the published RCSS data, that the planes land,
// park, push back, taxi and take off again, that on the ground they stay on
// the paving, keep clear of the buildings and of each other, that the turns
// are gentle, and that in the air they clear the real terrain (Copernicus DEM,
// public/data/terrain/dem.bin) by a safe margin. It does NOT show the screen.
import fs from 'fs';
import { Airport, filleted } from '../src/airport.js';
import { Airliners } from '../src/airliners.js';
import { AIRPORT, AIRLINER } from '../src/config/aviation.js';
import { setDem, heightAt } from '../src/terrain.js';

let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
const buf = fs.readFileSync('public/data/terrain/dem.bin'); setDem(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

const ap = new Airport();
const L = ap.len, brg = (Math.atan2(ap.u[0], -ap.u[1]) * 180 / Math.PI + 360) % 360;
check(Math.abs(L - 2605) < 6, `runway 10/28 length ${L.toFixed(0)} m (published 2,605 m)`);
check(Math.abs(brg - 92) < 1.2, `runway true bearing ${brg.toFixed(1)} deg, from threshold to threshold`);
let hMax = 0; for (let s = -100; s <= L + 100; s += 25) for (const t of [-300, 0, 400]) { const [x, z] = ap.W(s, t); hMax = Math.max(hMax, heightAt(x, z)); }
check(hMax < 0.5, `the airport ground is flat in the terrain (highest ${hMax.toFixed(2)} m)`);

// ground: paving = runway (with blast pads), aprons, or within half a taxiway of a drawn taxiway line
const A = AIRPORT, T = A.taxiOffset;
const lines = [filleted([[0, T], [L, T]], 0, 5), ...ap.routes.taxiOut, ...ap.routes.arrive, ...ap.routes.push];
const onPaving = (s, t) => {
  if (s >= -60 && s <= L + 60 && Math.abs(t) <= A.width / 2 + A.shoulder) return true;
  if (s >= A.apron.from && s <= A.apron.to && t >= A.apron.t0 && t <= A.apron.t1) return true;
  for (const l of lines) for (const p of l) if (Math.hypot(p[0] - s, p[1] - t) <= A.taxiWidth / 2 + 0.5) return true;
  return false;
};
const tall = ap.colliders;   // filled by build(), which needs a browser; boxes are made here from the same numbers
const buildings = [
  { name: '航廈', s0: 760, s1: 1420, t0: 362 - 8, t1: 410 },
  { name: '塔台', s0: 1546, s1: 1574, t0: 382, t1: 404 },
  ...A.stands.map((si, i) => ({ name: `空橋 ${i + 1}`, s0: si + 6.5, s1: si + 9, t0: A.standT + 12, t1: 362 })),
  ...[230, 330, 470].map((s, i) => ({ name: `棚廠 ${i + 1}`, s0: s - 28, s1: s + 28, t0: A.military.t1 - 46, t1: A.military.t1 })),
];
void tall;
const planes = new Airliners(ap);
const body = [[0, 0, 22], [0, 0, -21.6], [17.5, 2.6, -8.5], [-17.5, 2.6, -8.5], [5.8, 0.8, 5.6], [-5.8, 0.8, 5.6], [0, 11, -21]];
let offPave = null, hitB = null, minSep = 1e9, minClear = 1e9, clearAt = null, worstPitch = 0, gearLow = null;
let glideErr = 0, nGlide = 0, touchVs = [], lastY = new Map();
const DT = 0.1, N = 2 * 3600 / DT;
const _v = { x: 0, y: 0, z: 0 };
for (let k = 0; k < N; k++) {
  planes.update(DT);
  const vis = planes.planes.filter(p => p.visible);
  for (const p of vis) {
    const [s, t] = ap.L(p.pos.x, p.pos.z);
    const prevY = lastY.get(p) ?? p.pos.y; lastY.set(p, p.pos.y);
    if (p.phase === 'rollout' && p.d < 1 && prevY > 0) touchVs.push((p.pos.y - prevY) / DT);
    if (p.alt < 1 && p.phase !== 'approach') {
      if (!onPaving(s, t) && !offPave) offPave = `${p.phase} s=${s.toFixed(0)} t=${t.toFixed(0)}`;
      if (p.pitch < worstPitch) worstPitch = p.pitch;
      for (const b of body) {
        const c = Math.cos(p.yaw), sn = Math.sin(p.yaw);
        _v.x = p.pos.x + b[0] * c + b[2] * sn; _v.z = p.pos.z - b[0] * sn + b[2] * c;
        const [bs, bt] = ap.L(_v.x, _v.z);
        for (const B of buildings) if (bs > B.s0 - 1 && bs < B.s1 + 1 && bt > B.t0 - 1 && bt < B.t1 + 1 && !hitB) hitB = `${p.phase} ${B.name} s=${bs.toFixed(0)} t=${bt.toFixed(0)}`;
      }
    }
    if (p.pos.y < 30 && p.gear < 0.5 && !gearLow) gearLow = `${p.phase} ${p.pos.y.toFixed(0)} m`;
    if (p.phase === 'approach' && s < -4900 && s > -5100) { glideErr = Math.max(glideErr, Math.abs(p.pos.y - (AIRLINER.touchdown - s) * Math.tan(3 * Math.PI / 180))); nGlide++; }
    const away = Math.min(Math.hypot(...ap.W(0, 0).map((v, i) => v - [p.pos.x, p.pos.z][i])), Math.hypot(...ap.W(L, 0).map((v, i) => v - [p.pos.x, p.pos.z][i])));
    if (away > 2500 && p.alt > 1) { const c = p.pos.y - heightAt(p.pos.x, p.pos.z); if (c < minClear) { minClear = c; clearAt = `${p.phase} x=${p.pos.x.toFixed(0)} z=${p.pos.z.toFixed(0)}`; } }
  }
  for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
    const a = vis[i], b = vis[j]; if (a.alt > 200 && b.alt > 200) continue;
    minSep = Math.min(minSep, Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z));
  }
}
const st = planes.stats;
check(st.arrivals >= 8 && st.departures >= 8, `in 2 hours: ${st.arrivals} landings and ${st.departures} take-offs`);
check(!offPave, `on the ground the planes stay on the runway, taxiways and apron${offPave ? ' (left it: ' + offPave + ')' : ''}`);
check(!hitB, `taxiing planes keep clear of the terminal, jet bridges, tower and hangars${hitB ? ' (touched ' + hitB + ')' : ''}`);
check(minSep > 60, `planes stay apart (closest ${minSep.toFixed(0)} m)`);
check(st.maxLat < 2.6, `ground turns are gentle (largest sideways acceleration ${st.maxLat.toFixed(2)} m/s^2)`);
check(minClear > 150, `in the air more than 2.5 km from the runway they stay well above the terrain (least ${minClear.toFixed(0)} m, ${clearAt})`);
check(nGlide > 0 && glideErr < 3, `on final they fly the 3 deg glide path (5 km out: off by ${glideErr.toFixed(1)} m)`);
check(touchVs.length && Math.min(...touchVs) > -2.5, `touch-down sink rate ${touchVs.length ? Math.min(...touchVs).toFixed(2) : '-'} m/s (gentle, not a drop)`);
check(!gearLow, `gear is down below 30 m${gearLow ? ' (up at ' + gearLow + ')' : ''}`);
check(worstPitch > -0.02, `on the ground the nose never points down (${(worstPitch * 180 / Math.PI).toFixed(1)} deg)`);
console.log(fail ? `${fail} FAILED` : 'ALL PASS');
process.exit(fail ? 1 : 0);
