// Reads the Kenney sedan's wheel and body boxes straight from sedan.glb's
// JSON (node can't decode the Draco meshes, but the accessor min/max are
// plain JSON), scales them like src/playercar.js and returns the same
// physics geometry main.js uses (carGeometry).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { KENNEY_SCALE, KENNEY_WIDTH, WHEELS, carGeometry } from '../src/playercar.js';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export function sedanGeometry() {
  const b = readFileSync(join(root, 'public/models/kenney-car-kit/Models/GLB format/sedan.glb'));
  const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString());
  const sc = [KENNEY_SCALE * KENNEY_WIDTH, KENNEY_SCALE, KENNEY_SCALE];
  const box = n => { const o = j.nodes.find(x => x.name === n), acc = j.meshes[o.mesh].primitives.map(p => j.accessors[p.attributes.POSITION]);
    const t = o.translation || [0, 0, 0];
    return { min: [0, 1, 2].map(k => (Math.min(...acc.map(a => a.min[k])) + t[k]) * sc[k]),
      max: [0, 1, 2].map(k => (Math.max(...acc.map(a => a.max[k])) + t[k]) * sc[k]) }; };
  return carGeometry({ wheels: WHEELS.map(box), body: box('body') });
}
