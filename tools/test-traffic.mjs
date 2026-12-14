// Traffic on the elevated roads (src/traffic.js): the traffic graph takes in
// 市民大道高架, 建國高架, 新生高架 and their ramps on the deck heights from
// src/elevated.js. Checks that cars get up the ramps, drive on the decks at
// the height of the deck collider, and come down again.
// Run: node tools/test-traffic.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { StreetNetwork, setNetwork } from '../src/streets.js';
import { buildElevated } from '../src/elevated.js';
import { Traffic } from '../src/traffic.js';
const ctx = new Proxy({}, { get: (t, k) => k in t ? t[k] : (k === 'measureText' ? () => ({ width: 10 }) :
  k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
  set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
console.warn = () => {};
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const net = new StreetNetwork(JSON.parse(readFileSync(join(root, 'public/data/network.json'), 'utf8')));
setNetwork(net);
await RAPIER.init();
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
const scene = new THREE.Scene();
const el = buildElevated(scene, net);
net.deckLanes = el.lanes;
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
for (const c of el.colliders) world.createCollider(RAPIER.ColliderDesc.trimesh(c.trimesh.vertices, c.trimesh.indices));
world.step();
const traffic = new Traffic(scene, 14, { x: 0, z: 0 }, { deckCars: 8 });
const deckEdges = traffic.deckEdges;
check(deckEdges.length > 20, `${deckEdges.length} traffic edges up on the elevated roads`);
const signalsUp = traffic.graph.nodes.filter(n => n.signal && n.y > 0.5).length;
check(signalsUp === 0, `no traffic signals on a deck (${signalsUp})`);
// the deck graph reaches the ground and back: from a deck edge, walk forward
const { nodes } = traffic.graph;
function reach(e0, dir0, wantGround){
  const seen = new Set(), q = [[e0, dir0]];
  while (q.length){ const [e, dir] = q.shift(); const k = e.id + ':' + dir; if (seen.has(k)) continue; seen.add(k);
    if (wantGround ? !e.ys : !!e.ys) return true;
    const n = nodes[dir > 0 ? e.b : e.a];
    // the street data stops here (an elevated road running out of the extract;
    // traffic is taken off there and comes back elsewhere): counts as a way out
    if (wantGround && !n.out.some(o => o.e !== e) && !/_link$/.test(e.road.highway)) return true;
    for (const o of n.out) if (!o.e.deadRamp || n.out.every(p => p.e === e || p.e.deadRamp)) q.push([o.e, o.dir]); }
  return false;
}
const stuck = deckEdges.filter(e => !reach(e, 1, true));
if (process.env.V) for (const e of stuck){ const n = nodes[e.b]; console.log('  no way down', e.road.name, e.road.highway, e.oneway ? '' : 'two-way', 'end', n.x.toFixed(0), n.z.toFixed(0), 'outs', n.out.map(o => o.e.road.name + (o.e.deadRamp ? '(dead)' : '')).join(',')); }
const down = deckEdges.length - stuck.length;
check(stuck.every(e => e.deadRamp), `${down}/${deckEdges.length} deck edges lead back down to a street or out of the map data; the rest are ramps that end in the data, which traffic avoids (${stuck.length})`);
const groundToDeck = traffic.graph.edges.filter(e => !e.ys && e.road.highway.endsWith('_link') && reach(e, 1, false)).length;
check(groundToDeck > 3, `${groundToDeck} ground ramp pieces lead up onto a deck`);
// drive 10 minutes; respawns go to the far side of (0,0)
const ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
let samples = 0, bad = 0, worst = 0, upCars = new Set(), climbed = new Set(), descended = new Set();
const lastUp = new Map(); let moving = 0, total = 0;
const player = new THREE.Vector3(0, 0, 0);
for (let t = 0; t < 600; t += 0.1){
  traffic.update(0.1, player);
  for (const c of traffic.cars){
    if (c.dead) continue; total++; if (c.speed > 1) moving++;
    const up = (c.y || 0) > 3;
    const was = lastUp.get(c);
    if (was === false && up) climbed.add(c); if (was === true && !up) descended.add(c);
    lastUp.set(c, up);
    if (!up) continue; upCars.add(c);
    const p = c.v.group.position; ray.origin = { x: p.x, y: p.y + 2.5, z: p.z };
    const h = world.castRay(ray, 6, true);
    samples++; const d = h ? Math.abs(p.y + 2.5 - h.timeOfImpact - p.y) : 9;
    worst = Math.max(worst, d); if (d > 0.6){ bad++; if (process.env.V && bad % 50 === 1) console.log('  off', c.edge.road.name, p.x.toFixed(1), p.z.toFixed(1), 'car y', p.y.toFixed(2), 'deck', h ? (p.y + 2.5 - h.timeOfImpact).toFixed(2) : 'none'); }
  }
}
check(upCars.size >= 6, `${upCars.size} cars drove on the elevated roads`);
check(climbed.size >= 2 && descended.size >= 2, `${climbed.size} cars drove up a ramp onto a deck, ${descended.size} came down`);
check(samples > 1000 && bad / samples < 0.03, `cars on a deck sit on the deck surface: ${samples} samples, ${bad} off by >0.6 m (worst ${worst.toFixed(2)} m)`);
check(moving / total > 0.5, `cars keep moving (${(100 * moving / total).toFixed(0)}% of samples above 1 m/s)`);
process.exit(fail ? 1 : 0);
