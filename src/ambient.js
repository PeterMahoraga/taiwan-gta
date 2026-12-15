import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { trafficCar, MIX, isScooter } from './traffic.js';
import { buildCharacter, NPC_STYLES } from './character.js';
import { HIGHWAY_TYPES } from './chunkbin.js';
import { ISLAND_LOOK } from './config/island.js';
import { AMBIENT } from './config/ambient.js';

// Ambient population for the whole island: traffic, pedestrians and kerbside
// parking that follow the player, built only from the island tiles already
// loaded in islandData (never fetches). Outside the Taipei data area the
// island used to be empty of people and cars; this fills the streets around
// the focus (spawn ~22-165 m out, recycle past ~260 m) wherever the player
// goes, and stays out of opts.exclude(x,z) (the Taipei data rect, which has
// its own traffic/NPCs in src/traffic.js and src/main.js).
//
// The road graph is rebuilt (throttled) from loaded tiles around the focus:
// OSM ways are split at vertices shared with another road, so junctions are
// edge ends; cars pick a connected edge at each end through a spatial index
// of edge ends (no U-turns at junctions, dead ends recycle elsewhere).
// Bridges run on their stored deck heights, tunnels are skipped, scooters
// keep to the kerb and off motorways. Major junctions get simple instanced
// signal poles with the same phase timing as the Taipei traffic; minor
// junctions use priority/yield slowdowns. Pedestrians walk the road edge
// (about 1.25 m outside the carriageway, the island's stand-in for a
// pavement), occasionally cross, and flee a fast player vehicle.
//
// Interface (mirrors Traffic / main.js NPCs so combat and the vehicle
// candidate logic can read these the same way):
//   new AmbientPopulation(scene, { islandData, heightAt, groundY,
//     exclude(x,z), quality, random })
//   update(dt, focus {x,y,z}, { playerInVehicle, playerSpeed, heading })
//   cars   [{ v:{group,length,width}, type, speed, x,z,y, hx,hz, dead, gone,
//             hp, panic, deadT, pop }]
//   npcs   [{ c:{group,animate,setState}, dead, hp, flee, dir, x,z,y, gone }]
//   parked [{ v:{group,length,width}, kind:'car'|'scooter', type,
//             x,z,y,yaw, hp, burnt, gone }]
//   take(car, focus)       -> old visual (with .type), replacement spawns away
//   takeParked(p, focus)   -> old visual (with .type), replacement spawns away
//   useModels()            swap in Kenney bodies once loadTrafficModels() ran
//   setQuality('low'|'medium'|'high')
//   stats { cars, npcs, parked, segments, active, ... }
//   dispose()
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const CAR_HW = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary',
  'residential', 'unclassified', 'service', 'living_street', 'other']);
const PED_PATH_HW = new Set(['pedestrian', 'footway', 'cycleway', 'path']);
const BIG = new Set(['bus', 'truck', 'fire', 'garbage', 'flatbed']);
const RANK = ISLAND_LOOK.roadRank;

// A traffic scooter visual is ~126 small meshes (chain links, tread blocks);
// merged by material it is ~15, which bounds draw calls for 26 ambient
// vehicles. Wheels, steering and the rider stay separate nodes, so a scooter
// taken by the player still rolls/steers and the rider can get off.
function mergeByMaterial(meshes, inv) {
  const bySig = new Map();
  for (const m of meshes) {
    const mt = m.material;
    const sig = [mt.color?.getHex(), mt.emissive?.getHex(), mt.roughness,
      mt.metalness, mt.transparent, mt.opacity, mt.vertexColors].join('|');
    if (!bySig.has(sig)) bySig.set(sig, { mat: mt, geos: [] });
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    bySig.get(sig).geos.push(g);
    m.geometry.dispose();
  }
  const out = [];
  for (const { mat, geos } of bySig.values()) {
    const mesh = new THREE.Mesh(geos.length > 1 ? mergeGeometries(geos, false) : geos[0], mat);
    mesh.castShadow = mat.roughness >= 0.25 && !(mat.emissive && mat.emissive.getHex());
    mesh.receiveShadow = false;
    out.push(mesh);
  }
  return out;
}
function mergeScooter(v) {
  const root = v.group;
  root.updateMatrixWorld(true);
  const keep = new Set([...(v.wheels || []), v.steering].filter(Boolean));
  const underKeep = o => { for (let p = o; p; p = p.parent) if (keep.has(p)) return true; return false; };
  const statics = [];
  root.traverse(o => { if (o.isMesh && o !== v.rider && !underKeep(o)) statics.push(o); });
  for (const m of statics) m.parent.remove(m);
  for (const m of mergeByMaterial(statics, new THREE.Matrix4())) root.add(m);
  for (const g of keep) {
    const meshes = [];
    g.traverse(o => { if (o.isMesh) meshes.push(o); });
    if (meshes.length < 2) continue;
    g.updateMatrixWorld(true);
    const inv = g.matrixWorld.clone().invert();
    for (const m of meshes) m.parent.remove(m);
    for (const m of mergeByMaterial(meshes, inv)) { m.castShadow = false; g.add(m); }
  }
  return v;
}
function disposeVisual(v) {
  if (!v) return;
  if (v.group.parent) v.group.parent.remove(v.group);
  v.group.traverse(o => { if (o.isMesh && !o.userData.shared && !o.userData.isHole) o.geometry.dispose(); });
}

export class AmbientPopulation {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.data = opts.islandData || null;
    this.exclude = opts.exclude || (() => false);
    this.random = opts.random || Math.random;
    this.wreckTime = opts.wreckTime || AMBIENT.wreckTime;
    const ground = opts.groundY || opts.heightAt ||
      (this.data && this.data.heightAt ? (x, z) => this.data.heightAt(x, z) : () => 0);
    this.groundY = (x, z) => { const y = ground(x, z); return Number.isFinite(y) ? Math.max(y, -0.6) : 0; };
    // building raster check, only where the tile's raster already exists
    // (building it here would hitch a frame; terrain/island build it anyway)
    this.coverAt = (x, z) => {
      if (!this.data || !this.data.coverAt) return null;
      const t = this.data.tiles && this.data.key &&
        this.data.tiles.get(this.data.key(Math.floor(x / 1024), Math.floor(z / 1024)));
      if (t && !t.cover) return null;
      return this.data.coverAt(x, z);
    };
    this.quality = AMBIENT.quality[opts.quality] ? opts.quality : 'high';
    this.caps = AMBIENT.quality[this.quality];
    this.edges = []; this.carEdges = []; this.npcEdges = []; this.parkEdges = [];
    this.endGrid = new Map(); this.edgeGrid = new Map();
    this.indexAt = null; this.tileSig = null; this.checkT = 0; this.urban = 0;
    this.streetLen = 0; this.pathLen = 0; this.buildingsNear = 0;
    this.edgeCache = new Map(); this._edgeSet = new Set();
    this.targets = { cars: 0, npcs: 0, parked: 0 };
    this.phase = 0; this.phaseT = 0; this.signals = null; this.signalNodes = new Map();
    this.lastFocus = null; this.fill = true; this.fillT = 0; this.visT = 0;
    this.visualCache = new Map(); this.parkedCache = new Map();
    this.stats = { cars: 0, npcs: 0, parked: 0, segments: 0, active: 0,
      junctions: 0, signals: 0, urban: 0, targetCars: 0, targetNpcs: 0, targetParked: 0 };
    // pooled entities: visuals are built once and reused; a slot beyond the
    // current target / quality cap is gone (hidden, skipped by combat)
    this.cars = AMBIENT.carTypes.map((type, i) => {
      const car = { id: i, v: this.getVisual(type), type, edge: null, dir: 1, s: 0,
        speed: 0, cruise: 8, speedFactor: 0.85 + this.random() * 0.25, lane: 0,
        off: 0, x: 0, z: 0, y: -1000, hx: 1, hz: 0, vhx: 1, vhz: 0, hp: 100,
        panic: 0, dead: false, deadT: 0, pop: null, gone: true, next: null,
        yieldT: 0, stuckT: 0, horiz: true, retryT: 0 };
      car.v.group.visible = false;
      car.v.group.userData.owner = { kind: 'traffic', ref: car };
      if (scene && scene.add) scene.add(car.v.group);
      return car;
    });
    this.npcs = Array.from({ length: AMBIENT.quality.high.npcs }, (_, i) => {
      const c = buildCharacter(NPC_STYLES[i % NPC_STYLES.length]);
      // merge the rigid headgear and hands by material (~18 -> ~14 meshes);
      // the animated groups themselves are untouched
      c.group.updateMatrixWorld(true);
      for (const part of [c.parts.neck, c.parts.armL.el, c.parts.armR.el]) {
        const meshes = [];
        part.traverse(o => { if (o.isMesh) meshes.push(o); });
        if (meshes.length < 2) continue;
        part.updateMatrixWorld(true);
        const inv = part.matrixWorld.clone().invert();
        for (const m of meshes) m.parent.remove(m);
        for (const m of mergeByMaterial(meshes, inv)) part.add(m);
      }
      // a blob shadow (pelvis/chest/head) instead of 13 shadow casters each
      c.group.traverse(o => { if (o.isMesh) o.castShadow = false; });
      for (const part of [c.parts.hips, c.parts.torso, c.parts.neck]) {
        const m = part.children.find(o => o.isMesh); if (m) m.castShadow = true;
      }
      const n = { id: i, c, edge: null, dir: 1, s: 0, off: 0, cross: null,
        speed: 1.05 + (i % 4) * 0.18, flee: 0, hp: 100, dead: false, deadT: 0,
        gone: true, x: 0, z: 0, y: -1000, hx: 1, hz: 0, checkT: this.random(), retryT: 0,
        crossT: 35 + this.random() * 55 };
      c.group.visible = false;
      c.group.position.y = -1000;
      c.group.userData.owner = { kind: 'npc', ref: n };
      if (scene && scene.add) scene.add(c.group);
      return n;
    });
    this.parked = AMBIENT.parkedTypes.map((type, i) => {
      const p = { id: i, v: this.getVisual(type, true), type,
        kind: isScooter(type) ? 'scooter' : 'car', edge: null, s: 0, dir: 1,
        x: 0, z: 0, y: -1000, yaw: 0, hp: undefined, burnt: false, burntT: 0, gone: true, retryT: 0 };
      p.v.group.visible = false;
      p.v.group.userData.owner = { kind: 'parked', ref: p };
      if (scene && scene.add) scene.add(p.v.group);
      return p;
    });
  }

  randomKind() { return MIX[Math.floor(this.random() * MIX.length)]; }

  // ---- visuals -------------------------------------------------------------
  getVisual(type, parked = false) {
    const cache = parked ? this.parkedCache : this.visualCache;
    const list = cache.get(type);
    if (list && list.length) return list.pop();
    const color = type === 'taxi' ? 0xf2c618
      : AMBIENT.colors[Math.floor(this.random() * AMBIENT.colors.length)];
    const v = trafficCar(color, type, Math.floor(this.random() * 997));
    v.type = type;
    if (!v.width) v.width = type === 'bus' ? 2.5 : 1.85;
    if (isScooter(type)) {
      if (parked && v.rider) {   // a parked scooter has no rider sitting on it
        if (v.rider.parent) v.rider.parent.remove(v.rider);
        v.rider.geometry.dispose(); v.rider = null;
      }
      mergeScooter(v);
    }
    v.group.visible = true;
    v.group.rotation.set(0, 0, 0);
    return v;
  }
  retireVisual(v, type, parked = false) {
    if (!v) return;
    if (v.group.parent) v.group.parent.remove(v.group);
    v.group.userData.owner = null;
    v.group.visible = false;
    const cache = parked ? this.parkedCache : this.visualCache;
    const list = cache.get(type) || [];
    if (list.length < 2 && !v.kenney) { list.push(v); cache.set(type, list); }
    else disposeVisual(v);
  }
  // once the Kenney models load: every live car/parked car gets its model body
  useModels() {
    for (const car of this.cars) {
      if (isScooter(car.type) || car.type === 'bus' || car.v.kenney) continue;
      const old = car.v;
      car.v = this.getVisual(car.type);
      car.v.group.userData.owner = { kind: 'traffic', ref: car };
      car.v.group.visible = !car.gone;
      if (this.scene && this.scene.add) this.scene.add(car.v.group);
      disposeVisual(old);
      if (!car.gone && car.edge) this.placeCar(car, 0);
    }
    for (const p of this.parked) {
      if (isScooter(p.type) || p.v.kenney) continue;
      const old = p.v;
      p.v = this.getVisual(p.type, true);
      p.v.group.userData.owner = { kind: 'parked', ref: p };
      p.v.group.position.copy(old.group.position);
      p.v.group.rotation.y = p.yaw;
      p.v.group.visible = !p.gone;
      if (this.scene && this.scene.add) this.scene.add(p.v.group);
      disposeVisual(old);
    }
    // cached procedural bodies are stale now
    for (const cache of [this.visualCache, this.parkedCache]) {
      for (const list of cache.values()) for (const v of list) disposeVisual(v);
      cache.clear();
    }
  }
  setQuality(q) {
    if (!AMBIENT.quality[q]) return;
    this.quality = q;
    this.caps = AMBIENT.quality[q];
    this.applyTargets(this.lastFocus);
  }
  dispose() {
    for (const car of this.cars) disposeVisual(car.v);
    for (const p of this.parked) disposeVisual(p.v);
    for (const n of this.npcs) {
      if (n.c.group.parent) n.c.group.parent.remove(n.c.group);
      n.c.group.traverse(o => { if (o.isMesh) o.geometry.dispose(); });
    }
    for (const cache of [this.visualCache, this.parkedCache])
      for (const list of cache.values()) for (const v of list) disposeVisual(v);
    this.clearSignals();
    this.cars = []; this.npcs = []; this.parked = []; this.edges = [];
  }

  // ---- road graph from loaded tiles -----------------------------------------
  tilesNear(focus) {
    if (!this.data || !this.data.tiles) return [];
    const R = AMBIENT.indexRadius, out = [];
    for (const t of this.data.tiles.values()) {
      if (!t || !t.roads) continue;
      const dx = Math.max(t.tx * 1024 - focus.x, 0, focus.x - (t.tx + 1) * 1024);
      const dz = Math.max(t.tz * 1024 - focus.z, 0, focus.z - (t.tz + 1) * 1024);
      if (dx * dx + dz * dz <= R * R) out.push(t);
    }
    return out;
  }
  rebuild(focus) {
    const tiles = this.tilesNear(focus);
    this.tileSig = tiles.map(t => t.tx + ',' + t.tz).sort().join(';');
    this.indexAt = { x: focus.x, z: focus.z };
    // collect candidate ways (absolute points, deck heights per point)
    const ways = [];
    for (const t of tiles) for (const r of t.roads) {
      if (r.flags & 2) continue;                       // tunnel: never spawn/drive
      const hw = HIGHWAY_TYPES[r.hw];
      const car = CAR_HW.has(hw), ped = car || PED_PATH_HW.has(hw);
      if (!ped) continue;
      const n = r.pts.length / 2;
      if (n < 2) continue;
      let x0 = 1e18, x1 = -1e18, z0 = 1e18, z1 = -1e18;
      for (let k = 0; k < n; k++) {
        const x = r.pts[k * 2] + t.cx, z = r.pts[k * 2 + 1] + t.cz;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      const dx = Math.max(x0 - focus.x, 0, focus.x - x1);
      const dz = Math.max(z0 - focus.z, 0, focus.z - z1);
      if (dx * dx + dz * dz > (AMBIENT.indexRadius + 80) ** 2) continue;
      const pts = new Float32Array(n * 2);
      for (let k = 0; k < n * 2; k++) pts[k] = r.pts[k] + (k % 2 ? t.cz : t.cx);
      const W = ISLAND_LOOK.roadWidth[hw] ?? 4;
      ways.push({ hw, car, flags: r.flags, layer: r.layer || 0, lanes: r.lanes || 0,
        name: r.name || '', pts, deck: (r.flags & 1) && r.deck ? r.deck : null,
        bridge: !!(r.flags & 1), oneway: !!(r.flags & 4), link: !!(r.flags & 8),
        w: r.lanes ? Math.max(W, Math.min(30, r.lanes * 3.3)) : W,
        rank: RANK[hw] ?? 0 });
    }
    // vertices shared by 2+ ways are junctions: split ways there
    const layerKey = w => (w.bridge || w.layer > 0) ? 'b' + Math.max(1, w.layer) : 'g';
    const vkey = (w, x, z) => Math.round(x * 2) + ',' + Math.round(z * 2) + ',' + layerKey(w);
    const use = new Map();
    for (const w of ways) {
      const seen = new Set();
      for (let k = 0; k < w.pts.length; k += 2) seen.add(vkey(w, w.pts[k], w.pts[k + 1]));
      for (const k of seen) use.set(k, (use.get(k) || 0) + 1);
    }
    const edges = [], newCache = new Map();
    for (const w of ways) {
      const n = w.pts.length / 2;
      let start = 0;
      for (let i = 1; i < n; i++) {
        const last = i === n - 1;
        if (!last && (use.get(vkey(w, w.pts[i * 2], w.pts[i * 2 + 1])) || 0) < 2) continue;
        // reuse the identical edge object from the last rebuild where
        // possible, so live cars/NPCs on it need no remapping
        const key = [w.hw, w.flags, w.layer,
          Math.round(w.pts[start * 2] * 2), Math.round(w.pts[start * 2 + 1] * 2),
          Math.round(w.pts[i * 2] * 2), Math.round(w.pts[i * 2 + 1] * 2)].join('|');
        let e = this.edgeCache.get(key);
        if (!e) e = this.makeEdge(w, start, i, edges.length);
        if (e && !newCache.has(key)) { e.id = edges.length; edges.push(e); newCache.set(key, e); }
        start = i;
      }
    }
    this.edges = edges;
    this.edgeCache = newCache;
    this._edgeSet = new Set(edges);
    // spatial index of edge ends (junction connections) + edge samples (remap)
    this.endGrid = new Map(); this.edgeGrid = new Map();
    const push = (map, x, z, v, cell) => {
      const k = Math.floor(x / cell) + ',' + Math.floor(z / cell);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(v);
    };
    for (const e of edges) {
      push(this.endGrid, e.ax, e.az, { e, end: 0, x: e.ax, z: e.az, y: e.ay }, 8);
      push(this.endGrid, e.bx, e.bz, { e, end: 1, x: e.bx, z: e.bz, y: e.by }, 8);
      for (let s = 0; s <= e.len; s += 40) {
        const p = this.pointAt(e, s);
        push(this.edgeGrid, p.x, p.z, e, 64);
      }
    }
    // junction degree / onward connection at each end
    for (const e of edges) {
      for (const end of [0, 1]) {
        const x = end ? e.bx : e.ax, z = end ? e.bz : e.az, y = end ? e.by : e.ay;
        const near = this.endsNear(x, z, 7).filter(o => Math.abs(o.y - y) < 4.5);
        const deg = new Set(near.filter(o =>
          Math.hypot(o.x - x, o.z - z) <= 3.5).map(o => o.e)).size;
        const conn = near.some(o => o.e !== e);
        if (end) { e.degB = deg; e.connB = conn; } else { e.degA = deg; e.connA = conn; }
      }
    }
    this.buildSignals(focus);
    // spawnable subsets
    this.carEdges = edges.filter(e => e.car && e.len >= 22 && AMBIENT.carWeight[e.hw] > 0);
    this.npcEdges = edges.filter(e => e.len >= 18 && AMBIENT.npcWeight[e.hw] > 0 &&
      !(e.bridge && e.w < 11) && e.hw !== 'motorway' && e.hw !== 'trunk' && !e.link);
    this.parkEdges = edges.filter(e => e.len >= 30 && AMBIENT.parkWeight[e.hw] > 0 &&
      !e.bridge && !e.link && e.w >= 3.4);
    for (const [list, weights] of [[this.carEdges, AMBIENT.carWeight],
        [this.npcEdges, AMBIENT.npcWeight], [this.parkEdges, AMBIENT.parkWeight]]) {
      list.cumW = new Float64Array(list.length);
      let total = 0;
      list.forEach((e, i) => { total += e.len * (weights[e.hw] || 0); list.cumW[i] = total; });
      list.totalW = total;
    }
    // urban factor: street length and buildings within 320 m of the focus
    let streetLen = 0, pathLen = 0;
    for (const e of edges) {
      if (!e.car && !PED_PATH_HW.has(e.hw)) continue;
      for (let s = 12; s < e.len; s += 24) {
        const p = this.pointAt(e, s);
        if (Math.hypot(p.x - focus.x, p.z - focus.z) > 320) continue;
        if (e.car && e.hw !== 'service') streetLen += 24;
        else if (PED_PATH_HW.has(e.hw)) pathLen += 24;
      }
    }
    let buildings = 0;
    for (const t of tiles) for (const b of t.buildings || []) {
      if (Math.hypot(t.cx + b.pts[0] - focus.x, t.cz + b.pts[1] - focus.z) < 320) buildings++;
    }
    this.urban = clamp(streetLen / 4800, 0, 1);
    this.streetLen = streetLen; this.pathLen = pathLen; this.buildingsNear = buildings;
    this.stats.segments = edges.length;
    this.stats.urban = Math.round(this.urban * 100) / 100;
    this.remapEntities(focus);
  }
  makeEdge(w, i0, i1, id) {
    const pts = [], deck = w.deck ? [] : null;
    for (let i = i0; i <= i1; i++) {
      const x = w.pts[i * 2], z = w.pts[i * 2 + 1];
      if (pts.length && Math.hypot(x - pts[pts.length - 2], z - pts[pts.length - 1]) < 0.4 && i !== i1) continue;
      pts.push(x, z);
      if (deck) deck.push(w.deck[i]);
    }
    if (pts.length < 4) return null;
    const n = pts.length / 2, cum = new Float32Array(n);
    for (let i = 1; i < n; i++)
      cum[i] = cum[i - 1] + Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
    const len = cum[n - 1];
    if (len < 4) return null;
    const yAt = (x, z, dk) => dk !== null && dk !== undefined
      ? Math.max(dk, this.groundY(x, z)) : this.groundY(x, z);
    return { id, hw: w.hw, car: w.car, rank: w.rank, w: w.w, lanes: w.lanes,
      oneway: w.oneway, bridge: w.bridge, link: w.link, layer: w.layer, name: w.name,
      pts: new Float32Array(pts), cum, len, deck: deck ? new Float32Array(deck) : null,
      ax: pts[0], az: pts[1], bx: pts[pts.length - 2], bz: pts[pts.length - 1],
      ay: yAt(pts[0], pts[1], deck && deck[0]), by: yAt(pts[pts.length - 2], pts[pts.length - 1], deck && deck[deck.length - 1]),
      degA: 1, degB: 1, connA: false, connB: false, signalA: false, signalB: false,
      clusterA: -1, clusterB: -1 };
  }
  pointAt(e, s) {
    s = clamp(s, 0, e.len);
    let lo = 1, hi = e.cum.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (e.cum[mid] < s) lo = mid + 1; else hi = mid; }
    const i = Math.max(1, lo), seg = e.cum[i] - e.cum[i - 1] || 1e-6;
    const t = (s - e.cum[i - 1]) / seg, p = e.pts;
    const dx = (p[i * 2] - p[i * 2 - 2]) / seg, dz = (p[i * 2 + 1] - p[i * 2 - 1]) / seg;
    return { x: p[i * 2 - 2] + (p[i * 2] - p[i * 2 - 2]) * t,
      z: p[i * 2 - 1] + (p[i * 2 + 1] - p[i * 2 - 1]) * t, dx, dz, i, t };
  }
  // road surface height at a point on an edge (deck on bridges, else ground)
  edgeY(e, p) {
    if (e.deck) {
      const dk = e.deck[p.i - 1] + (e.deck[p.i] - e.deck[p.i - 1]) * p.t;
      return Math.max(dk, this.groundY(p.x, p.z)) + ISLAND_LOOK.roadLift + 0.02;
    }
    return this.groundY(p.x, p.z) + ISLAND_LOOK.roadLift + e.rank * 0.012;
  }
  endsNear(x, z, r) {
    const out = [], cell = 8;
    for (let a = Math.floor((x - r) / cell); a <= Math.floor((x + r) / cell); a++)
      for (let b = Math.floor((z - r) / cell); b <= Math.floor((z + r) / cell); b++)
        for (const o of this.endGrid.get(a + ',' + b) || [])
          if (Math.hypot(o.x - x, o.z - z) <= r) out.push(o);
    return out;
  }

  // ---- signals at major junctions -------------------------------------------
  clearSignals() {
    if (!this.signals) return;
    if (this.signals.group.parent) this.signals.group.parent.remove(this.signals.group);
    else if (this.scene && this.scene.remove) this.scene.remove(this.signals.group);
    this.signals.group.traverse(o => {
      if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); }
    });
    this.signals = null;
  }
  buildSignals(focus) {
    this.clearSignals();
    this.signalNodes = new Map();
    // node = exact shared endpoint; arms are the edges ending there
    const nodes = new Map();
    for (const e of this.edges) {
      if (!e.car || e.bridge) continue;
      for (const end of [0, 1]) {
        const x = end ? e.bx : e.ax, z = end ? e.bz : e.az;
        const k = Math.round(x * 2) + ',' + Math.round(z * 2);
        if (!nodes.has(k)) nodes.set(k, { x, z, arms: [] });
        nodes.get(k).arms.push({ e, end });
      }
    }
    const signal = [];
    for (const [k, node] of nodes) {
      const arms = [...new Map(node.arms.map(a => [a.e, a])).values()];
      if (arms.length < 3) continue;
      const ranks = arms.map(a => a.e.rank).sort((a, b) => b - a);
      // a main road meeting at least a tertiary: signalised. Residential
      // side streets joining a main road yield instead (no pole forest).
      if (!(ranks[0] >= 3 && ranks[1] >= 2)) continue;
      node.arms = arms; node.key = k; node.cluster = signal.length;
      signal.push(node);
    }
    // dual carriageways: nodes within 26 m are one junction, so a car already
    // inside it does not stop again at the far carriageway
    for (let i = 0; i < signal.length; i++) for (let j = i + 1; j < signal.length; j++) {
      if (Math.hypot(signal[i].x - signal[j].x, signal[i].z - signal[j].z) < 26) {
        const c = Math.min(signal[i].cluster, signal[j].cluster);
        signal[i].cluster = c; signal[j].cluster = c;
      }
    }
    // Only junctions that actually get poles are signalised for traffic:
    // nearest first within the pole budget, the rest use yield logic, so no
    // car ever stops at an invisible red light. Rebuilt as the focus moves.
    const sorted = [...signal].sort((a, b) =>
      Math.hypot(a.x - focus.x, a.z - focus.z) - Math.hypot(b.x - focus.x, b.z - focus.z));
    let poleBudget = AMBIENT.signal.maxPoles;
    const active = [];
    for (const node of sorted) {
      const approaches = node.arms.filter(a => !(a.end === 0 && a.e.oneway)).length;
      if (approaches > poleBudget && active.length) continue;
      poleBudget -= approaches;
      active.push(node);
      this.signalNodes.set(node.key, node);
    }
    for (const e of this.edges) {
      for (const end of [0, 1]) {
        const x = end ? e.bx : e.ax, z = end ? e.bz : e.az;
        const node = this.signalNodes.get(Math.round(x * 2) + ',' + Math.round(z * 2));
        if (end) { e.signalB = !!node; e.clusterB = node ? node.cluster : -1; }
        else { e.signalA = !!node; e.clusterA = node ? node.cluster : -1; }
      }
    }
    this.stats.junctions = [...nodes.values()].filter(n => n.arms.length >= 3).length;
    this.stats.signals = active.length;
    this.stats.signalJunctions = signal.length;
    if (!active.length || !this.scene || !this.scene.add) return;
    const poles = [];
    for (const node of active) {
      for (const { e, end } of node.arms) {
        if (poles.length >= AMBIENT.signal.maxPoles) break;
        if (end === 0 && e.oneway) continue;          // no approach from this arm
        const s = end ? e.len - Math.min(7, e.len * 0.4) : Math.min(7, e.len * 0.4);
        const p = this.pointAt(e, s);
        const hx = end ? p.dx : -p.dx, hz = end ? p.dz : -p.dz;   // heading into the junction
        const off = e.w / 2 + 1.3;
        const x = p.x - hz * off, z = p.z + hx * off;
        if (this.exclude(x, z)) continue;
        if (this.coverAt(x, z) === 2) continue;
        poles.push({ x, z, y: this.groundY(x, z), yaw: Math.atan2(-hx, -hz),
          ew: Math.abs(hx) >= Math.abs(hz) });
      }
      if (poles.length >= AMBIENT.signal.maxPoles) break;
    }
    if (!poles.length) return;
    const group = new THREE.Group();
    const dummy = new THREE.Object3D();
    const inst = (geo, mat, list) => {
      const im = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
      im.count = list.length;
      list.forEach((p, i) => {
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
      });
      im.castShadow = true;
      group.add(im);
      return im;
    };
    const pole = new THREE.CylinderGeometry(0.09, 0.11, 5.6, 7); pole.translate(0, 2.8, 0);
    const box = new THREE.BoxGeometry(0.42, 1.15, 0.34); box.translate(0, 5.5, 0);
    inst(pole, new THREE.MeshStandardMaterial({ color: 0x3f454d, metalness: 0.6, roughness: 0.5 }), poles);
    inst(box, new THREE.MeshStandardMaterial({ color: 0x22262b, roughness: 0.7 }), poles);
    const lamp = () => { const g = new THREE.SphereGeometry(0.14, 8, 8); g.translate(0, 5.5, 0.2); return g; };
    const mk = list => inst(lamp(), new THREE.MeshStandardMaterial(
      { color: 0x33dd66, emissive: 0x18aa44, emissiveIntensity: 1.6 }), list);
    this.signals = { group, ew: mk(poles.filter(p => p.ew)), ns: mk(poles.filter(p => !p.ew)),
      count: poles.length };
    this.scene.add(group);
    this.applySignalColors();
  }
  lightFor(axis) {
    if (axis === 'ew') return this.phase === 0 ? 'green' : this.phase === 1 ? 'yellow' : 'red';
    return this.phase === 2 ? 'green' : this.phase === 3 ? 'yellow' : 'red';
  }
  applySignalColors() {
    if (!this.signals) return;
    const set = (mesh, state) => {
      const c = state === 'green' ? 0x33dd66 : state === 'yellow' ? 0xffcc33 : 0xff4444;
      mesh.material.color.set(c); mesh.material.emissive.set(c);
    };
    set(this.signals.ew, this.lightFor('ew'));
    set(this.signals.ns, this.lightFor('ns'));
  }

  // after a rebuild, put live entities back on the nearest matching new edge
  remapEntities(focus) {
    const find = (x, z, hx, hz, list) => {
      let best = null, bd = 1e18;
      const seen = new Set();
      for (let a = Math.floor(x / 64) - 1; a <= Math.floor(x / 64) + 1; a++)
        for (let b = Math.floor(z / 64) - 1; b <= Math.floor(z / 64) + 1; b++)
          for (const e of this.edgeGrid.get(a + ',' + b) || []) {
            if (seen.has(e) || (list && !list.includes(e))) continue;
            seen.add(e);
            for (let i = 1; i < e.cum.length; i++) {
              const ax = e.pts[i * 2 - 2], az = e.pts[i * 2 - 1];
              const ex = e.pts[i * 2] - ax, ez = e.pts[i * 2 + 1] - az;
              const l2 = ex * ex + ez * ez || 1e-9;
              const t = clamp(((x - ax) * ex + (z - az) * ez) / l2, 0, 1);
              const d = Math.hypot(ax + ex * t - x, az + ez * t - z);
              const l = Math.sqrt(l2), align = Math.abs((ex / l) * hx + (ez / l) * hz);
              const score = d - align * 3;
              if (score < bd) { bd = score; best = { e, s: e.cum[i - 1] + t * l, d,
                dir: (ex / l) * hx + (ez / l) * hz >= 0 ? 1 : -1 }; }
            }
          }
      return best && best.d < Math.max(9, best.e.w / 2 + 4) ? best : null;
    };
    for (const car of this.cars) {
      if (car.gone) continue;
      if (car.next && car.next !== 'none' && !this._edgeSet.has(car.next.e)) car.next = null;
      if (car.edge && this._edgeSet.has(car.edge)) continue;
      const m = find(car.x, car.z, car.hx, car.hz, null);
      if (m && m.e.car && (!m.e.oneway || m.dir > 0)) {
        car.edge = m.e; car.s = m.s; car.dir = m.e.oneway ? 1 : m.dir; car.next = null;
      } else car.edge = null;   // respawned by update()
    }
    for (const n of this.npcs) {
      if (n.gone) continue;
      if (n.edge && this._edgeSet.has(n.edge)) continue;
      const m = find(n.x, n.z, n.hx, n.hz, null);
      if (m && AMBIENT.npcWeight[m.e.hw] > 0) {
        n.edge = m.e; n.s = m.s; n.dir = m.dir; n.cross = null;
        const p = this.pointAt(m.e, m.s);
        const side = Math.sign((n.x - p.x) * -p.dz + (n.z - p.z) * p.dx) || 1;
        n.off = side * Math.abs(this.npcOffset(m.e));
      } else n.edge = null;
    }
    for (const p of this.parked) if (!p.gone) p.edge = null;   // parked stays put
  }

  applyTargets(focus) {
    const caps = this.caps;
    const npcUrban = clamp((this.streetLen - 600) / 3600, 0, 1);
    let npcTarget = Math.round(caps.npcs * (0.18 + 0.82 * npcUrban));
    if (this.buildingsNear === 0 && this.streetLen < 800) npcTarget = Math.min(npcTarget, 4);
    if (this.pathLen > 200) npcTarget = Math.max(npcTarget, Math.min(4, caps.npcs));
    this.targets = {
      cars: this.carEdges.length ? Math.max(6, Math.round(caps.cars * (0.32 + 0.68 * this.urban))) : 0,
      npcs: this.npcEdges.length ? npcTarget : 0,
      parked: this.parkEdges.length ? Math.round(caps.parked * (0.3 + 0.7 * this.urban)) : 0,
    };
    if (focus && this.exclude(focus.x, focus.z)) {
      // Inside the excluded (Taipei data) rect the city traffic does the job,
      // but near its edge that traffic does not reach and a hard zero left a
      // dead ring just inside the boundary (r14 screenshot). If spawnable
      // road outside the rect is within 150 m, run a reduced ambient
      // population on that outside road only (spotAt still rejects every
      // excluded point, so nothing spawns inside the rect); deep inside,
      // stay at zero so the two systems never stack up.
      const nearOutside = [this.carEdges, this.npcEdges].some(list =>
        list.some(e => {
          const c = this.edgeClosest(e, focus);
          if (c.d > 150) return false;
          const q = this.pointAt(e, c.s);
          return !this.exclude(q.x, q.z);
        }));
      if (!nearOutside) this.targets = { cars: 0, npcs: 0, parked: 0 };
      else this.targets = {
        cars: Math.round(this.targets.cars * 0.45),
        npcs: Math.round(this.targets.npcs * 0.45),
        parked: Math.round(this.targets.parked * 0.45),
      };
    }
    this.stats.targetCars = this.targets.cars;
    this.stats.targetNpcs = this.targets.npcs;
    this.stats.targetParked = this.targets.parked;
    // deactivate slots beyond the target, farthest first
    const trim = (list, target, hide) => {
      const active = list.filter(e => !e.gone);
      if (active.length <= target) return;
      active.sort((a, b) => (focus ? Math.hypot(b.x - focus.x, b.z - focus.z) -
        Math.hypot(a.x - focus.x, a.z - focus.z) : b.id - a.id));
      for (const e of active.slice(0, active.length - target)) hide(e);
    };
    trim(this.cars, this.targets.cars, c => this.hideCar(c));
    trim(this.npcs, this.targets.npcs, n => this.hideNpc(n));
    trim(this.parked, this.targets.parked, p => this.hideParked(p));
  }
  hideCar(car) {
    car.gone = true; car.edge = null; car.speed = 0; car.y = -1000;
    car.v.group.visible = false; car.v.group.position.y = -1000;
  }
  hideNpc(n) {
    n.gone = true; n.edge = null; n.y = -1000;
    n.c.group.visible = false; n.c.group.position.y = -1000;
  }
  hideParked(p) {
    p.gone = true; p.edge = null; p.y = -1000;
    p.v.group.visible = false; p.v.group.position.y = -1000;
  }

  // ---- spawning ---------------------------------------------------------------
  laneOffset(e, type, lane) {
    const w = e.w;
    if (isScooter(type)) return clamp(w / 2 - 1.0, 0.4, w / 2 - 0.35);
    if (e.oneway) {
      const n = e.lanes ? clamp(e.lanes, 1, 5) : clamp(Math.round(w / 3.4), 1, 4);
      const l = clamp(lane, 0, n - 1);
      return w / 2 - (l + 0.5) * (w / n);
    }
    const nHalf = e.lanes ? Math.max(1, Math.round(e.lanes / 2)) : (w >= 13 ? 2 : 1);
    const l = clamp(lane, 0, nHalf - 1);
    return w / 2 - (l + 0.5) * (w / 2 / nHalf);   // lane 0 = kerbside lane
  }
  npcOffset(e) {
    if (PED_PATH_HW.has(e.hw)) return 0.45;
    if (e.bridge) return Math.max(1, e.w / 2 - 0.8);
    return e.w / 2 + 1.25;
  }
  carEdgeOk(e, type) {
    if (!e.car) return false;
    if (isScooter(type) && (e.hw === 'motorway' || e.link)) return false;
    if (BIG.has(type) && (e.w < 6.5 || e.hw === 'service' || e.hw === 'living_street')) return false;
    if ((type === 'van' || type === 'delivery') && e.w < 4.5) return false;
    return true;
  }
  // closest point on an edge polyline to the focus: {d, s}
  edgeClosest(e, focus) {
    // cached per focus position: a fill spawns ~68 entities at one focus
    // and every pick scans the graph, so recomputing per spawn hitched
    if (!this._closeCache || Math.hypot(focus.x - this._closeCache.x,
        focus.z - this._closeCache.z) > 2)
      this._closeCache = { x: focus.x, z: focus.z, map: new Map() };
    const hit = this._closeCache.map.get(e);
    if (hit) return hit;
    let bd = 1e18, bs = 0;
    for (let i = 1; i < e.cum.length; i++) {
      const ax = e.pts[i * 2 - 2], az = e.pts[i * 2 - 1];
      const ex = e.pts[i * 2] - ax, ez = e.pts[i * 2 + 1] - az;
      const l2 = ex * ex + ez * ez || 1e-9;
      const t = clamp(((focus.x - ax) * ex + (focus.z - az) * ez) / l2, 0, 1);
      const d = Math.hypot(ax + ex * t - focus.x, az + ez * t - focus.z);
      if (d < bd) { bd = d; bs = e.cum[i - 1] + t * Math.sqrt(l2); }
    }
    const out = { d: bd, s: bs };
    this._closeCache.map.set(e, out);
    return out;
  }
  // weighted pick from a spawn list, then accept/reject on distance band,
  // exclusion, spacing and (when known) the player's view direction.
  // Edge weights are distance-shaped around opts.preferD (default 95 m) and
  // the sample point is drawn near the edge's closest approach to the focus,
  // so the tight 22-165 m band actually fills instead of rejection-sampling
  // the whole 620 m graph (the old uniform pick mostly landed >165 m out).
  pickSpot(list, weights, focus, opts) {
    const { margin, ok } = opts;
    const preferD = opts.preferD ?? 95;
    const close = new Array(list.length);
    const cumW = new Float64Array(list.length);
    let totalW = 0;
    list.forEach((e, i) => {
      close[i] = this.edgeClosest(e, focus);
      let f = (ok && !ok(e)) ? 0 : (opts.weightFn ? opts.weightFn(e) : 1);
      if (f) {
        const cd = close[i].d;
        // an edge whose closest approach is already past the band can never
        // produce an in-band point; one passing near preferD is ideal
        f *= cd > opts.maxD ? 0 : 0.25 + Math.exp(-(((cd - preferD) / 85) ** 2));
      }
      totalW += e.len * (weights[e.hw] || 0) * f; cumW[i] = totalW;
    });
    if (!totalW) return null;
    for (let attempt = 0; attempt < 64; attempt++) {
      const r = this.random() * totalW;
      let lo = 0, hi = list.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cumW[mid] < r) lo = mid + 1; else hi = mid; }
      const e = list[lo];
      if (ok && !ok(e)) continue;
      const m = Math.min(margin, e.len * 0.3);
      // sample along the edge around its closest approach, spread enough
      // that cars do not all pile onto the single nearest point
      const spread = Math.max(30, opts.maxD * 0.85);
      const s = clamp(close[lo].s + (this.random() * 2 - 1) * spread,
        m, Math.max(m, e.len - m));
      const spot = this.spotAt(e, s, focus, opts);
      if (spot) return spot;
    }
    // fallback scan (sparse rural roads): best-scoring sample point
    let best = null, bestScore = -1e18;
    for (const e of list) {
      if (ok && !ok(e)) continue;
      const m = Math.min(margin, e.len * 0.3);
      for (let s = m; s <= e.len - m; s += clamp(e.len / 8, 12, 40)) {
        const spot = this.spotAt(e, s, focus, { ...opts, soft: true });
        if (!spot) continue;
        const d = Math.hypot(spot.x - focus.x, spot.z - focus.z);
        const score = (weights[e.hw] || 0) * 40 - Math.abs(d - preferD) * 0.35 +
          (e.connA && e.connB ? 12 : 0) + this.frontBonus(spot, focus, opts.heading) * 8;
        if (score > bestScore) { bestScore = score; best = spot; }
      }
    }
    return best;
  }
  // 1 = straight ahead of the player, -1 = behind; 0 when heading unknown
  frontBonus(spot, focus, heading) {
    if (!heading) return 0;
    const d = Math.hypot(spot.x - focus.x, spot.z - focus.z) || 1;
    return ((spot.x - focus.x) * heading.x + (spot.z - focus.z) * heading.z) / d;
  }
  // deterministic near scan: the best in-band spot, preferring the player's
  // front / side-front so a fill is something the player can actually see.
  // Used for the first spawns of a fill and for the visibility guarantee;
  // returns null only when no spawnable road point exists in the band.
  pickNearSpot(list, weights, focus, opts) {
    const { margin, ok } = opts;
    const preferD = opts.preferD ?? (opts.minD + opts.maxD) / 2;
    let best = null, bestScore = -1e18;
    for (const e of list) {
      if (ok && !ok(e)) continue;
      if (this.edgeClosest(e, focus).d > opts.maxD) continue;
      const m = Math.min(margin, e.len * 0.3);
      for (let s = m; s <= e.len - m; s += 9) {
        const spot = this.spotAt(e, s, focus, opts);
        if (!spot) continue;
        const d = spot.d;
        // distance + visibility dominate; road class is only a tiebreaker
        // (at *26 a secondary 60 m away beat the alley at the player's feet)
        const score = (weights[e.hw] || 0) * 7 - Math.abs(d - preferD) * 0.9 +
          this.frontBonus(spot, focus, opts.heading) * 16 +
          (e.connA && e.connB ? 3 : 0) + this.random() * 7;
        if (score > bestScore) { bestScore = score; best = spot; }
      }
    }
    return best;
  }
  spotAt(e, s, focus, opts) {
    const p = this.pointAt(e, s);
    const d = Math.hypot(p.x - focus.x, p.z - focus.z);
    if (d < opts.minD || d > opts.maxD) return null;
    if (this.exclude(p.x, p.z)) return null;
    if (opts.heading && d < 28) {
      // only veto a pop-in right in the player's face; the old rule vetoed
      // the whole front hemisphere out to 110 m, which is exactly where the
      // player is looking, so the visible street stayed empty
      const dot = ((p.x - focus.x) * opts.heading.x + (p.z - focus.z) * opts.heading.z) / (d || 1);
      if (dot > 0.6) return null;
    }
    if (opts.pointOk && !opts.pointOk(p, e)) return null;
    if (opts.spacing && !opts.soft) {
      for (const o of opts.spacing)
        if (!o.gone && Math.hypot(o.x - p.x, o.z - p.z) < opts.spacingD) return null;
    }
    return { e, s, p, d, x: p.x, z: p.z };
  }
  // nearest live entity distance of a kind, and how many are live
  nearestOf(list, focus, self) {
    let near = Infinity, active = 0;
    for (const o of list) {
      if (o.gone || o === self) continue;
      active++;
      near = Math.min(near, Math.hypot(o.x - focus.x, o.z - focus.z));
    }
    return { near, active };
  }
  spawnCar(car, focus, heading, spawnOpts = {}) {
    // occasional type refresh on recycle, through the visual pool
    if (this.random() < 0.2) {
      const type = this.randomKind();
      if (type !== car.type) {
        this.retireVisual(car.v, car.type);
        car.type = type;
        car.v = this.getVisual(type);
        car.v.group.userData.owner = { kind: 'traffic', ref: car };
        if (this.scene && this.scene.add) this.scene.add(car.v.group);
      }
    }
    const focusLift = (focus.y || 0) - this.groundY(focus.x, focus.z);
    const onDeck = focusLift > 6 && focusLift < 35;
    // near-first: while nothing is visible yet (start of a fill, or the
    // visibility guarantee relocating a far slot) spawn in the 20-75 m
    // front/side-front band instead of anywhere in 22-165 m
    const { near, active } = this.nearestOf(this.cars, focus, car);
    const wantNear = spawnOpts.near || (!spawnOpts.noNear &&
      (near > AMBIENT.nearCar || active < 4));
    const base = {
      heading, margin: 16,
      ok: e => this.carEdgeOk(e, car.type),
      // player up on a viaduct: traffic belongs on the deck, not under it
      weightFn: onDeck ? e => e.bridge ? 4 : 0.35 : null,
      pointOk: (pt, e) => {
        const o = this.laneOffset(e, car.type, 0);
        const sides = e.oneway ? [1] : [1, -1];
        return sides.some(sd => !this.exclude(
          pt.x - pt.dz * sd * o, pt.z + pt.dx * sd * o));
      },
      spacing: this.cars.filter(c => c !== car), spacingD: wantNear ? 11 : 15,
    };
    let spot = null;
    for (let attempt = 0; attempt < 3 && !spot; attempt++) {
      spot = wantNear
        ? this.pickNearSpot(this.carEdges, AMBIENT.carWeight, focus,
            { ...base, minD: spawnOpts.minD ?? 20, maxD: 75, preferD: 36 })
          || this.pickSpot(this.carEdges, AMBIENT.carWeight, focus,
            { ...base, minD: spawnOpts.minD ?? AMBIENT.spawnMinFill,
              maxD: spawnOpts.maxD ?? AMBIENT.spawnMax, preferD: 70 })
        : this.pickSpot(this.carEdges, AMBIENT.carWeight, focus,
            { ...base, minD: spawnOpts.minD ?? (this.fill ? AMBIENT.spawnMinFill : AMBIENT.spawnMin),
              maxD: spawnOpts.maxD ?? AMBIENT.spawnMax, preferD: 95 });
      if (!spot) break;
      // the lane offset can push the body across the exclude boundary even
      // when the centreline point is outside it: reject and re-pick
      const dir = spot.e.oneway ? 1 : 1;
      const off = this.laneOffset(spot.e, car.type, 0);
      const hx = spot.p.dx * dir, hz = spot.p.dz * dir;
      if (this.exclude(spot.p.x - hz * off, spot.p.z + hx * off) &&
          this.exclude(spot.p.x + hz * off, spot.p.z - hx * off)) spot = null;
    }
    if (!spot) { car.retryT = 0.35 + this.random() * 0.4; this.hideCar(car); return false; }
    car.retryT = 0;
    const e = spot.e;
    car.edge = e; car.s = spot.s;
    car.dir = e.oneway ? 1 : (this.random() < 0.5 ? 1 : -1);
    car.lane = this.random() < 0.55 ? 0 : this.random() < 0.7 ? 1 : 2;
    if (BIG.has(car.type)) car.lane = 0;
    car.off = this.laneOffset(e, car.type, car.lane);
    car.cruise = this.cruiseFor(e, car);
    car.speed = car.cruise * 0.8;
    car.hp = 100; car.panic = 0; car.dead = false; car.deadT = 0; car.pop = null;
    car.gone = false; car.next = null; car.yieldT = 0; car.stuckT = 0;
    car.v.group.visible = true;
    car.v.group.rotation.set(0, 0, 0);
    this.placeCar(car, 0, true);
    if (this.exclude(car.x, car.z) && !e.oneway) {
      car.dir = -car.dir;
      this.placeCar(car, 0, true);
    }
    return true;
  }
  cruiseFor(e, car) {
    let v = (AMBIENT.speed[e.hw] || 8) * car.speedFactor;
    if (e.link) v *= 0.65;
    if (isScooter(car.type)) v = Math.min(v, 13);
    if (car.type === 'bus') v = Math.min(v, 11);
    if (BIG.has(car.type)) v = Math.min(v, 13);
    return v;
  }
  spawnNpc(n, focus, heading, spawnOpts = {}) {
    let spot = null, e = null, off = 0;
    const { near, active } = this.nearestOf(this.npcs, focus, n);
    const wantNear = spawnOpts.near || (!spawnOpts.noNear &&
      (near > AMBIENT.nearNpc || active < 4));
    const firstSide = this.random() < 0.5 ? 1 : -1;
    for (let attempt = 0; attempt < 4 && !spot; attempt++) {
      const side = attempt % 2 ? -firstSide : firstSide;
      const base = { heading, margin: 5,
        ok: ed => ed.w >= 3.4 || PED_PATH_HW.has(ed.hw),
        // pavement point must be spawnable, checked during the pick so a
        // building-lined alley does not waste every attempt on the same
        // rejected spot (下埤頭: nearest NPC stuck at 52 m this way)
        pointOk: (p, ed) => {
          const o = side * this.npcOffset(ed);
          const x = p.x - p.dz * o, z = p.z + p.dx * o;
          return !this.exclude(x, z) && !(this.coverAt(x, z) >= 2);
        },
        spacing: this.npcs.filter(o => o !== n), spacingD: wantNear ? 5 : 7 };
      const cand = wantNear
        ? this.pickNearSpot(this.npcEdges, AMBIENT.npcWeight, focus,
            { ...base, minD: spawnOpts.minD ?? 16, maxD: 62, preferD: 30 })
          || this.pickSpot(this.npcEdges, AMBIENT.npcWeight, focus,
            { ...base, minD: spawnOpts.minD ?? 20, maxD: AMBIENT.spawnMax, preferD: 65 })
        : this.pickSpot(this.npcEdges, AMBIENT.npcWeight, focus,
            { ...base, minD: spawnOpts.minD ?? (this.fill ? 22 : 30),
              maxD: AMBIENT.spawnMax, preferD: 85 });
      if (!cand) continue;
      off = side * this.npcOffset(cand.e);
      spot = cand; e = cand.e;
    }
    if (!spot) { n.retryT = 0.35 + this.random() * 0.4; this.hideNpc(n); return false; }
    n.retryT = 0;
    n.edge = e; n.s = spot.s; n.off = off; n.cross = null;
    n.dir = this.random() < 0.5 ? 1 : -1;
    n.hp = 100; n.dead = false; n.deadT = 0; n.flee = 0; n.gone = false;
    n.c.group.visible = true;
    this.placeNpc(n);
    n.c.animate(0.016, n.speed, true);
    return true;
  }
  spawnParked(p, focus, heading, spawnOpts = {}) {
    const { near, active } = this.nearestOf(this.parked, focus, p);
    const wantNear = spawnOpts.near || (!spawnOpts.noNear &&
      (near > AMBIENT.nearParked || active < 3));
    for (let attempt = 0; attempt < 3; attempt++) {
      const base = { heading, margin: 15,
        ok: e => isScooter(p.type) ? e.w >= 3.4 : e.w >= 6,
        pointOk: (pt, e) => {
          const o = isScooter(p.type) ? e.w / 2 - 0.55 : e.w / 2 - 1.15;
          return [1, -1].some(sd => {
            const x = pt.x - pt.dz * o * sd, z = pt.z + pt.dx * o * sd;
            return !this.exclude(x, z) && this.coverAt(x, z) !== 2;
          });
        },
        spacing: this.parked.filter(o => o !== p), spacingD: wantNear ? 6 : 8 };
      const spot = wantNear
        ? this.pickNearSpot(this.parkEdges, AMBIENT.parkWeight, focus,
            { ...base, minD: spawnOpts.minD ?? 22, maxD: 85, preferD: 42 })
          || this.pickSpot(this.parkEdges, AMBIENT.parkWeight, focus,
            { ...base, minD: spawnOpts.minD ?? 24, maxD: 190, preferD: 80 })
        : this.pickSpot(this.parkEdges, AMBIENT.parkWeight, focus,
            { ...base, minD: spawnOpts.minD ?? (this.fill ? 26 : 34),
              maxD: 190, preferD: 100 });
      if (!spot) break;
      const e = spot.e, pr = spot.p;
      const off = isScooter(p.type) ? e.w / 2 - 0.55 : e.w / 2 - 1.15;
      // pick a direction whose kerb side is actually spawnable
      const dirs = e.oneway ? [1] : (this.random() < 0.5 ? [1, -1] : [-1, 1]);
      p.dir = dirs.find(d => {
        const x = pr.x - pr.dz * d * off, z = pr.z + pr.dx * d * off;
        return !this.exclude(x, z) && this.coverAt(x, z) !== 2;
      }) ?? dirs[0];
      const hx = pr.dx * p.dir, hz = pr.dz * p.dir;
      p.edge = e; p.s = spot.s;
      p.x = pr.x - hz * off; p.z = pr.z + hx * off;
      p.y = this.edgeY(e, pr);
      p.yaw = Math.atan2(hx, hz);
      if (this.exclude(p.x, p.z) || this.coverAt(p.x, p.z) === 2) continue;
      p.retryT = 0;
      p.hp = undefined; p.burnt = false; p.burntT = 0; p.gone = false;
      p.v.group.visible = true;
      p.v.group.position.set(p.x, p.y + 0.02, p.z);
      p.v.group.rotation.set(0, p.yaw, 0);
      return true;
    }
    p.retryT = 0.35 + this.random() * 0.4; this.hideParked(p); return false;
  }

  // ---- placement --------------------------------------------------------------
  placeCar(car, dt, snap = false) {
    const e = car.edge, p = this.pointAt(e, car.s);
    const hx = p.dx * car.dir, hz = p.dz * car.dir;
    const targetOff = this.laneOffset(e, car.type, car.lane);
    car.off = snap ? targetOff : car.off + (targetOff - car.off) * Math.min(1, dt * 1.6);
    car.x = p.x - hz * car.off;
    car.z = p.z + hx * car.off;
    car.hx = hx; car.hz = hz;
    car.horiz = Math.abs(hx) >= Math.abs(hz);
    car.y = this.edgeY(e, p);
    // visual heading eases round corners instead of snapping at vertices
    if (snap) { car.vhx = hx; car.vhz = hz; }
    else {
      const k = Math.min(1, dt * 5);
      car.vhx += (hx - car.vhx) * k; car.vhz += (hz - car.vhz) * k;
      const l = Math.hypot(car.vhx, car.vhz) || 1;
      car.vhx /= l; car.vhz /= l;
    }
    const ahead = this.pointAt(e, car.s + car.dir * 3);
    const slope = (this.edgeY(e, ahead) - car.y) / 3;
    const g = car.v.group;
    g.rotation.order = 'YXZ';
    g.position.set(car.x, car.y + 0.02, car.z);
    g.rotation.y = Math.atan2(car.vhx, car.vhz);
    g.rotation.x = -Math.atan(clamp(slope, -0.6, 0.6));
    if (!car.dead) g.rotation.z = 0;
  }
  placeNpc(n) {
    const e = n.edge, p = this.pointAt(e, n.s);
    n.x = p.x - p.dz * n.off;
    n.z = p.z + p.dx * n.off;
    n.y = this.edgeY(e, p);
    let hx = p.dx * n.dir, hz = p.dz * n.dir;
    if (n.cross) {   // heading diagonally across the road
      const side = Math.sign(n.cross.to - n.cross.from) || 1;
      hx += -p.dz * side * 0.9; hz += p.dx * side * 0.9;
      const l = Math.hypot(hx, hz) || 1; hx /= l; hz /= l;
    }
    n.hx = hx; n.hz = hz;
    n.c.group.position.set(n.x, n.y + 0.02, n.z);
    n.c.group.rotation.y = Math.atan2(hx, hz);
  }

  // connected edge at the end a car/NPC is heading for; null at a dead end
  chooseNext(e, dir, hx, hz, ok) {
    const end = dir > 0 ? 1 : 0;
    const x = end ? e.bx : e.ax, z = end ? e.bz : e.az, y = end ? e.by : e.ay;
    let best = null, bestScore = -1e18;
    for (const o of this.endsNear(x, z, 7)) {
      if (o.e === e || Math.abs(o.y - y) > 4.5) continue;
      const dir2 = o.end === 0 ? 1 : -1;         // traverse away from the node
      if (o.e.oneway && dir2 < 0) continue;
      if (ok && !ok(o.e)) continue;
      const probe = this.pointAt(o.e, dir2 > 0 ? Math.min(14, o.e.len) : o.e.len - Math.min(14, o.e.len));
      if (this.exclude(probe.x, probe.z)) continue;
      const p = this.pointAt(o.e, dir2 > 0 ? Math.min(6, o.e.len) : o.e.len - Math.min(6, o.e.len));
      const dot = (p.dx * dir2) * hx + (p.dz * dir2) * hz;
      if (dot < -0.55) continue;                  // no U-turn at a junction
      const onward = dir2 > 0 ? o.e.connB : o.e.connA;
      let score = dot * 2.2 + o.e.rank * 0.28 + this.random() * 0.8;
      if (onward) score += 0.6; else score -= 1.6;   // avoid dead-end streets
      if (e.name && o.e.name === e.name) score += 0.9;
      if (o.e.hw === 'service' || o.e.hw === 'living_street') score -= 1.1;
      if (o.e.link) score -= 0.3;
      if (score > bestScore) { bestScore = score; best = { e: o.e, dir: dir2, dot }; }
    }
    return best;
  }

  // ---- per-frame update ---------------------------------------------------------
  update(dt, focus, opts2 = {}) {
    if (!focus) focus = this.lastFocus || { x: 0, y: 0, z: 0 };
    dt = clamp(dt || 0, 0, 0.25);
    const heading = opts2.heading
      ? { x: opts2.heading.x ?? opts2.heading.hx ?? 0, z: opts2.heading.z ?? opts2.heading.hz ?? 0 }
      : null;
    // teleport / first frame: rebuild and fill around the new focus at once
    const jumped = !this.lastFocus ||
      Math.hypot(focus.x - this.lastFocus.x, focus.z - this.lastFocus.z) > 350;
    if (jumped) {
      this.fill = true; this.fillT = 0;
      for (const e of [...this.cars, ...this.npcs, ...this.parked]) e.retryT = 0;
      this.rebuild(focus);
      for (const car of this.cars) if (!car.gone &&
        Math.hypot(car.x - focus.x, car.z - focus.z) > AMBIENT.recycle) this.hideCar(car);
      for (const n of this.npcs) if (!n.gone &&
        Math.hypot(n.x - focus.x, n.z - focus.z) > AMBIENT.recycle) this.hideNpc(n);
      for (const p of this.parked) if (!p.gone &&
        Math.hypot(p.x - focus.x, p.z - focus.z) > AMBIENT.recycle) this.hideParked(p);
    } else {
      this.checkT -= dt;
      if (this.checkT <= 0) {
        // poll fast while the graph is empty / targets unmet (tiles still
        // streaming in after a teleport: targets sat at 0 and the street
        // stayed empty), slower once settled
        const hungry = !this.edges.length ||
          this.stats.cars < this.targets.cars || this.stats.npcs < this.targets.npcs;
        this.checkT = hungry ? 0.12 : 0.4;
        const moved = !this.indexAt ||
          Math.hypot(focus.x - this.indexAt.x, focus.z - this.indexAt.z) > AMBIENT.rebuildMove;
        const sig = this.tilesNear(focus).map(t => t.tx + ',' + t.tz).sort().join(';');
        if (moved || sig !== this.tileSig) {
          this.rebuild(focus);
          // fresh road graph: fill immediately this same frame (applyTargets
          // + fillList below), do not wait for retry timers
          if (this.edges.length) {
            this.fill = true; this.fillT = 0;
            for (const e of [...this.cars, ...this.npcs, ...this.parked]) e.retryT = 0;
          }
        }
      }
    }
    this.lastFocus = { x: focus.x, y: focus.y || 0, z: focus.z };
    this.applyTargets(focus);
    // signals
    this.phaseT += dt;
    if (this.phaseT > AMBIENT.signal.cycle[this.phase]) {
      this.phaseT = 0;
      this.phase = (this.phase + 1) % 4;
      this.applySignalColors();
    }
    // fill missing slots (all at once after a teleport, else a few per frame
    // so a tile streaming in does not hitch)
    let budget = this.fill ? 999 : 6;
    const fillList = (list, target, spawn) => {
      let active = list.filter(e => !e.gone).length;
      for (const e of list) {
        if (active >= target || budget <= 0) break;
        if (!e.gone) continue;
        if (e.retryT > 0) { e.retryT -= dt; continue; }
        if (spawn(e, focus, heading)) active++;
        budget--;
      }
    };
    fillList(this.cars, this.targets.cars, (c, f, h) => this.spawnCar(c, f, h));
    fillList(this.npcs, this.targets.npcs, (n, f, h) => this.spawnNpc(n, f, h));
    fillList(this.parked, this.targets.parked, (p, f, h) => this.spawnParked(p, f, h));
    if (this.fill) {
      // stay in fill mode until the population is actually there (tiles may
      // arrive seconds after the teleport) or a few seconds pass, so the
      // near spawn band and unlimited budget survive the streaming gap
      this.fillT += dt;
      const met = this.edges.length &&
        this.cars.filter(c => !c.gone).length >= this.targets.cars * 0.85 &&
        this.npcs.filter(n => !n.gone).length >= this.targets.npcs * 0.85;
      if (met || this.fillT > 5) this.fill = false;
    }
    this.enforceVisibility(dt, focus, heading);
    // movement in substeps so a long frame cannot tunnel through a junction
    const steps = Math.max(1, Math.ceil(dt / (1 / 30)));
    const sdt = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.updateCars(sdt, focus, opts2);
      this.updateNpcs(sdt, focus, opts2);
    }
    for (const p of this.parked) {
      if (p.gone) continue;
      if (p.burnt) {
        p.burntT += dt;
        if (p.burntT > this.wreckTime) {   // burnt shell towed away, fresh car
          this.retireVisual(p.v, p.type, true);
          p.type = AMBIENT.parkedTypes[Math.floor(this.random() * AMBIENT.parkedTypes.length)];
          p.kind = isScooter(p.type) ? 'scooter' : 'car';
          p.v = this.getVisual(p.type, true);
          p.v.group.userData.owner = { kind: 'parked', ref: p };
          if (this.scene && this.scene.add) this.scene.add(p.v.group);
          this.spawnParked(p, focus, heading);
        }
        continue;
      }
      if (Math.hypot(p.x - focus.x, p.z - focus.z) > AMBIENT.recycle || this.exclude(p.x, p.z))
        this.spawnParked(p, focus, heading);
    }
    const count = list => list.filter(e => !e.gone).length;
    this.stats.cars = count(this.cars);
    this.stats.npcs = count(this.npcs);
    this.stats.parked = count(this.parked);
    this.stats.active = this.stats.cars + this.stats.npcs + this.stats.parked;
  }

  // Visibility guarantee: in a built-up area the player must always have a
  // car / pedestrian / parked car within sight range. If the nearest of a
  // kind drifted past its radius, relocate the farthest pooled slot into
  // the near front/side-front band. Rural roads (no road in the band) make
  // pickNearSpot return null and nothing churns.
  enforceVisibility(dt, focus, heading) {
    this.visT -= dt;
    if (this.visT > 0) return;
    this.visT = 0.5;
    if (this.urban < 0.22 && this.streetLen < 1400) return;
    this.visCool = this.visCool || {};
    const fix = (kind, list, edges, target, radius, spawn, prefer) => {
      if (!target) return;
      const { near, active } = this.nearestOf(list, focus, null);
      // trigger before the radius is actually breached, so a car driving
      // away does not open a visible gap between checks
      if (active < Math.min(3, target) || near <= radius * 0.85) return;
      // geometrically impossible (player in a park 60 m from any road):
      // the nearest road entity is already as close as it can be, do not
      // churn relocations every check
      let minRoad = Infinity;
      for (const e of edges) minRoad = Math.min(minRoad, this.edgeClosest(e, focus).d);
      if (minRoad > radius) return;
      let far = null, fd = radius + 25;
      for (const e of list) {
        if (e.gone || e.dead) continue;
        const d = Math.hypot(e.x - focus.x, e.z - focus.z) + (prefer && prefer(e) ? 40 : 0);
        if (d > fd) { fd = d; far = e; }
      }
      if (!far) return;
      spawn(far, focus, heading, { near: true });
      // still not visible (spacing / cover blocked every near spot):
      // back off for a while instead of popping far slots repeatedly
      if (this.nearestOf(list, focus, null).near > radius)
        this.visCool[kind] = performance.now() + 6000;
    };
    const cooled = kind => (this.visCool[kind] || 0) > performance.now();
    if (!cooled('cars')) fix('cars', this.cars, this.carEdges, this.targets.cars,
      AMBIENT.nearCar, (c, f, h, o) => this.spawnCar(c, f, h, o));
    if (!cooled('npcs')) fix('npcs', this.npcs, this.npcEdges, this.targets.npcs,
      AMBIENT.nearNpc, (n, f, h, o) => this.spawnNpc(n, f, h, o));
    if (!cooled('parked')) fix('parked', this.parked, this.parkEdges, this.targets.parked,
      AMBIENT.nearParked, (p, f, h, o) => this.spawnParked(p, f, h, o),
      p => p.kind === 'scooter');
  }

  updateCars(dt, focus, opts2) {
    for (const car of this.cars) {
      if (car.gone) continue;
      const distFocus = Math.hypot(car.x - focus.x, car.z - focus.z);
      if (!car.edge || distFocus > AMBIENT.recycle || this.exclude(car.x, car.z)) {
        if (!car.dead) { this.spawnCar(car, focus, null); continue; }
        if (distFocus > AMBIENT.recycle) { this.hideCar(car); continue; }
      }
      if (car.dead) {
        car.deadT = (car.deadT || 0) + dt;
        car.speed = 0;
        if (car.pop) {
          const q = car.pop;
          q.vy -= 9.8 * dt; q.y += q.vy * dt;
          if (q.y <= 0) { q.y = 0; q.vy = Math.abs(q.vy) > 1.5 ? -q.vy * 0.3 : 0; }
          car.v.group.position.y = car.y + 0.02 + q.y;
          car.v.group.rotation.z = q.rx * Math.min(1, car.deadT * 3);
        }
        if (car.deadT > this.wreckTime) this.spawnCar(car, focus, null);
        continue;
      }
      if (car.panic > 0) car.panic -= dt;
      const e = car.edge;
      car.cruise = this.cruiseFor(e, car);
      let target = car.cruise * (car.panic > 0 ? 1.9 : 1);
      const ahead = car.dir > 0 ? e.len - car.s : car.s;
      const endDeg = car.dir > 0 ? e.degB : e.degA;
      const endSignal = car.dir > 0 ? e.signalB : e.signalA;
      const startCluster = car.dir > 0 ? e.clusterA : e.clusterB;
      const endCluster = car.dir > 0 ? e.clusterB : e.clusterA;
      // curve ahead: sample the heading 14 m on
      const pNow = this.pointAt(e, car.s);
      const pAhead = this.pointAt(e, car.s + car.dir * 14);
      const curveDot = pNow.dx * pAhead.dx + pNow.dz * pAhead.dz;
      if (curveDot < 0.92) target = Math.min(target, 4 + 9 * Math.max(0, curveDot));
      // choose the next edge early so turns and dead ends are known
      if (ahead < 38 && !car.next)
        car.next = this.chooseNext(e, car.dir, car.hx, car.hz, c => this.carEdgeOk(c, car.type)) || 'none';
      if (car.next && car.next !== 'none' && ahead < 20 && car.next.dot < 0.75)
        target = Math.min(target, 3.5 + 6 * Math.max(0, car.next.dot));
      // signals at major junctions
      const insideJunction = startCluster >= 0 && startCluster === endCluster && e.len < 42;
      let yielding = false;
      if (endSignal && !insideJunction && ahead > 6.5 && ahead < 34 && car.panic <= 0) {
        const light = this.lightFor(car.horiz ? 'ew' : 'ns');
        if (light === 'red' || (light === 'yellow' && ahead > 14))
          target = Math.min(target, Math.max(0, (ahead - 7) * 0.55));
      } else if (endDeg >= 3 && ahead > 5 && ahead < 24 && car.panic <= 0) {
        // minor junction: lower-rank road yields to traffic near the node,
        // equal rank yields to the right; after waiting, creep through
        const nodeX = car.dir > 0 ? e.bx : e.ax, nodeZ = car.dir > 0 ? e.bz : e.az;
        for (const o of this.cars) {
          if (o === car || o.gone || o.dead || !o.edge) continue;
          if (Math.abs(o.y - car.y) > 3.5) continue;
          const od = Math.hypot(o.x - nodeX, o.z - nodeZ);
          if (od > 24) continue;
          const oAhead = o.dir > 0 ? o.edge.len - o.s : o.s;
          const oNodeX = o.dir > 0 ? o.edge.bx : o.edge.ax;
          const oNodeZ = o.dir > 0 ? o.edge.bz : o.edge.az;
          const sameNode = Math.hypot(oNodeX - nodeX, oNodeZ - nodeZ) < 30;
          if (!sameNode && od > 13) continue;      // crossing traffic in the box
          if (o.edge === e && o.dir === car.dir) continue;   // following handles it
          let mustYield = false;
          if (o.edge.rank > e.rank) mustYield = oAhead < 26 || od < 13;
          else if (o.edge.rank === e.rank) {
            const rightDot = (o.x - nodeX) * -car.hz + (o.z - nodeZ) * car.hx;
            mustYield = rightDot > 2 && oAhead < 22;
          }
          if (mustYield && o.speed > 0.4) { yielding = true; break; }
        }
        if (yielding) {
          car.yieldT += dt;
          const cap = car.yieldT > 4 ? 1.4 : Math.max(0, (ahead - 6) * 0.5);
          target = Math.min(target, cap);
        } else car.yieldT = 0;
      }
      // following, crossing traffic, narrow-road oncoming, player, crossing NPCs
      for (const o of this.cars) {
        if (o === car || o.gone || !o.edge) continue;
        if (Math.abs(o.y - car.y) > 3.5) continue;
        const dx = o.x - car.x, dz = o.z - car.z;
        const f = dx * car.hx + dz * car.hz;
        const lat = dx * -car.hz + dz * car.hx;
        const dot = o.hx * car.hx + o.hz * car.hz;
        if (o.edge === e && o.dir === car.dir) {
          const gap = (o.s - car.s) * car.dir - (o.v.length + car.v.length) / 2;
          if (gap > -1 && gap < 14)
            target = Math.min(target, Math.max(0, o.speed * Math.max(0, gap) / 14));
        } else if (f > 0 && f < 17 && Math.abs(lat) < 2.0 && dot > 0.3) {
          const gap = f - (o.v.length + car.v.length) / 2;
          if (gap > -1) target = Math.min(target, Math.max(0, o.speed * Math.max(0, gap) / 13));
        } else if (f > 1 && f < 16 && Math.abs(lat) < 2.1 && dot <= 0.3 && o.speed > 0.3) {
          target = Math.min(target, Math.max(0, (f - 5.5) * 0.6));   // crossing in front
        } else if (f > 0 && f < 20 && Math.abs(lat) < 2.4 && dot < -0.7 && e.w < 6.5) {
          if (car.id < o.id) target = Math.min(target, Math.max(0, (f - 7) * 0.5));
          else target = Math.min(target, 3.5);
        }
      }
      if (focus && Math.abs((focus.y || 0) - car.y - 1) < 4.5) {
        const dx = focus.x - car.x, dz = focus.z - car.z;
        const f = dx * car.hx + dz * car.hz, lat = Math.abs(dx * -car.hz + dz * car.hx);
        if (f > 2 && f < 20 && lat < 2.3) {
          const ps = opts2.playerInVehicle ? Math.max(0, opts2.playerSpeed || 0) : 0;
          target = Math.min(target, Math.max(ps, Math.max(0, (f - 6.5) * 0.5)));
          if (!opts2.playerInVehicle) target = Math.min(target, Math.max(0, (f - 6.5) * 0.5));
        }
      }
      for (const n of this.npcs) {
        if (n.gone || n.dead || !n.cross) continue;
        const dx = n.x - car.x, dz = n.z - car.z;
        const f = dx * car.hx + dz * car.hz, lat = Math.abs(dx * -car.hz + dz * car.hx);
        if (f > 2 && f < 15 && lat < 2.2) target = Math.min(target, Math.max(0, (f - 5) * 0.55));
      }
      const accel = target > car.speed ? (car.panic > 0 ? 5 : 2.6) : 6.5;
      car.speed += clamp(target - car.speed, -accel * dt, accel * dt);
      if (car.speed < 0.25 && target < 0.25 && car.panic <= 0) {
        car.stuckT += dt;
        if (car.stuckT > 30 && distFocus > 80) { this.spawnCar(car, focus, null); continue; }
      } else car.stuckT = 0;
      car.s += car.dir * car.speed * dt;
      if (car.s > e.len || car.s < 0) {
        const over = car.dir > 0 ? car.s - e.len : -car.s;
        const next = car.next && car.next !== 'none' ? car.next
          : this.chooseNext(e, car.dir, car.hx, car.hz, c => this.carEdgeOk(c, car.type));
        if (!next) { this.spawnCar(car, focus, null); continue; }   // dead end: recycle
        car.edge = next.e; car.dir = next.dir; car.next = null;
        car.s = next.dir > 0 ? over : next.e.len - over;
        car.s = clamp(car.s, 0, next.e.len);
      }
      this.placeCar(car, dt);
    }
  }

  updateNpcs(dt, focus, opts2) {
    for (const n of this.npcs) {
      if (n.gone) continue;
      const distFocus = Math.hypot(n.x - focus.x, n.z - focus.z);
      if (!n.edge || distFocus > AMBIENT.recycle || this.exclude(n.x, n.z)) {
        if (!n.dead) { this.spawnNpc(n, focus, null); continue; }
        if (distFocus > AMBIENT.recycle) { this.hideNpc(n); continue; }
      }
      if (n.dead) {
        n.deadT = (n.deadT || 0) + dt;
        n.c.animate(dt, 0, true, false, { state: 'fall' });
        if ((n.deadT > AMBIENT.npcDeadTime && distFocus > 50) || n.deadT > 45)
          this.spawnNpc(n, focus, null);
        continue;
      }
      let sp = n.speed;
      if (opts2.playerInVehicle && (opts2.playerSpeed || 0) > 7 && distFocus < 9) {
        n.flee = Math.max(n.flee, 1.2);
        // run away from the player along the pavement
        const p = this.pointAt(n.edge, n.s);
        if ((n.x - focus.x) * p.dx * n.dir + (n.z - focus.z) * p.dz * n.dir < 0) n.dir = -n.dir;
      }
      if (n.flee > 0) { n.flee -= dt; sp *= 2.6; }
      // occasional mid-block crossing on quiet streets
      n.crossT -= dt;
      if (!n.cross && n.crossT <= 0) {
        n.crossT = 35 + this.random() * 55;
        const e = n.edge;
        if (!e.bridge && e.rank <= 2 && e.w <= 9.5 && !PED_PATH_HW.has(e.hw))
          n.cross = { from: n.off, to: -n.off, t: 0, dur: Math.max(1.2, e.w / 1.25) };
      }
      if (n.cross) {
        n.cross.t += dt / n.cross.dur;
        const t = clamp(n.cross.t, 0, 1), ease = t * t * (3 - 2 * t);
        n.off = n.cross.from + (n.cross.to - n.cross.from) * ease;
        if (n.cross.t >= 1) { n.off = n.cross.to; n.cross = null; }
      }
      // building in the way (OSM outline at the road edge): cross or turn back
      n.checkT -= dt;
      if (n.checkT <= 0) {
        n.checkT = 0.8;
        if (!n.cross) {
          const p = this.pointAt(n.edge, n.s + n.dir * 3.5);
          const x = p.x - p.dz * n.off, z = p.z + p.dx * n.off;
          if (this.coverAt(x, z) === 2) {
            const otherX = p.x + p.dz * n.off, otherZ = p.z - p.dx * n.off;
            if (!n.edge.bridge && n.edge.w <= 13 && this.coverAt(otherX, otherZ) !== 2)
              n.cross = { from: n.off, to: -n.off, t: 0, dur: Math.max(1.2, n.edge.w / 1.25) };
            else n.dir = -n.dir;
          }
        }
      }
      n.s += n.dir * sp * dt;
      if (n.s > n.edge.len || n.s < 0) {
        const over = n.dir > 0 ? n.s - n.edge.len : -n.s;
        const p = this.pointAt(n.edge, clamp(n.s, 0, n.edge.len));
        const next = this.chooseNext(n.edge, n.dir, p.dx * n.dir, p.dz * n.dir,
          c => AMBIENT.npcWeight[c.hw] > 0 && !(c.bridge && c.w < 11) &&
            c.hw !== 'motorway' && c.hw !== 'trunk' && !c.link);
        if (!next) {   // dead end: a pedestrian just turns round
          n.dir = -n.dir;
          n.s = clamp(n.s, 0, n.edge.len);
        } else {
          const oldRightX = -p.dz * Math.sign(n.off), oldRightZ = p.dx * Math.sign(n.off);
          n.edge = next.e; n.dir = next.dir;
          n.s = clamp(next.dir > 0 ? over : next.e.len - over, 0, next.e.len);
          const q = this.pointAt(next.e, n.s);
          const side = Math.sign(oldRightX * -q.dz + oldRightZ * q.dx) || 1;
          n.off = side * this.npcOffset(next.e);
          n.cross = null;
          // sometimes cross at the junction instead of keeping the same side
          if (!next.e.bridge && next.e.rank <= 3 && next.e.w <= 13 &&
              !PED_PATH_HW.has(next.e.hw) && this.random() < 0.12)
            n.cross = { from: n.off, to: -n.off, t: 0, dur: Math.max(1.2, next.e.w / 1.25) };
        }
      }
      this.placeNpc(n);
      if (distFocus < 280) n.c.animate(dt, sp, true);
    }
  }

  // ---- taking vehicles ----------------------------------------------------------
  // the player takes this car: its body becomes the player's, a replacement
  // spawns elsewhere. Returns the old visual (old.type = the taken type;
  // car.type already describes the replacement).
  take(car, focus) {
    const old = car.v;
    old.type = car.type;
    if (old.group.parent) old.group.parent.remove(old.group);
    old.group.userData.owner = null;
    old.group.visible = true;
    car.type = this.randomKind();
    car.v = this.getVisual(car.type);
    car.v.group.userData.owner = { kind: 'traffic', ref: car };
    if (this.scene && this.scene.add) this.scene.add(car.v.group);
    car.dead = false; car.deadT = 0; car.pop = null; car.hp = 100; car.panic = 0;
    this.fill = true;
    if (!this.spawnCar(car, focus || this.lastFocus || { x: car.x, z: car.z }, null,
        { noNear: true, minD: 45, maxD: 175 }))
      this.hideCar(car);
    this.fill = false;
    return old;
  }
  takeParked(p, focus) {
    const old = p.v;
    old.type = p.type;
    if (old.group.parent) old.group.parent.remove(old.group);
    old.group.userData.owner = null;
    old.group.visible = true;
    p.type = AMBIENT.parkedTypes[Math.floor(this.random() * AMBIENT.parkedTypes.length)];
    p.kind = isScooter(p.type) ? 'scooter' : 'car';
    p.v = this.getVisual(p.type, true);
    p.v.group.userData.owner = { kind: 'parked', ref: p };
    if (this.scene && this.scene.add) this.scene.add(p.v.group);
    p.burnt = false; p.burntT = 0; p.hp = undefined;
    this.fill = true;
    if (!this.spawnParked(p, focus || this.lastFocus || { x: p.x, z: p.z }, null,
        { noNear: true, minD: 40 }))
      this.hideParked(p);
    this.fill = false;
    return old;
  }
}
