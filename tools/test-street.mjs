// Street furniture test (node tools/test-street.mjs). Numbers only, no
// GPU: it does NOT show the screen. Loads real island tiles around cities
// away from the Taipei spawn and checks that src/streetFurniture.js fills
// them with lamps / street trees / sidewalks / zebra crossings that stay
// off carriageways and out of buildings and excluded areas, refills after
// a teleport, time-slices ordinary rebuilds, and lights up at night.
// r14: also the 下埤頭 alley from Peter's screenshot (nearest lamp/tree/
// sidewalk distances), Songshan airport landside vs airside, tiles that
// arrive after the player, and the Taipei-rect exclude boundary.
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';
import { IslandData, decodeTile } from '../src/islandData.js';
import { HIGHWAY_TYPES } from '../src/chunkbin.js';
import { ISLAND_LOOK } from '../src/config/island.js';
import { StreetFurniture } from '../src/streetFurniture.js';
import { STREET_FURNITURE as SF } from '../src/config/streetFurniture.js';
import { pointInRing, segDist } from '../src/footprintCheck.js';

let fail = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) fail++;
};
// r15 noon wash-out guard: sidewalk colours are LINEAR vertex colours;
// ~0.34-0.62 linear read near-white under the noon sun in screenshots.
// Warm mid-grey pavement sits at ~0.17-0.21 linear albedo.
{
  const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  check('sidewalk top colour not noon-pale (linear lum < 0.24)',
    lum(SF.sidewalk.topColor) < 0.24 && lum(SF.sidewalk.topColor) > 0.1,
    'topColor lum ' + lum(SF.sidewalk.topColor).toFixed(3) + ' (was 0.332)');
  check('island walk band not noon-pale (linear lum < 0.26)',
    lum(ISLAND_LOOK.roadEdge.walkCol) < 0.26 && lum(ISLAND_LOOK.roadEdge.walkCol) > 0.12,
    'walkCol lum ' + lum(ISLAND_LOOK.roadEdge.walkCol).toFixed(3) + ' (was 0.605)');
  check('kerb colours darker than sidewalk tops',
    lum(SF.sidewalk.kerbColor) < lum(SF.sidewalk.topColor) &&
    lum(ISLAND_LOOK.roadEdge.kerbCol) < lum(ISLAND_LOOK.roadEdge.walkCol), '');
}
const proj = (lat, lon) => ({
  x: (lon - 121.53535) * 111320 * Math.cos(25.04216 * Math.PI / 180),
  z: -(lat - 25.04216) * 110574,
});
const CITY_RECT = { minX: -893, maxX: 1125, minZ: -1033, maxZ: 626 };
const inCity = (x, z, m = 0) => x > CITY_RECT.minX - m && x < CITY_RECT.maxX + m &&
  z > CITY_RECT.minZ - m && z < CITY_RECT.maxZ + m;

const root = new URL('../public/data/island/', import.meta.url);
function loadTiles(data, focus) {
  const tx = Math.floor(focus.x / 1024), tz = Math.floor(focus.z / 1024);
  for (let a = tx - 1; a <= tx + 1; a++) for (let b = tz - 1; b <= tz + 1; b++) {
    if (data.tiles.has(data.key(a, b))) continue;
    const url = new URL(`t/${a}/${b}.bin`, root);
    if (!existsSync(url)) continue;
    let buf = readFileSync(url);
    if (buf[0] === 0x1f) buf = gunzipSync(buf);
    data.tiles.set(data.key(a, b),
      decodeTile(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)));
  }
}
function makeStreet(data, opts = {}) {
  const scene = new THREE.Scene();
  const sf = new StreetFurniture(scene, {
    islandData: data,
    groundY: (x, z) => Math.max(data.heightAt(x, z), -0.6),
    exclude: inCity,
    ...opts,
  });
  sf.testScene = scene;
  return sf;
}
const within = (list, f, r) => list.filter(e =>
  Math.hypot(e.x - f.x, e.z - f.z) <= r).length;
const nearest = (list, f) => list.length
  ? Math.min(...list.map(e => Math.hypot(e.x - f.x, e.z - f.z))) : Infinity;

// independent placement check against the raw tile data: no lamp/tree on a
// ground carriageway (bridge decks above a street are allowed), none
// inside a building outline, none in the excluded Taipei rect
function placementCheck(data, sf) {
  const segs = [], buildings = [];
  for (const t of data.tiles.values()) {
    for (const r of t.roads) {
      if (r.flags & 3) continue;                    // bridge / tunnel
      const hw = HIGHWAY_TYPES[r.hw];
      if (['footway', 'path', 'steps', 'cycleway'].includes(hw)) continue;
      const W = ISLAND_LOOK.roadWidth[hw] ?? 4;
      const w = r.lanes ? Math.max(W, Math.min(30, r.lanes * 3.3)) : W;
      for (let k = 2; k < r.pts.length; k += 2)
        segs.push([t.cx + r.pts[k - 2], t.cz + r.pts[k - 1],
          t.cx + r.pts[k], t.cz + r.pts[k + 1], w / 2]);
    }
    for (const b of t.buildings) buildings.push({ pts: b.pts, ox: t.cx, oz: t.cz });
  }
  let onRoad = 0, inBld = 0, inExcl = 0, checked = 0, minClear = 1e9;
  for (const e of [...sf.items.lamps, ...sf.items.trees]) {
    checked++;
    if (inCity(e.x, e.z)) inExcl++;
    for (const [ax, az, bx, bz, half] of segs) {
      if (e.x < Math.min(ax, bx) - 20 || e.x > Math.max(ax, bx) + 20 ||
          e.z < Math.min(az, bz) - 20 || e.z > Math.max(az, bz) + 20) continue;
      const clear = segDist(e.x, e.z, ax, az, bx, bz) - half;
      if (clear < minClear) minClear = clear;
      if (clear < 0.3) { onRoad++; break; }
    }
    for (const b of buildings)
      if (pointInRing(b.pts, e.x - b.ox, e.z - b.oz)) { inBld++; break; }
  }
  return { onRoad, inBld, inExcl, checked, minClear };
}
function drawCalls(sf) {
  let meshes = 0, shadow = 0;
  sf.group.traverse(o => {
    if (o.isMesh && o.visible && (o.count === undefined || o.count > 0)) meshes++;
    if (o.isMesh && o.castShadow) shadow++;
  });
  return { meshes, shadow };
}

const PLACES = [
  ['三重', 25.0619, 121.4879],
  ['台中', 24.1477, 120.6736],
  ['高雄', 22.6273, 120.3014],
];
const built = {};
for (const [name, lat, lon] of PLACES) {
  const focus = { ...proj(lat, lon), y: 0 };
  const data = new IslandData();
  loadTiles(data, focus);
  focus.y = Math.max(data.heightAt(focus.x, focus.z), -0.6);
  const sf = makeStreet(data);
  sf.update(1 / 60, focus, { night: false });
  const s = sf.stats;
  const near = {
    lamps: within(sf.items.lamps, focus, 350),
    trees: within(sf.items.trees, focus, 350),
    crossings: within(sf.items.crossings, focus, 350),
  };
  console.log(`  ${name}: lamps ${s.lamps} (≤350 m: ${near.lamps}), trees ${s.trees} ` +
    `(${near.trees}), crossings ${s.crossings} (${near.crossings}), ` +
    `sidewalk ${s.sidewalkSegs} segs / ${s.sidewalkLen} m, ` +
    `triangles ${s.triangles}, rebuild ${s.rebuildMs} ms (wall, this VM)`);
  check(`${name}: street furniture fills the city`,
    near.lamps >= 90 && near.trees >= 60 && near.crossings >= 6 &&
    s.sidewalkSegs >= 700 && s.sidewalkLen >= 3500,
    `${near.lamps} lamps / ${near.trees} trees / ${near.crossings} crossings within 350 m`);
  const pc = placementCheck(data, sf);
  check(`${name}: nothing on a carriageway, in a building, or excluded`,
    pc.onRoad === 0 && pc.inBld === 0 && pc.inExcl === 0,
    `${pc.checked} items, min carriageway clearance ${pc.minClear.toFixed(2)} m`);
  const dc = drawCalls(sf);
  check(`${name}: draw calls stay tiny (instanced/merged)`,
    dc.meshes <= 7 && s.drawCalls <= 7,
    `${dc.meshes} visible meshes + ${dc.shadow} shadow casters, stats ${s.drawCalls}`);
  check(`${name}: merged sidewalk/marking geometry exists`,
    sf.sidewalkMesh.geometry.attributes.position.count > 3000 &&
    sf.markMesh.geometry.attributes.position.count > 1000,
    `${sf.sidewalkMesh.geometry.attributes.position.count} + ` +
    `${sf.markMesh.geometry.attributes.position.count} verts`);
  // lamps on both sides of main roads, trees staggered: paired lamps exist
  let paired = 0;
  for (const l of sf.items.lamps)
    if (sf.items.lamps.some(o => o !== l &&
        Math.hypot(o.x - l.x, o.z - l.z) < 16)) paired++;
  check(`${name}: main-road lamps come in kerb pairs`, paired >= 40,
    `${paired} lamps with a partner across the road`);
  built[name] = { data, sf, focus };
}

// night: emissive heads + ground pools on, and off again by day
{
  const { sf, focus } = built['台中'];
  for (let i = 0; i < 90; i++) sf.update(1 / 30, focus, { night: true });
  check('night: lamp heads emissive and ground glow on',
    sf.headMat.emissiveIntensity > 1.5 && sf.glowMat.opacity > 0.3 &&
    sf.glow.visible && sf.glow.count === sf.items.lamps.length &&
    sf.stats.night === 1,
    `emissive ${sf.headMat.emissiveIntensity.toFixed(2)}, glow opacity ` +
    `${sf.glowMat.opacity.toFixed(2)}, ${sf.glow.count} pools`);
  for (let i = 0; i < 90; i++) sf.update(1 / 30, focus, { night: false });
  check('day: glow off again',
    sf.headMat.emissiveIntensity === 0 && sf.glowMat.opacity === 0 && !sf.glow.visible);
}

// teleport: one instance, tiles for both cities loaded, fills the new city
// synchronously and leaves nothing behind at the old one
{
  const a = built['三重'], b = built['高雄'];
  const data = new IslandData();
  loadTiles(data, a.focus); loadTiles(data, b.focus);
  const sf = makeStreet(data);
  sf.update(1 / 60, a.focus);
  const before = sf.stats.lamps;
  sf.update(1 / 60, b.focus);                    // >350 m jump
  check('teleport: refills at the new city in one update',
    !sf.stats.pending && within(sf.items.lamps, b.focus, 350) >= 90 &&
    within(sf.items.trees, b.focus, 350) >= 60 &&
    within(sf.items.lamps, a.focus, 350) === 0,
    `三重 ${before} lamps -> 高雄 ${sf.stats.lamps} lamps, ` +
    `${within(sf.items.lamps, b.focus, 350)} within 350 m`);
  // ordinary movement: rebuild is time-sliced, then swaps to the new centre
  const rebuilds = sf.stats.rebuilds;
  let frames = 0;
  while (frames < 600 && sf.stats.rebuilds === rebuilds) {
    sf.update(1 / 60, { x: b.focus.x + 180, z: b.focus.z, y: b.focus.y });
    frames++;
  }
  check('movement: time-sliced rebuild swaps to the new centre',
    sf.stats.rebuilds === rebuilds + 1 && frames >= 1 &&
    Math.abs(sf.centre.x - Math.round(b.focus.x + 180)) <= 1 &&
    within(sf.items.lamps, { x: b.focus.x + 180, z: b.focus.z }, 350) >= 90,
    `${frames} frames to swap, centre ${sf.centre.x},${sf.centre.z}`);
  sf.dispose();
  check('dispose: group removed from the scene', !sf.group.parent);
}

// keepClear (MRT entrance) + exclude: a synthetic station footprint over a
// spot that otherwise gets furniture must stay empty. Also exercises the
// mrt.inStation-style (x,z,poly) signature, which throws on a radius.
{
  const { data, sf, focus } = built['三重'];
  const spot = sf.items.lamps[Math.floor(sf.items.lamps.length / 2)];
  const kc = (x, z, poly) => {
    if (poly !== null && typeof poly === 'object') throw new Error('poly expected');
    if (typeof poly === 'number') throw new Error('radius not accepted');
    return Math.hypot(x - spot.x, z - spot.z) < 26;
  };
  const sf2 = makeStreet(data, { keepClear: kc });
  sf2.update(1 / 60, focus);
  const inside = [...sf2.items.lamps, ...sf2.items.trees]
    .filter(e => Math.hypot(e.x - spot.x, e.z - spot.z) < 24).length;
  check('keepClear: station footprint stays empty (inStation signature)',
    inside === 0 && sf2.stats.lamps > 100,
    `${inside} items within 24 m of the footprint, ${sf2.stats.lamps} lamps elsewhere`);
  sf2.dispose();

  const sf3 = makeStreet(data, { exclude: (x, z) => inCity(x, z) || x > focus.x + 60 });
  sf3.update(1 / 60, focus);
  const leaked = [...sf3.items.lamps, ...sf3.items.trees, ...sf3.items.crossings]
    .filter(e => e.x > focus.x + 60).length;
  check('exclude: nothing placed in the excluded half-plane',
    leaked === 0 && sf3.stats.lamps > 50,
    `${leaked} leaked, ${sf3.stats.lamps} lamps on the allowed side`);
  sf3.dispose();
}

// quality tiers shrink radius and caps
{
  const { sf, focus } = built['高雄'];
  const high = { ...sf.stats };
  sf.setQuality('low');
  check('quality low: smaller radius, fewer items, within caps',
    sf.stats.radius === SF.quality.low.radius &&
    sf.stats.lamps <= SF.quality.low.lamps &&
    sf.stats.trees <= SF.quality.low.trees &&
    sf.stats.lamps < high.lamps,
    `high ${high.lamps} lamps/${high.trees} trees -> low ${sf.stats.lamps}/${sf.stats.trees}`);
  sf.setQuality('high');
  check('quality high again: refills', sf.stats.lamps === high.lamps,
    `${sf.stats.lamps} lamps`);
  void focus;
}

// geometry sanity: merged normals face up, lamp arms reach over the road,
// instance matrices are finite (no NaN placement)
{
  const { data, sf } = built['三重'];
  const upFrac = mesh => {
    const n = mesh.geometry.attributes.normal;
    let up = 0;
    for (let i = 0; i < n.count; i++) if (n.getY(i) > 0.7) up++;
    return up / n.count;
  };
  // sidewalk top is one of three quads per segment (top + two kerb faces)
  check('geometry: sidewalk tops and markings face up',
    upFrac(sf.sidewalkMesh) > 0.3 && upFrac(sf.sidewalkMesh) < 0.4 &&
    upFrac(sf.markMesh) > 0.95,
    `sidewalk ${(upFrac(sf.sidewalkMesh) * 100).toFixed(0)}% up, ` +
    `markings ${(upFrac(sf.markMesh) * 100).toFixed(0)}% up`);
  let finite = true;
  for (const im of [sf.poles, sf.heads, sf.glow, sf.trees]) {
    const a = im.instanceMatrix.array;
    for (let i = 0; i < im.count * 16; i++) if (!Number.isFinite(a[i])) finite = false;
  }
  check('geometry: all instance matrices finite', finite);
  // head of each lamp is closer to a carriageway centreline than its pole
  const segs = [];
  for (const t of data.tiles.values()) for (const r of t.roads) {
    if (r.flags & 3) continue;
    for (let k = 2; k < r.pts.length; k += 2)
      segs.push([t.cx + r.pts[k - 2], t.cz + r.pts[k - 1], t.cx + r.pts[k], t.cz + r.pts[k + 1]]);
  }
  const nearest = (x, z) => {
    let best = 1e9;
    for (const [ax, az, bx, bz] of segs) {
      if (x < Math.min(ax, bx) - 60 || x > Math.max(ax, bx) + 60 ||
          z < Math.min(az, bz) - 60 || z > Math.max(az, bz) + 60) continue;
      best = Math.min(best, segDist(x, z, ax, az, bx, bz));
    }
    return best;
  };
  let toward = 0;
  for (const l of sf.items.lamps)
    if (nearest(l.headX, l.headZ) < nearest(l.x, l.z) - 0.5) toward++;
  check('geometry: lamp arms reach toward the carriageway',
    toward > sf.items.lamps.length * 0.9,
    `${toward}/${sf.items.lamps.length} heads over the road edge`);
}

// ---- r14: 下埤頭 (Peter's screenshot: alley south of Songshan airport,
// no lamp/tree/sidewalk in sight). The player point sits on a service
// road （民權東路三段106巷3弄）; the nearest main road is ~60 m away, so
// alley classes themselves must generate. Exclude uses main.js's current
// rect+10 m wiring.
{
  const f = { x: 1322, z: -2118, y: 0 };
  const data = new IslandData(); loadTiles(data, f);
  const sf = makeStreet(data, { exclude: (x, z) => inCity(x, z, 10) });
  sf.update(1 / 60, f);
  const nl = nearest(sf.items.lamps, f), nt = nearest(sf.items.trees, f);
  const ns = nearest(sf.items.sidewalkPts, f);
  const svc = sf.items.lamps.filter(l => l.hw === 'service').length;
  console.log(`  下埤頭: lamps ${sf.stats.lamps} (nearest ${nl.toFixed(1)} m, ` +
    `${within(sf.items.lamps, f, 60)} within 60 m, ${svc} on service alleys), ` +
    `trees ${sf.stats.trees} (nearest ${nt.toFixed(1)} m), ` +
    `sidewalk nearest ${ns.toFixed(1)} m, capped ` +
    `${sf.stats.capped.lamps}/${sf.stats.capped.trees}, ` +
    `triangles ${sf.stats.triangles}, rebuild ${sf.stats.rebuildMs} ms`);
  check('下埤頭 alley: lamp, tree and sidewalk within 60 m of the player',
    nl <= 30 && nt <= 30 && ns <= 15 &&
    within(sf.items.lamps, f, 60) >= 3 && within(sf.items.trees, f, 60) >= 5,
    `nearest lamp ${nl.toFixed(1)} m, tree ${nt.toFixed(1)} m, sidewalk ${ns.toFixed(1)} m`);
  check('下埤頭 alley: service roads generate lamps', svc >= 50,
    `${svc} service-alley lamps in the set`);
  const pc = placementCheck(data, sf);
  check('下埤頭: nothing on a carriageway, in a building, or excluded',
    pc.onRoad === 0 && pc.inBld === 0 && pc.inExcl === 0,
    `${pc.checked} items, min carriageway clearance ${pc.minClear.toFixed(2)} m`);
  const dc = drawCalls(sf);
  check('下埤頭: draw calls stay tiny', dc.meshes <= 7 && sf.stats.drawCalls <= 7,
    `${dc.meshes} visible meshes + ${dc.shadow} shadow casters`);
  // 敦化北路 itself, east of the alley, from the same set
  const dunhua = { x: 1545, z: -2150 };
  check('敦化北路： lamp and tree close to the carriageway',
    nearest(sf.items.lamps, dunhua) <= 40 && nearest(sf.items.trees, dunhua) <= 40,
    `nearest lamp ${nearest(sf.items.lamps, dunhua).toFixed(1)} m, ` +
    `tree ${nearest(sf.items.trees, dunhua).toFixed(1)} m`);
  sf.dispose();
}

// ---- r14: Songshan airport. Landside roads （民權東路/航站聯外道， airport
// land cover) get furniture; the airside (runway/taxiway/apron) does not.
{
  const f = { x: 2300, z: -2300, y: 0 };   // landside, south of the aprons
  const data = new IslandData(); loadTiles(data, f);
  loadTiles(data, { x: 2600, z: -3030 });
  const sf = makeStreet(data, { exclude: (x, z) => inCity(x, z, 10) });
  sf.update(1 / 60, f);
  const nl = nearest(sf.items.lamps, f), nt = nearest(sf.items.trees, f);
  const ns = nearest(sf.items.sidewalkPts, f);
  console.log(`  機場陸側： lamps ${sf.stats.lamps} (nearest ${nl.toFixed(1)} m), ` +
    `trees ${sf.stats.trees} (nearest ${nt.toFixed(1)} m), ` +
    `sidewalk nearest ${ns.toFixed(1)} m`);
  check('airport landside: lamp, tree and sidewalk within 60 m',
    nl <= 40 && nt <= 40 && ns <= 30,
    `nearest lamp ${nl.toFixed(1)} m, tree ${nt.toFixed(1)} m, sidewalk ${ns.toFixed(1)} m`);
  // independent airside clearance against the raw aero centrelines
  const strips = [];
  for (const t of data.tiles.values()) for (const a of t.aero) {
    if (a.kind !== 0 && a.kind !== 1) continue;
    const half = (a.width > 5 ? a.width : a.kind === 0 ? 45 : 18) / 2;
    for (let k = 2; k < a.pts.length; k += 2)
      strips.push([t.cx + a.pts[k - 2], t.cz + a.pts[k - 1],
        t.cx + a.pts[k], t.cz + a.pts[k + 1], half]);
  }
  const stripClear = e => Math.min(...strips.map(([ax, az, bx, bz, half]) =>
    segDist(e.x, e.z, ax, az, bx, bz) - half));
  const minLamp = Math.min(...sf.items.lamps.map(stripClear));
  const minTree = Math.min(...sf.items.trees.map(stripClear));
  const minSw = Math.min(...sf.items.sidewalkPts.map(stripClear));
  check('airport airside: clearance from runway/taxiway edges',
    minLamp >= SF.airside.lamp - 0.5 && minTree >= SF.airside.tree - 0.5 &&
    minSw >= SF.airside.sidewalk - 0.5,
    `min clearance lamp ${minLamp.toFixed(1)} m, tree ${minTree.toFixed(1)} m, ` +
    `sidewalk ${minSw.toFixed(1)} m`);
  // standing on the runway: nothing planted around the player
  const rw = { x: 2600, z: -3030, y: 0 };
  sf.update(1 / 60, rw);
  check('runway: no lamp/tree/sidewalk within 60 m',
    nearest(sf.items.lamps, rw) > 60 && nearest(sf.items.trees, rw) > 60 &&
    nearest(sf.items.sidewalkPts, rw) > 60,
    `nearest lamp ${nearest(sf.items.lamps, rw).toFixed(0)} m, ` +
    `tree ${nearest(sf.items.trees, rw).toFixed(0)} m, ` +
    `sidewalk ${nearest(sf.items.sidewalkPts, rw).toFixed(0)} m`);
  sf.dispose();
}

// ---- r14: tiles arrive after the player. Teleport into an area with no
// tiles loaded (empty set), then the tiles stream in: furniture must
// appear within about a second, standing still or moving.
{
  const f = { x: 1322, z: -2118, y: 0 };
  const data = new IslandData();
  const sf = makeStreet(data, { exclude: (x, z) => inCity(x, z, 10) });
  sf.update(1 / 60, f);
  check('tiles late: empty set before tiles arrive', sf.stats.lamps === 0,
    `${sf.stats.lamps} lamps with no tiles`);
  loadTiles(data, f);
  let frames = 0;
  while (frames < 600 && sf.stats.lamps < 100) { sf.update(1 / 60, f); frames++; }
  check('tiles late: standing player gets furniture within 1 s of tiles',
    frames <= 60 && nearest(sf.items.lamps, f) <= 30,
    `${frames} frames to ${sf.stats.lamps} lamps, ` +
    `nearest ${nearest(sf.items.lamps, f).toFixed(1)} m`);
  sf.dispose();

  const data2 = new IslandData();
  const sf2 = makeStreet(data2, { exclude: (x, z) => inCity(x, z, 10) });
  sf2.update(1 / 60, f);
  loadTiles(data2, f);
  frames = 0;
  // driving east at 30 m/s while the tiles land
  while (frames < 600 && sf2.stats.lamps < 100) {
    frames++;
    sf2.update(1 / 60, { x: f.x + frames * 0.5, z: f.z, y: 0 });
  }
  check('tiles late: moving player gets furniture too',
    frames <= 300 && sf2.stats.lamps >= 100,
    `${frames} frames at 30 m/s to ${sf2.stats.lamps} lamps`);
  sf2.dispose();

  // non-empty set, then more tiles arrive for the new centre: the sig
  // check must start a (time-sliced) rebuild that swaps in the fuller set
  const data3 = new IslandData();
  const onlyTile = (tx, tz) => {
    const url = new URL(`t/${tx}/${tz}.bin`, root);
    if (!existsSync(url) || data3.tiles.has(data3.key(tx, tz))) return;
    let buf = readFileSync(url);
    if (buf[0] === 0x1f) buf = gunzipSync(buf);
    data3.tiles.set(data3.key(tx, tz),
      decodeTile(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)));
  };
  onlyTile(Math.floor(f.x / 1024), Math.floor(f.z / 1024));
  const sf3 = makeStreet(data3, { exclude: (x, z) => inCity(x, z, 10) });
  sf3.update(1 / 60, f);
  const f2 = { x: 2100, z: -2118, y: 0 };   // 民權東路四段， tiles not loaded yet
  sf3.update(1 / 60, f2);
  const sparse = sf3.stats.lamps;
  loadTiles(data3, f2);
  frames = 0;
  while (frames < 600 && nearest(sf3.items.lamps, f2) > 40) {
    sf3.update(1 / 60, f2); frames++;
  }
  check('tiles late: fuller set swaps in after tiles stream in',
    frames <= 300 && nearest(sf3.items.lamps, f2) <= 40 &&
    sf3.stats.lamps > sparse,
    `${frames} frames, lamps ${sparse} -> ${sf3.stats.lamps}, ` +
    `nearest ${nearest(sf3.items.lamps, f2).toFixed(1)} m`);
  sf3.dispose();

  // driving fast through a dense district must not starve the swap:
  // the pending build finishes even though its centre falls behind
  const data4 = new IslandData();
  for (const x of [1322, 1900, 2500]) loadTiles(data4, { x, z: f.z });
  const sf4 = makeStreet(data4, { exclude: (x, z) => inCity(x, z, 10) });
  sf4.update(1 / 60, f);
  const swaps0 = sf4.stats.rebuilds;
  for (let i = 1; i <= 1200; i++)
    sf4.update(1 / 60, { x: f.x + i * 25 / 60, z: f.z, y: 0 });
  const px = f.x + 500;
  check('driving 25 m/s: rebuilds keep swapping, set covers the player',
    sf4.stats.rebuilds - swaps0 >= 2 &&
    Math.abs(sf4.centre.x - px) <= 400 &&
    nearest(sf4.items.lamps, { x: px, z: f.z }) <= 80,
    `${sf4.stats.rebuilds - swaps0} swaps in 20 s, centre lag ` +
    `${Math.abs(sf4.centre.x - px).toFixed(0)} m, nearest lamp ` +
    `${nearest(sf4.items.lamps, { x: px, z: f.z }).toFixed(1)} m`);
  sf4.dispose();
}

// ---- r14: exclude boundary. With the exclude rect at its exact edge
// (main.js must wire inCityRect(x,z,0), not +10: the +10 margin is a
// 10 m dead band outside the hand-built area where neither system
// dresses the street), furniture fills right up to the edge and none
// leaks inside.
{
  const f = { x: 1145, z: 0, y: 0 };   // 20 m east of the rect edge
  const data = new IslandData(); loadTiles(data, f);
  const sf = makeStreet(data, { exclude: (x, z) => inCity(x, z, 0) });
  sf.update(1 / 60, f);
  const strip = sf.items.lamps.filter(l =>
    l.x >= CITY_RECT.maxX && l.x <= CITY_RECT.maxX + 60).length;
  const leaked = [...sf.items.lamps, ...sf.items.trees]
    .filter(e => inCity(e.x, e.z, 0)).length;
  console.log(`  exclude東緣外： lamps ${sf.stats.lamps} ` +
    `(nearest ${nearest(sf.items.lamps, f).toFixed(1)} m, ${strip} in the ` +
    `60 m strip outside the edge), trees ${sf.stats.trees} ` +
    `(nearest ${nearest(sf.items.trees, f).toFixed(1)} m)`);
  check('exclude boundary: no dead band outside the rect, nothing inside',
    nearest(sf.items.lamps, f) <= 60 && nearest(sf.items.trees, f) <= 60 &&
    nearest(sf.items.sidewalkPts, f) <= 60 && strip >= 3 && leaked === 0,
    `${strip} lamps in the outside strip, ${leaked} leaked inside`);
  sf.dispose();
}

for (const { sf } of Object.values(built)) sf.dispose();
console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
