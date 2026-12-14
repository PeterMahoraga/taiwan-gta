// Headless smoke test (npm run smoke): builds the static base and every chunk
// at near/mid LOD with the real OSM data, the way the browser does, and
// reports mesh / triangle / draw-call counts. Catches geometry exceptions
// (triangulation, merges) without a GPU. It does NOT show what the screen
// looks like — screenshots are still needed for that.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as THREE from 'three';
import { StreetNetwork, setNetwork, curbSpots, sidewalkLines } from '../src/streets.js';
import { buildBase, CityStreamer } from '../src/city.js';
import { Traffic } from '../src/traffic.js';

// procedural textures draw on a canvas: give them a no-op 2D context
const ctx = new Proxy({}, { get: (t, k) => k in t ? t[k] : (k === 'measureText' ? () => ({ width: 10 }) :
  k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
  set: (t, k, v) => { t[k] = v; return true; } });
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
globalThis.fetch = async url => {
  const buf = readFileSync(join(root, 'public', String(url)));
  return { ok: true, json: async () => JSON.parse(buf.toString('utf8')),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
};
const net = new StreetNetwork(JSON.parse(readFileSync(join(root, 'public/data/network.json'), 'utf8')));
setNetwork(net);
let fail = 0;
const warn = console.warn; let warnings = 0;
console.warn = (...a) => { warnings++; if (warnings < 6) warn('  warn:', ...a); };
const scene = new THREE.Scene();
const base = buildBase(scene);
console.log('base: meshes', scene.children.length, 'bridges', base.stats.bridges, 'colliders', base.colliders.length);
const st = new CityStreamer(scene, {});
await st.loadIndex();
const count = g => { let calls = 0, tris = 0, inst = 0;
  g.traverse(o => { if (!o.isMesh && !o.isPoints) return;
    const geo = o.geometry; const groups = Array.isArray(o.material) ? Math.max(1, geo.groups.length) : 1;
    calls += groups; const n = geo.index ? geo.index.count : geo.attributes.position.count;
    tris += n / 3 * (o.isInstancedMesh ? o.count : 1); if (o.isInstancedMesh) inst += o.count; });
  return { calls, tris: Math.round(tris), inst }; };
for (const lod of [0, 1]) {
  let calls = 0, tris = 0, inst = 0, colliders = 0, n = 0;
  for (const c of st.index.chunks) {
    try {
      const e = await st.buildChunk(c, lod, lod === 0);
      const k = count(e.group); calls += k.calls; tris += k.tris; inst += k.inst;
      colliders += e.colliders.length; n++;
    } catch (err) { fail++; console.log('FAIL chunk', c.file, 'lod', lod, err.message); }
  }
  console.log(`lod ${lod}: ${n} chunks, avg draw calls ${(calls / n).toFixed(1)}, max tris/chunk avg ${Math.round(tris / n)}, props ${inst}, colliders ${colliders}`);
}
{ // street furniture density per 100 m of street that has a sidewalk
  let len = 0;
  for (const r of net.roads) if (r.sw > 0 && !r.bridge) for (let i = 1; i < r.pts.length; i++)
    len += Math.hypot(r.pts[i][0] - r.pts[i-1][0], r.pts[i][1] - r.pts[i-1][1]);
  const k = st.propKinds || {};
  const per = v => (100 * (v || 0) / len).toFixed(2);
  console.log(`street furniture per 100 m (${(len/1000).toFixed(1)} km of sidewalked street):`,
    Object.keys(k).map(n => `${n} ${per(k[n])}`).join(', '));
  console.log('road-marking triangles', st.markTris || 0);
  for (const n of ['trees', 'lamps', 'bins', 'boxes', 'busPoles', 'scooters'])
    if (!(k[n] > 0)) { fail++; console.log('FAIL no', n); }
  if (!(st.markTris > 0)) { fail++; console.log('FAIL no road markings'); }
}
const tr = new Traffic(scene, 14, { x: 7, z: 7 });
console.log('traffic: edges', tr.graph.edges.length, 'signal heads', tr.lights.count);
const spots = curbSpots(7, 7, 220, 16), lines = sidewalkLines(0, 10, 260);
console.log('parking spots', spots.length, 'sidewalk lines', lines.length);
for (const [x, z] of [[7, 7], [14, 12.8]]) console.log(`(${x},${z}) on carriageway:`, net.roadAt(x, z)?.name ?? 'no');
console.log('warnings', warnings);
if (!spots.length || !lines.length) fail++;
console.log(fail ? `${fail} FAIL` : 'all PASS');
process.exit(fail ? 1 : 0);
