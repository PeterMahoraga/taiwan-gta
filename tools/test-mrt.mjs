// node tools/test-mrt.mjs : the island MRT network (src/mrtline.js) runs its trains
import { readFileSync } from 'node:fs';
import { MrtNetwork } from '../src/mrtline.js';
import { MRT } from '../src/config/mrt.js';
const data = JSON.parse(readFileSync('public/data/mrt.json', 'utf8'));
const net = new MrtNetwork(data, () => 0);
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
ok(net.lines.length >= 15, 'lines ' + net.lines.length);
const nst = net.lines.reduce((a, L) => a + L.stations.length, 0);
ok(nst >= 280, 'stations ' + nst);
ok(net.trains.length >= 60, 'trains ' + net.trains.length);
// every train calls at stations in both directions within an hour
const visits = new Map(); const ends = new Map();
for (let t = 0; t < 3600; t += 0.25) {
  net.update(0.25);
  for (const tr of net.trains) {
    if (tr.at && tr.wait > (tr.at.end ? MRT.endDwell : MRT.dwell) - 0.3) visits.set(tr.id, (visits.get(tr.id) || 0) + 1);
    if (tr.at && tr.at.end) ends.set(tr.id, true);
  }
}
const lazy = net.trains.filter(tr => !(visits.get(tr.id) > 3));
ok(lazy.length === 0, 'every train stops at stations in an hour' + (lazy.length ? ': not ' + lazy.map(t => t.id).join(',') : ''));
ok(net.trains.every(tr => ends.get(tr.id)), 'every train reaches a terminus and turns back');
// speeds within limits, cars stay on the line
let maxV = 0, bad = 0;
for (const L of net.lines) for (const tr of L.trains) { maxV = Math.max(maxV, tr.speed); const c = L.carPoses(tr); for (let k = 1; k < c.length; k++) { const d = Math.hypot(c[k].x - c[k - 1].x, c[k].z - c[k - 1].z); if (d > L.carLen * 1.3 || d < L.carLen * 0.6) bad++; } }
ok(maxV <= MRT.vmax + 1e-6, 'top speed ' + maxV.toFixed(1) + ' m/s');
ok(bad === 0, 'car spacing along curves (' + bad + ' off)');
// a station of each kind on the Taipei lines
const kinds = new Set(); const R = net.lines.find(L => L.id === 'BR'); for (const st of R.stations) kinds.add(R.stationPose(st).kind);
ok(kinds.has('elevated'), 'Wenhu line has elevated stations: ' + [...kinds].join(','));
const BL = net.lines.find(L => L.id === 'BL'); const ug = BL.stations.filter(st => BL.stationPose(st).kind === 'underground').length;
ok(ug >= 15, 'Bannan line stations underground: ' + ug + '/' + BL.stations.length);
console.log(fail ? 'SOME FAILED' : 'ALL PASS'); process.exit(fail ? 1 : 0);
