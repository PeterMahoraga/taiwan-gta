// Hills test (npm run test-terrain). Headless: Rapier + three.js maths only.
// Heights come from public/data/terrain/dem.bin (tools/fetch-dem.mjs,
// Copernicus GLO-30); the summit list in src/config/terrain.js is only the
// reference to compare against.
//  1. the street-data area (+ margin) stays exactly flat
//  2. each listed summit is roughly at its height and place
//  3. the drawn near mesh and the physics heightfield agree
//  4. the car drives from the flat basin up 象山 without falling through
//  5. a walking character climbs 象山 with the game's controller settings
//  6. ponds swimmable, ditches not; wave normal map varies
//  7. trees: hill forest stays off the streets and inside a triangle budget,
//     street tree and parked scooter models stay small
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { HANDLING } from '../src/config/handling.js';
import { createCar } from '../src/vehicle/carPhysics.js';
import { createFollowGround } from '../src/physics/worldGround.js';
import { Terrain, heightAt, setFlatArea, peakList, setDem } from '../src/terrain.js';
import { TERRAIN } from '../src/config/terrain.js';
import { sedanGeometry } from './car-geom.mjs';
await RAPIER.init();
{ const f = readFileSync(new URL('../public/data/terrain/dem.bin', import.meta.url)); setDem(f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength)); }
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
const net = JSON.parse(readFileSync(new URL('../public/data/network.json', import.meta.url)));
// bounds as StreetNetwork computes them: min/max over all road points
const b = { minX: 1e9, maxX: -1e9, minZ: 1e9, maxZ: -1e9 };
for (const r of net.roads) for (let i = 0; i < r.p.length; i += 2) { b.minX = Math.min(b.minX, r.p[i]); b.maxX = Math.max(b.maxX, r.p[i]); b.minZ = Math.min(b.minZ, r.p[i + 1]); b.maxZ = Math.max(b.maxZ, r.p[i + 1]); }
setFlatArea(b);
// 1
{
  let maxH = 0, n = 0;
  for (let x = b.minX - TERRAIN.flatMargin; x <= b.maxX + TERRAIN.flatMargin; x += 25)
    for (let z = b.minZ - TERRAIN.flatMargin; z <= b.maxZ + TERRAIN.flatMargin; z += 25) {
      if (Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minZ - z, 0, z - b.maxZ)) > TERRAIN.flatMargin) continue; maxH = Math.max(maxH, heightAt(x, z)); n++; }
  check(maxH === 0, `street area + ${TERRAIN.flatMargin} m margin flat: ${n} samples, highest ${maxH.toFixed(3)} m`);
}
// 2
{
  const rows = [];
  let ok = true;
  for (const p of peakList()) {
    let best = 0, bx = 0, bz = 0;
    for (let dx = -500; dx <= 500; dx += 10) for (let dz = -500; dz <= 500; dz += 10) { const h = heightAt(p.x + dx, p.z + dz); if (h > best) { best = h; bx = dx; bz = dz; } }
    rows.push(`${p.name} ${best.toFixed(0)}/${p.h} m`);
    if (Math.abs(best / p.h - 1) > 0.08) ok = false;
  }
  check(ok, 'DEM summits within 8% of the published height (±500 m): ' + rows.join(', '));
}
const xs = peakList().find(p => p.name === '象山');
// 3
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
const ground = createFollowGround(RAPIER, world);
const terrain = new Terrain(new THREE.Scene(), RAPIER, world);
terrain.update(xs.x, xs.z);
world.step();
{
  let maxErr = 0, n = 0;
  for (let i = 0; i < 400; i++) {
    const x = xs.x + (Math.random() - 0.5) * 1600, z = xs.z + (Math.random() - 0.5) * 1600, h = heightAt(x, z);
    if (h < 0.5) continue;
    const hit = world.castRay(new RAPIER.Ray({ x, y: 2000, z }, { x: 0, y: -1, z: 0 }), 4000, true); n++;
    if (hit) maxErr = Math.max(maxErr, Math.abs(2000 - hit.timeOfImpact - h));
  }
  check(n > 100 && maxErr < 0.6, `physics heightfield vs height function: ${n} points on the hill, largest difference ${maxErr.toFixed(2)} m (8 m grid)`);
  const p = terrain.near.geometry.attributes.position; let meshErr = 0;
  for (let k = 0; k < p.count; k += 97) { const h = heightAt(p.getX(k) + terrain.near.position.x, p.getZ(k) + terrain.near.position.z); if (h > 0.05) meshErr = Math.max(meshErr, Math.abs(p.getY(k) - h)); }
  check(meshErr < 1e-3, `drawn mesh vertices on the height function: largest difference ${meshErr.toFixed(4)} m`);
}
// 4. drive up 象山 from 1.2 km west of the summit
{
  const DT = 1 / 60, H = HANDLING.sedan;
  const sx = xs.x - 1200, sz = xs.z;
  const car = createCar(RAPIER, world, sedanGeometry(), H, { x: sx, y: heightAt(sx, sz), z: sz, yaw: Math.PI / 2 });
  let minAbove = Infinity, maxH = 0, t = 0, stuck = 0, lastX = sx, best = 1e9;
  for (let i = 0; i < 60 * 150; i++) {
    const p = car.body.translation(); ground.follow(p.x, p.z); terrain.update(p.x, p.z);
    const q = car.body.rotation(), fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w));
    const want = Math.atan2(xs.x - p.x, xs.z - p.z), have = Math.atan2(fwd.x, fwd.z);
    let e = want - have; while (e > Math.PI) e -= 2 * Math.PI; while (e < -Math.PI) e += 2 * Math.PI;
    const dist = Math.hypot(xs.x - p.x, xs.z - p.z); best = Math.min(best, dist);
    const slow = car.phys.forwardSpeed > 50 / 3.6;
    car.phys.step(DT, { throttle: dist > 25 && !slow ? 1 : 0, brake: dist <= 25 ? 1 : 0, steer: Math.max(-1, Math.min(1, e * 2)), handbrake: false });
    world.step(); t += DT;
    const p2 = car.body.translation(), g = heightAt(p2.x, p2.z);
    minAbove = Math.min(minAbove, p2.y - g); maxH = Math.max(maxH, g);
    if (process.env.DBG && i % 120 === 0) console.log(t.toFixed(0), 'v', (car.phys.forwardSpeed*3.6).toFixed(1), 'gear', car.phys.gear, 'rpm', Math.round(car.phys.rpm), 'h', g.toFixed(0), 'dist', dist.toFixed(0), 'wheels', car.phys.wheels.map(w=>w.contact?1:0).join(''), 'e', e.toFixed(2));
    if (dist < 25 && car.phys.forwardSpeed < 0.5) break;
  }
  const g = heightAt(car.body.translation().x, car.body.translation().z);
  check(maxH > 0.6 * heightAt(xs.x, xs.z) && minAbove > -0.3,
    `car up 象山 off-road (the real top is too steep for a car; the trail is stairs): came within ${best.toFixed(0)} m, reached ${maxH.toFixed(0)} m of ${heightAt(xs.x, xs.z).toFixed(0)} m in ${t.toFixed(0)} s, body never below the ground (lowest ${minAbove.toFixed(2)} m above it)`);
}
// 5. walk up with the game's character controller (src/main.js settings)
{
  const DT = 1 / 60;
  const sx = xs.x + 900, sz = xs.z + 300;
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(sx, heightAt(sx, sz) + 1.1, sz));
  const col = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.34), body);
  const cc = world.createCharacterController(0.02);
  cc.setSlideEnabled(true); cc.setMaxSlopeClimbAngle(45 * Math.PI / 180); cc.setMinSlopeSlideAngle(50 * Math.PI / 180);
  cc.enableAutostep(0.4, 0.25, true); cc.enableSnapToGround(0.45);
  let vy = 0, best = 1e9, maxH = 0, minAbove = Infinity;
  for (let i = 0; i < 60 * 400; i++) {
    const t = body.translation(); terrain.update(t.x, t.z); ground.follow(t.x, t.z);
    const dx = xs.x - t.x, dz = xs.z - t.z, d = Math.hypot(dx, dz); best = Math.min(best, d); if (d < 8) break;
    vy -= 9.81 * DT; const grounded = cc.computedGrounded(); if (grounded && vy < 0) vy = -1.2;
    cc.computeColliderMovement(col, { x: dx / d * 7.2 * DT, y: vy * DT, z: dz / d * 7.2 * DT });
    const mv = cc.computedMovement(); body.setNextKinematicTranslation({ x: t.x + mv.x, y: t.y + mv.y, z: t.z + mv.z });
    world.step();
    if (cc.computedGrounded() && vy < 0) vy = 0;
    const n = body.translation(), g = heightAt(n.x, n.z); maxH = Math.max(maxH, g); minAbove = Math.min(minAbove, n.y - 0.95 - g);
  }
  check(best < 10 && minAbove > -0.3, `walking (sprint 7.2 m/s) up 象山: came within ${best.toFixed(0)} m of the top, highest ground ${maxH.toFixed(0)} m, feet lowest ${minAbove.toFixed(2)} m against the ground`);
}
// 6. water: ponds count as swimming water, thin ditches do not; wave map
{
  const { swimWaterAt, waterMaterial } = await import('../src/waterSurface.js');
  const { decodeChunk } = await import('../src/chunkbin.js');
  const idx = JSON.parse(readFileSync(new URL('../public/data/chunks/index.json', import.meta.url)));
  const bodies = [];
  for (const c of idx.chunks) { const buf = readFileSync(new URL('../public/data/chunks/' + c.file, import.meta.url));
    const d = decodeChunk(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    for (const w of d.water) bodies.push(w.polygon ? { polygon: w.polygon } : { polyline: w.polyline, width: 5 }); }
  const ponds = bodies.filter(b => b.polygon), ditches = bodies.filter(b => b.polyline);
  const centre = p => { let x = 0, z = 0; for (const q of p) { x += q[0]; z += q[1]; } return [x / p.length, z / p.length]; };
  const inPond = ponds.filter(b => { const [x, z] = centre(b.polygon); return swimWaterAt(x, z, bodies); }).length;
  const inDitch = ditches.filter(b => swimWaterAt(b.polyline[0][0], b.polyline[0][1], bodies.filter(x => x.polyline))).length;
  check(inPond >= ponds.length - 1 && inDitch === 0, `swimming: ${inPond}/${ponds.length} pond centres are swim water (a concave pond's centre can be outside), ${inDitch}/${ditches.length} ditches`);
  const m = waterMaterial(), d = m.normalMap.image.data; let lo = 255, hi = 0; for (let i = 0; i < d.length; i += 4) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); }
  check(hi - lo > 60, `wave normal map varies (red channel ${lo}–${hi})`);
}
// 7. trees and scooters
{
  const { hillForest, treeGeometry } = await import('../src/trees.js');
  const { scooterGeometry } = await import('../src/scooter.js');
  const tris = g => (g.index ? g.index.count : g.attributes.position.count) / 3;
  let worst = 0, onStreet = 0, total = 0;
  for (const [x, z] of [[4096, 1536], [-2000, -12000], [0, -14000], [0, 0], [1200, -600]]) {
    const g = hillForest(x, z, heightAt); if (!g) continue;
    let t = 0; const m = new THREE.Matrix4();
    for (const im of g.children) { t += im.count * tris(im.geometry); total += im.count;
      for (let i = 0; i < im.count; i++) { im.getMatrixAt(i, m); if (heightAt(m.elements[12] + g.position.x, m.elements[14] + g.position.z) < 1) onStreet++; } }
    worst = Math.max(worst, t);
  }
  check(onStreet === 0, `hill forest: ${total} trees around 5 places, ${onStreet} on flat city ground`);
  check(worst < 1.3e6, `hill forest triangles at most ${(worst / 1e6).toFixed(2)} M (budget 1.3 M, high quality)`);
  const st = tris(treeGeometry('street')), sc = tris(scooterGeometry());
  // trunks are solid: a ray across the forest stops at a trunk
  const w2 = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), tr = new Terrain(new THREE.Scene(), RAPIER, w2);
  tr.forestOn = true; tr.update(4096, 1536);
  const nearIm = tr.forest && tr.forest.children.find(c => c.userData.kind === 'hill');
  let hits = 0;
  if (nearIm) { const m = new THREE.Matrix4(); w2.step();
    for (let i = 0; i < 20; i++) { nearIm.getMatrixAt(i * 7, m); const e = m.elements;
      const ray = new RAPIER.Ray({ x: e[12] + tr.forest.position.x - 5, y: e[13] + 1.2, z: e[14] + tr.forest.position.z }, { x: 1, y: 0, z: 0 });
      const hit = w2.castRay(ray, 10, true); if (hit && hit.timeOfImpact > 4 && hit.timeOfImpact < 5) hits++; } }
  check(nearIm && tr.trunks.length === nearIm.count && hits >= 15, `tree trunks solid: ${tr.trunks.length} trunk colliders for ${nearIm ? nearIm.count : 0} near trees, ${hits}/20 rays stop at a trunk`);
  check(st <= 400 && sc <= 700, `street tree ${st} triangles (<=400), parked scooter ${sc} (<=700)`);
}
console.log(fail ? `\n${fail} FAIL` : '\nall PASS');
process.exit(fail ? 1 : 0);
