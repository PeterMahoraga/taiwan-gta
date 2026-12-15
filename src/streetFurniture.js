import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HIGHWAY_TYPES } from './chunkbin.js';
import { ISLAND_LOOK } from './config/island.js';
import { STREET_FURNITURE as SF } from './config/streetFurniture.js';
import { LC } from './islandData.js';
import { pointInRing, segDist } from './footprintCheck.js';
import { treeMaterial, leafColor } from './trees.js';

// Street furniture for the whole island: street lamps （路燈）, street trees
// （行道樹）, sidewalks/kerbs （人行道/路緣） and zebra crossings （斑馬線） that
// follow the player over the island tiles, outside the hand-built Taipei
// data area (src/city.js already dresses that). Built only from tiles
// already loaded in islandData (never fetches), like src/ambient.js.
//
// Everything is pooled/instanced or merged around a rebuild centre, so the
// whole system is at most 6 draw calls (+2 shadow casters) however dense
// the city: lamp poles+arms (instanced), lamp heads (instanced, emissive
// at night), ground light pools (instanced additive discs, night only, no
// PointLights), street trees (instanced), sidewalks (one merged
// vertex-coloured ribbon mesh), zebra/stop-line/tree-pit markings (one
// merged mesh, polygonOffset over the road). Instances and merged
// vertices are relative to the rebuild centre (the group sits there), so
// float32 vertices stay small 300 km from the origin (the same reason
// src/island.js builds per tile).
//
// Placement is deterministic along each road's arc length, so the same
// lamp/tree stands in the same place after every rebuild. Candidates are
// rejected on carriageways (any road, not just their own), inside building
// outlines (OSM + islandFill blocks), on bridges/tunnels/motorway mainline
// and link ramps, in water, too close to a junction, under a low bridge
// deck, on airside pavement (runway/taxiway/apron, with clearance), and
// wherever opts.exclude / opts.keepClear say no (the Taipei data rect,
// MRT station entrances). Lamps/trees also need an urban context
// (town/industrial/park/airport land cover or a building nearby), so a
// rural 省道 through farmland stays dark like the real thing, while an
// airport's landside roads （敦化北路/民權東路/航站聯外道） are dressed and
// its airside is not. Alley classes (service/living_street/pedestrian)
// generate too: most Taipei 巷弄 are OSM service roads, and excluding
// them left a player in one with no lamp/tree/sidewalk in sight (r14).
// A candidate whose kerbside spot is killed by a building front or a
// parallel lane retries a step in/out and a few metres along the road
// before giving up, and every urban way long enough gets at least one
// slot attempt however the spacing phase falls.
//
// Rebuilds are time-sliced: the first build and a teleport (>350 m) fill
// synchronously, ordinary movement rebuilds in ~5 ms slices per update()
// while the previous set stays on screen, then swaps atomically.
//
// Interface:
//   new StreetFurniture(scene, { islandData, groundY(x,z), exclude(x,z),
//     keepClear(x,z,r), quality })
//     keepClear may also be an mrt.inStation-style (x,z,poly) test: it is
//     first called with the radius, and if that throws it is retried with
//     null and remembered.
//   update(dt, focus {x,y,z}, { night })   night: boolean or 0..1
//   setQuality('low'|'medium'|'high')
//   setNight(night, snap)
//   stats { lamps, trees, crossings, sidewalkSegs, sidewalkLen, drawCalls,
//           triangles, capped, rebuilds, rebuildMs, radius, night, pending }
//   items { lamps, trees, crossings }  world positions of what is placed
//   dispose()
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hash2 = (a, b) => {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
// roads that count as a carriageway a lamp/tree/sidewalk must stay off
// (footways/paths are left out: OSM often draws them along the sidewalk)
const CARRIAGEWAY = new Set(['motorway', 'trunk', 'primary', 'secondary',
  'tertiary', 'residential', 'unclassified', 'service', 'living_street',
  'pedestrian', 'other']);
// airport land cover counts as urban so landside roads are dressed;
// the airside itself is kept clear by the aero clearance checks below
const URBAN_LC = new Set([LC.town, LC.industrial, LC.park, LC.airport]);
const CELL = 32, BCELL = 16;
const BUDGET_MS = 5;   // rebuild slice per update(), as ISLAND_LOOK.budgetMs

// growable typed vertex buffer for the merged meshes (position/normal/colour)
class Buf {
  constructor(capVerts = 8192) {
    this.pos = new Float32Array(capVerts * 3);
    this.nrm = new Float32Array(capVerts * 3);
    this.col = new Float32Array(capVerts * 3);
    this.n = 0;
  }
  quad(cx, cz, a, b, c, d, cc) {
    if (this.n + 6 > this.pos.length / 3) {
      for (const k of ['pos', 'nrm', 'col']) {
        const grown = new Float32Array(this[k].length * 2);
        grown.set(this[k]); this[k] = grown;
      }
    }
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const L = Math.hypot(nx, ny, nz) || 1; nx /= L; ny /= L; nz /= L;
    for (const p of [a, b, c, a, c, d]) {
      const i = this.n++ * 3;
      this.pos[i] = p[0] - cx; this.pos[i + 1] = p[1]; this.pos[i + 2] = p[2] - cz;
      this.nrm[i] = nx; this.nrm[i + 1] = ny; this.nrm[i + 2] = nz;
      this.col[i] = cc[0]; this.col[i + 1] = cc[1]; this.col[i + 2] = cc[2];
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, this.n * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nrm.slice(0, this.n * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, this.n * 3), 3));
    g.computeBoundingSphere();
    return g;
  }
}

export class StreetFurniture {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.data = opts.islandData || null;
    this.exclude = opts.exclude || (() => false);
    this.keepClearFn = opts.keepClear || null;
    this._keepClearPoly = false;   // learned: fn wants (x,z,poly), not (x,z,r)
    const ground = opts.groundY || opts.heightAt ||
      (this.data && this.data.heightAt ? (x, z) => this.data.heightAt(x, z) : () => 0);
    this.groundY = (x, z) => { const y = ground(x, z); return Number.isFinite(y) ? y : 0; };
    this.quality = SF.quality[opts.quality] ? opts.quality : 'high';
    this.cfg = SF.quality[this.quality];
    this.centre = null;            // {x,z} of the set on screen
    this._pending = null;          // { gen, centre } time-sliced rebuild
    this._deadline = Infinity;
    this.tileSig = null;
    this.checkT = 0;
    this.night = 0; this.nightTarget = 0;
    this.items = { lamps: [], trees: [], crossings: [], sidewalkPts: [] };
    this.stats = { lamps: 0, trees: 0, crossings: 0, sidewalkSegs: 0,
      sidewalkLen: 0, drawCalls: 0, triangles: 0, capped: { lamps: 0, trees: 0 },
      rebuilds: 0, rebuildMs: 0, radius: this.cfg.radius, night: 0, tiles: 0,
      pending: false };
    this._tileCache = new WeakMap();
    this.profile = !!opts.profile; this.timings = null;

    // --- pooled visuals (created once, counts set per rebuild) -------------
    this.group = new THREE.Group();
    this.group.userData.streetFurniture = true;
    const maxLamps = SF.quality.high.lamps, maxTrees = SF.quality.high.trees;
    this.poleMat = new THREE.MeshStandardMaterial({ color: SF.colors.pole,
      metalness: 0.55, roughness: 0.5 });
    this.headMat = new THREE.MeshStandardMaterial({ color: SF.colors.head,
      emissive: SF.colors.headEmissive, emissiveIntensity: 0, roughness: 0.4 });
    this.glowMat = new THREE.MeshBasicMaterial({ vertexColors: true,
      transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6,
      polygonOffsetUnits: -12 });
    this.sidewalkMat = new THREE.MeshStandardMaterial({ vertexColors: true,
      roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -1,
      polygonOffsetUnits: -2 });
    this.markMat = new THREE.MeshStandardMaterial({ vertexColors: true,
      roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -6,
      polygonOffsetUnits: -12 });
    const inst = (geo, mat, cap, shadow) => {
      const im = new THREE.InstancedMesh(geo, mat, cap);
      im.count = 0; im.frustumCulled = false;
      im.castShadow = !!shadow; im.receiveShadow = !shadow;
      this.group.add(im);
      return im;
    };
    this.poles = inst(lampPoleGeometry(), this.poleMat, maxLamps, true);
    this.heads = inst(lampHeadGeometry(), this.headMat, maxLamps, false);
    this.glow = inst(glowDiscGeometry(), this.glowMat, maxLamps, false);
    this.glow.renderOrder = 3; this.glow.visible = false;
    // treeMaterial() is the shared street-tree material (src/trees.js):
    // instance colour tints the crown, the trunk keeps its vertex colour
    this.trees = inst(streetTreeGeometry(), treeMaterial(), maxTrees, true);
    this.trees.receiveShadow = true;
    this.sidewalkMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.sidewalkMat);
    this.sidewalkMesh.frustumCulled = false;
    this.sidewalkMesh.receiveShadow = true; this.sidewalkMesh.renderOrder = 1;
    this.group.add(this.sidewalkMesh);
    this.markMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.markMat);
    this.markMesh.frustumCulled = false;
    this.markMesh.receiveShadow = true; this.markMesh.renderOrder = 2;
    this.group.add(this.markMesh);
    if (scene && scene.add) scene.add(this.group);
  }

  // ---- options -------------------------------------------------------------
  keepClear(x, z, r) {
    if (!this.keepClearFn) return false;
    if (this._keepClearPoly) return !!this.keepClearFn(x, z, null);
    try { return !!this.keepClearFn(x, z, r); }
    catch (e) {   // mrt.inStation(x,z,poly) chokes on a numeric radius
      this._keepClearPoly = true;
      return !!this.keepClearFn(x, z, null);
    }
  }
  setQuality(q) {
    if (!SF.quality[q] || q === this.quality) return;
    this.quality = q; this.cfg = SF.quality[q];
    this.stats.radius = this.cfg.radius;
    this._pending = null;
    if (this.centre) this.rebuild(this.centre);
  }
  setNight(night, snap = false) {
    this.nightTarget = typeof night === 'number' ? clamp(night, 0, 1) : night ? 1 : 0;
    if (snap) { this.night = this.nightTarget; this.applyNight(); }
  }
  applyNight() {
    this.headMat.emissiveIntensity = SF.lamp.headEmissive * this.night;
    this.glowMat.opacity = SF.lamp.glowOpacity * this.night;
    this.glow.visible = this.night > 0.02 && this.glow.count > 0;
    this.stats.night = Math.round(this.night * 100) / 100;
  }
  dispose() {
    this._pending = null;
    if (this.group.parent) this.group.parent.remove(this.group);
    else if (this.scene && this.scene.remove) this.scene.remove(this.group);
    for (const im of [this.poles, this.heads, this.glow, this.trees]) {
      im.geometry.dispose(); im.dispose();
    }
    this.sidewalkMesh.geometry.dispose();
    this.markMesh.geometry.dispose();
    // treeMaterial() is shared with the city trees: leave it alone
    for (const m of [this.poleMat, this.headMat, this.glowMat,
      this.sidewalkMat, this.markMat]) m.dispose();
    this.items = { lamps: [], trees: [], crossings: [], sidewalkPts: [] };
  }

  // ---- streaming -------------------------------------------------------------
  tilesNear(focus) {
    if (!this.data || !this.data.tiles) return [];
    const R = this.cfg.radius + 90, out = [];
    for (const t of this.data.tiles.values()) {
      if (!t || !t.roads) continue;
      const dx = Math.max(t.tx * 1024 - focus.x, 0, focus.x - (t.tx + 1) * 1024);
      const dz = Math.max(t.tz * 1024 - focus.z, 0, focus.z - (t.tz + 1) * 1024);
      if (dx * dx + dz * dz <= R * R) out.push(t);
    }
    return out;
  }
  update(dt, focus, opts = {}) {
    if (!focus) focus = this.centre || { x: 0, z: 0 };
    if (opts.night !== undefined) this.setNight(opts.night);
    if (this.night !== this.nightTarget) {
      const k = dt > 0 ? 1 - Math.exp(-dt * 3) : 1;
      this.night += (this.nightTarget - this.night) * k;
      if (Math.abs(this.nightTarget - this.night) < 0.005) this.night = this.nightTarget;
      this.applyNight();
    }
    const dist = this.centre
      ? Math.hypot(focus.x - this.centre.x, focus.z - this.centre.z) : Infinity;
    if (dist > 350) {           // first build / teleport: fill now
      this._pending = null;
      this.rebuild(focus);
      return;
    }
    const startPending = () => {
      const sig = this._sigNear(focus);
      this._pending = { gen: this._rebuildGen(focus),
        centre: { x: Math.round(focus.x), z: Math.round(focus.z) },
        sig, sigTiles: sig ? sig.split(';').length : 0 };
    };
    // tiles streaming in (or islandFill blocks appearing) under a player who
    // has not moved far enough to trigger a rebuild on distance alone.
    // Checked even while a rebuild is pending: a pending build that started
    // before its tiles arrived would otherwise swap in an empty set and
    // only then start again. dt<=0 (paused frame) still counts a frame, so
    // the check cannot be starved.
    this.checkT -= dt > 0 ? dt : 1 / 60;
    if (this.checkT <= 0) {
      this.checkT = 0.25;
      const sig = this._sigNear(focus);
      const empty = !this.stats.lamps && !this.stats.trees &&
        !this.stats.sidewalkSegs;
      if (sig && empty && sig !== this.tileSig) {
        // arrived/teleported before the tiles did and the set on screen is
        // empty: fill synchronously now the data is here, do not make the
        // player wait out a time-sliced rebuild of an empty street
        this._pending = null;
        this.rebuild(focus);
        return;
      }
      if (sig !== this.tileSig && !this._pending) startPending();
      else if (this._pending && sig !== this._pending.sig &&
          (sig ? sig.split(';').length : 0) > this._pending.sigTiles)
        startPending();   // more tiles than the pending build started with
    }
    if (dist > this.cfg.rebuildMove && !this._pending) startPending();
    if (this._pending) {
      // Driving fast: only abandon the pending build when its centre is so
      // far behind that the swapped set would barely cover the player.
      // Restarting at rebuildMove*2.2 starved the swap entirely in dense
      // districts, where a rebuild takes many 5 ms slices: the centre kept
      // going stale before the build ever finished.
      if (Math.hypot(focus.x - this._pending.centre.x,
          focus.z - this._pending.centre.z) > Math.max(320, this.cfg.radius * 0.8))
        startPending();
      this._deadline = performance.now() + BUDGET_MS;
      if (this._pending.gen.next().done) this._pending = null;
      this.stats.pending = !!this._pending;
    }
  }
  _sigNear(focus) {
    return this.tilesNear(focus)
      .map(t => t.tx + ',' + t.tz + ':' + (t.fill ? t.fill.length : 0))
      .sort().join(';');
  }
  // build everything around focus now (teleport, quality change, tests)
  rebuild(focus) {
    this._deadline = Infinity;
    const gen = this._rebuildGen(focus);
    while (!gen.next().done) { /* run to completion */ }
    this.stats.pending = false;
  }

  // ---- per-tile caches ---------------------------------------------------------
  // Roads/buildings keep their tile-local points (no copy); ox/oz is the
  // tile centre. Only boxes, lengths and (lazily) arc-length tables are new.
  tileCache(t) {
    const fillN = t.fill ? t.fill.length : 0;
    let c = this._tileCache.get(t);
    if (c && c.fillN === fillN) return c;
    const roads = [];
    for (const r of t.roads) {
      const hw = HIGHWAY_TYPES[r.hw], n = r.pts.length / 2;
      if (n < 2) continue;
      let x0 = 1e18, x1 = -1e18, z0 = 1e18, z1 = -1e18, len = 0;
      for (let k = 0; k < n; k++) {
        const x = r.pts[k * 2] + t.cx, z = r.pts[k * 2 + 1] + t.cz;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
        if (k) len += Math.hypot(x - (r.pts[k * 2 - 2] + t.cx), z - (r.pts[k * 2 - 1] + t.cz));
      }
      const W = ISLAND_LOOK.roadWidth[hw] ?? 4;
      roads.push({ hw, flags: r.flags, layer: r.layer || 0, lanes: r.lanes || 0,
        name: r.name || '', pts: r.pts, ox: t.cx, oz: t.cz, cum: null, len,
        bbox: [x0, x1, z0, z1],
        w: r.lanes ? Math.max(W, Math.min(30, r.lanes * 3.3)) : W,
        rank: ISLAND_LOOK.roadRank[hw] ?? 0,
        bridge: !!(r.flags & 1), tunnel: !!(r.flags & 2),
        oneway: !!(r.flags & 4), link: !!(r.flags & 8),
        deck: (r.flags & 1) && r.deck ? r.deck : null });
    }
    const buildings = [];
    for (const b of t.buildings.concat(t.fill || [])) {
      const n = b.pts.length / 2; if (n < 3) continue;
      let x0 = 1e18, x1 = -1e18, z0 = 1e18, z1 = -1e18;
      for (let k = 0; k < n; k++) {
        const x = b.pts[k * 2] + t.cx, z = b.pts[k * 2 + 1] + t.cz;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      buildings.push({ pts: b.pts, ox: t.cx, oz: t.cz, bbox: [x0, x1, z0, z1] });
    }
    c = { fillN, roads, buildings };
    this._tileCache.set(t, c);
    return c;
  }
  cumOf(r) {
    if (r.cum) return r.cum;
    const n = r.pts.length / 2, cum = new Float32Array(n);
    for (let k = 1; k < n; k++)
      cum[k] = cum[k - 1] + Math.hypot(r.pts[k * 2] - r.pts[k * 2 - 2],
        r.pts[k * 2 + 1] - r.pts[k * 2 - 1]);
    return (r.cum = cum);
  }
  // point + heading at arc length s on a cached road (world coordinates)
  pointAt(r, s) {
    const cum = this.cumOf(r);
    s = clamp(s, 0, r.len);
    let lo = 1, hi = cum.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < s) lo = mid + 1; else hi = mid; }
    const i = Math.max(1, lo), seg = cum[i] - cum[i - 1] || 1e-6;
    const t = (s - cum[i - 1]) / seg, p = r.pts;
    return { x: r.ox + p[i * 2 - 2] + (p[i * 2] - p[i * 2 - 2]) * t,
      z: r.oz + p[i * 2 - 1] + (p[i * 2 + 1] - p[i * 2 - 1]) * t,
      dx: (p[i * 2] - p[i * 2 - 2]) / seg, dz: (p[i * 2 + 1] - p[i * 2 - 1]) / seg };
  }
  urbanAt(x, z, builtCells) {
    if (this.data && this.data.landAt) {
      const lc = this.data.landAt(x, z);
      if (URBAN_LC.has(lc)) return true;
      if (lc === LC.sea || lc === LC.water) return false;
    }
    // a building within roughly one cell (32-64 m) also makes it urban:
    // villages whose land cover OSM left untagged still get lamps
    const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
    for (let a = ci - 1; a <= ci + 1; a++)
      for (let b = cj - 1; b <= cj + 1; b++)
        if (builtCells.has(a * 100003 + b)) return true;
    return !this.data || !this.data.landAt;
  }
  wetAt(x, z) {
    if (!this.data || !this.data.landAt) return false;
    const lc = this.data.landAt(x, z);
    return lc === LC.sea || lc === LC.water;
  }

  // ---- the rebuild (generator: yields when the frame budget is spent) ----------
  * _rebuildGen(focus) {
    const t0 = performance.now();
    const over = () => performance.now() > this._deadline;
    const mark = this.profile
      ? (this.timings = {}, n => { this.timings[n] = Math.round((performance.now() - t0) * 10) / 10; })
      : () => {};
    const R = this.cfg.radius, cx = Math.round(focus.x), cz = Math.round(focus.z);
    const tiles = this.tilesNear(focus);
    const tileSig = this._sigNear(focus);
    const nearBox = (b, m) => {
      const dx = Math.max(b[0] - cx, 0, cx - b[1]), dz = Math.max(b[2] - cz, 0, cz - b[3]);
      return dx * dx + dz * dz <= (R + m) * (R + m);
    };
    const roads = [], stubRoads = [], buildings = [];
    for (const t of tiles) {
      const c = this.tileCache(t);
      for (const r of c.roads) {
        if (!nearBox(r.bbox, 70)) continue;
        // short stubs generate nothing, but they are still carriageway a
        // lamp/tree must stay off (an alley tree landed on one, r14 test)
        if (r.len >= 6) roads.push(r); else stubRoads.push(r);
      }
      for (const b of c.buildings) if (nearBox(b.bbox, 90)) buildings.push(b);
      if (over()) yield;
    }
    roads.forEach((r, i) => { r._sfId = i; });
    mark('collect');

    // spatial grids. Carriageway segments are inserted into every cell
    // their box (grown by half width + 1.5 m) overlaps, so a query reads
    // one cell and still finds every segment within 1.5 m of its edge —
    // every clearance threshold below is smaller than that.
    const segGrid = new Map(), bldGrid = new Map(), builtCells = new Set();
    const gridPush = (map, cell, x, z, v) => {
      const k = Math.floor(x / cell) * 100003 + Math.floor(z / cell);
      let l = map.get(k); if (!l) map.set(k, l = []);
      l.push(v);
    };
    const addSeg = s => {
      // split long segments first: a 800 m diagonal's box would otherwise
      // be inserted into hundreds of cells it never passes near
      const segLen = Math.hypot(s.bx - s.ax, s.bz - s.az);
      if (segLen > 40) {
        const m = Math.ceil(segLen / 40);
        for (let i = 0; i < m; i++) {
          const u0 = i / m, u1 = (i + 1) / m;
          addSeg({ ...s,
            ax: s.ax + (s.bx - s.ax) * u0, az: s.az + (s.bz - s.az) * u0,
            bx: s.ax + (s.bx - s.ax) * u1, bz: s.az + (s.bz - s.az) * u1,
            deckA: s.deckA != null ? s.deckA + (s.deckB - s.deckA) * u0 : null,
            deckB: s.deckA != null ? s.deckA + (s.deckB - s.deckA) * u1 : null });
        }
        return;
      }
      const grow = s.grow || 1.5;
      const x0 = Math.min(s.ax, s.bx) - s.half - grow, x1 = Math.max(s.ax, s.bx) + s.half + grow;
      const z0 = Math.min(s.az, s.bz) - s.half - grow, z1 = Math.max(s.az, s.bz) + s.half + grow;
      const dx = Math.max(x0 - cx, 0, cx - x1), dz = Math.max(z0 - cz, 0, cz - z1);
      if (dx * dx + dz * dz > (R + 45) * (R + 45)) return;
      for (let a = Math.floor(x0 / CELL); a <= Math.floor(x1 / CELL); a++)
        for (let b = Math.floor(z0 / CELL); b <= Math.floor(z1 / CELL); b++) {
          const k = a * 100003 + b;
          let l = segGrid.get(k); if (!l) segGrid.set(k, l = []);
          l.push(s);
        }
    };
    let gi = 0;
    for (const r of roads.concat(stubRoads)) {
      if (r.tunnel || !CARRIAGEWAY.has(r.hw)) continue;
      const cum = this.cumOf(r);
      for (let k = 1; k < cum.length; k++) {
        addSeg({ ax: r.ox + r.pts[k * 2 - 2], az: r.oz + r.pts[k * 2 - 1],
          bx: r.ox + r.pts[k * 2], bz: r.oz + r.pts[k * 2 + 1], half: r.w / 2, road: r,
          bridge: r.bridge,
          deckA: r.deck ? r.deck[k - 1] : null, deckB: r.deck ? r.deck[k] : null });
      }
      if ((++gi & 63) === 0 && over()) yield;
    }
    // rails and airfield strips are carriageways too (never plant on them).
    // Runway/taxiway centrelines (aero kind 0/1) go into the segment grid
    // grown by the largest airside clearance, so one cell lookup finds
    // every strip within tree-clearance of a candidate; apron/helipad
    // outlines (kind 2/4) are polygons and are tested as such. Kind 3
    // (aerodrome boundary) is deliberately not airside: landside terminal
    // roads sit inside it and must still get furniture.
    const airsidePolys = [];
    let hasAirside = false;
    for (const t of tiles) {
      for (const r of t.rails) {
        if (r.flags & 2) continue;
        for (let k = 2; k < r.pts.length; k += 2)
          addSeg({ ax: t.cx + r.pts[k - 2], az: t.cz + r.pts[k - 1],
            bx: t.cx + r.pts[k], bz: t.cz + r.pts[k + 1], half: 2.6, road: null });
      }
      for (const a of t.aero) {
        if (a.kind === 2 || a.kind === 4) {
          if (a.pts.length < 6) continue;
          let x0 = 1e18, x1 = -1e18, z0 = 1e18, z1 = -1e18;
          for (let k = 0; k < a.pts.length; k += 2) {
            const x = t.cx + a.pts[k], z = t.cz + a.pts[k + 1];
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (z < z0) z0 = z; if (z > z1) z1 = z;
          }
          if (nearBox([x0, x1, z0, z1], SF.airside.tree + 4))
            airsidePolys.push({ pts: a.pts, ox: t.cx, oz: t.cz, bbox: [x0, x1, z0, z1] });
          continue;
        }
        if (a.kind !== 0 && a.kind !== 1) continue;
        const half = (a.width > 5 ? a.width : a.kind === 0 ? 45 : 18) / 2;
        for (let k = 2; k < a.pts.length; k += 2)
          addSeg({ ax: t.cx + a.pts[k - 2], az: t.cz + a.pts[k - 1],
            bx: t.cx + a.pts[k], bz: t.cz + a.pts[k + 1], half, road: null,
            airside: true, grow: SF.airside.tree + 1.5 });
        hasAirside = true;
      }
    }
    gi = 0;
    for (const b of buildings) {
      for (let a = Math.floor(b.bbox[0] / CELL); a <= Math.floor(b.bbox[1] / CELL); a++)
        for (let j = Math.floor(b.bbox[2] / CELL); j <= Math.floor(b.bbox[3] / CELL); j++)
          builtCells.add(a * 100003 + j);
      if (nearBox(b.bbox, 4))
        for (let a = Math.floor(b.bbox[0] / BCELL); a <= Math.floor(b.bbox[1] / BCELL); a++)
          for (let j = Math.floor(b.bbox[2] / BCELL); j <= Math.floor(b.bbox[3] / BCELL); j++) {
            const k = a * 100003 + j;
            let l = bldGrid.get(k); if (!l) bldGrid.set(k, l = []);
            l.push(b);
          }
      if ((++gi & 255) === 0 && over()) yield;
    }
    mark('grids');
    // distance outside the nearest carriageway edge (negative = on it,
    // capped at 1.5 by the grid); a bridge deck only counts when the
    // candidate (topY) would actually reach it, so the street under a
    // viaduct still gets its lamps and sidewalk
    const roadClear = (x, z, topY, skipRoad) => {
      let best = 1.5;
      const list = segGrid.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) || [];
      for (const s of list) {
        if (s.airside) continue;
        if (skipRoad && s.road === skipRoad) continue;
        if (x < Math.min(s.ax, s.bx) - s.half - 1.5 || x > Math.max(s.ax, s.bx) + s.half + 1.5 ||
            z < Math.min(s.az, s.bz) - s.half - 1.5 || z > Math.max(s.az, s.bz) + s.half + 1.5) continue;
        const d = segDist(x, z, s.ax, s.az, s.bx, s.bz) - s.half;
        if (d >= best) continue;
        if (s.bridge && topY !== null && s.deckA !== null) {
          const ex = s.bx - s.ax, ez = s.bz - s.az, l2 = ex * ex + ez * ez || 1e-9;
          const u = clamp(((x - s.ax) * ex + (z - s.az) * ez) / l2, 0, 1);
          if (topY < s.deckA + (s.deckB - s.deckA) * u - 0.6) continue;
        }
        best = d;
      }
      return best;
    };
    const buildingClear = (x, z, margin) => {
      const list = bldGrid.get(Math.floor(x / BCELL) * 100003 + Math.floor(z / BCELL)) || [];
      for (const b of list) {
        if (x < b.bbox[0] - margin || x > b.bbox[1] + margin ||
            z < b.bbox[2] - margin || z > b.bbox[3] + margin) continue;
        const lx = x - b.ox, lz = z - b.oz, p = b.pts;
        if (pointInRing(p, lx, lz)) return false;
        if (margin > 0)
          for (let k = 0, j = p.length - 2; k < p.length; j = k, k += 2)
            if (segDist(lx, lz, p[j], p[j + 1], p[k], p[k + 1]) < margin) return false;
      }
      return true;
    };
    const inBuilding = (x, z) => !buildingClear(x, z, 0);
    // distance outside the nearest airside pavement (runway/taxiway edge
    // or apron/helipad outline; negative = on it), capped at the tree
    // clearance. The segment grid insertion above is grown by that much,
    // so the candidate's own cell holds every strip that could matter.
    const airsideClear = (x, z) => {
      let best = SF.airside.tree + 1;
      if (!hasAirside && !airsidePolys.length) return best;
      const list = segGrid.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) || [];
      for (const s of list) {
        if (!s.airside) continue;
        const d = segDist(x, z, s.ax, s.az, s.bx, s.bz) - s.half;
        if (d < best) best = d;
      }
      for (const b of airsidePolys) {
        if (x < b.bbox[0] - best || x > b.bbox[1] + best ||
            z < b.bbox[2] - best || z > b.bbox[3] + best) continue;
        const lx = x - b.ox, lz = z - b.oz, p = b.pts;
        if (pointInRing(p, lx, lz)) return -1;
        for (let k = 0, j = p.length - 2; k < p.length; j = k, k += 2) {
          const d = segDist(lx, lz, p[j], p[j + 1], p[k], p[k + 1]);
          if (d < best) best = d;
        }
      }
      return best;
    };

    // junction nodes: vertices shared by 2+ ground roads (as src/ambient.js)
    const nodeRoads = roads.filter(r => !r.bridge && !r.tunnel && !r.link &&
      r.hw !== 'motorway' && CARRIAGEWAY.has(r.hw));
    const vkey = (r, x, z) => Math.round(x * 2) + ',' + Math.round(z * 2) + ',' +
      (r.layer > 0 ? 'L' + r.layer : 'g');
    const use = new Map();
    gi = 0;
    for (const r of nodeRoads) {
      const seen = new Set();
      for (let k = 0; k < r.pts.length; k += 2)
        seen.add(vkey(r, r.ox + r.pts[k], r.oz + r.pts[k + 1]));
      for (const k of seen) use.set(k, (use.get(k) || 0) + 1);
      if ((++gi & 127) === 0 && over()) yield;
    }
    const nodes = new Map();
    gi = 0;
    for (const r of nodeRoads) {
      const n = r.pts.length / 2;
      for (let vi = 0; vi < n; vi++) {
        const x = r.ox + r.pts[vi * 2], z = r.oz + r.pts[vi * 2 + 1], k = vkey(r, x, z);
        if ((use.get(k) || 0) < 2) continue;
        let node = nodes.get(k);
        if (!node) nodes.set(k, node = { x, z, arms: [], maxHalf: 0 });
        if (vi > 0) node.arms.push({ r, vi, dir: -1 });
        if (vi < n - 1) node.arms.push({ r, vi, dir: 1 });
        node.maxHalf = Math.max(node.maxHalf, r.w / 2);
      }
      if ((++gi & 127) === 0 && over()) yield;
    }
    const nodeList = [...nodes.values()].filter(nd => {
      const seen = new Set();
      nd.arms = nd.arms.filter(a => {
        const k = a.r._sfId + '|' + a.vi + '|' + a.dir;
        if (seen.has(k)) return false; seen.add(k); return true;
      });
      nd.ranks = nd.arms.map(a => a.r.rank).sort((a, b) => b - a);
      return nd.arms.length >= 3;
    });
    const nodeGrid = new Map();
    for (const nd of nodeList) gridPush(nodeGrid, CELL, nd.x, nd.z, nd);
    const nearNode = (x, z, extra) => {
      const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
      for (let a = ci - 1; a <= ci + 1; a++) for (let b = cj - 1; b <= cj + 1; b++)
        for (const nd of nodeGrid.get(a * 100003 + b) || [])
          if (Math.hypot(x - nd.x, z - nd.z) < nd.maxHalf + extra) return true;
      return false;
    };
    mark('nodes');

    const distC = (x, z) => Math.hypot(x - cx, z - cz);
    const slopeAt = (x, z) => Math.hypot(
      this.groundY(x + 3, z) - this.groundY(x - 3, z),
      this.groundY(x, z + 3) - this.groundY(x, z - 3)) / 6;
    // shared candidate rejection for lamps and trees; returns ground y
    const spotOk = (x, z, o) => {
      if (distC(x, z) > R) return false;
      if (this.exclude(x, z) || this.keepClear(x, z, o.keepR)) return false;
      if (this.wetAt(x, z) || !this.urbanAt(x, z, builtCells)) return false;
      if (o.airside && airsideClear(x, z) < o.airside) return false;
      if (nearNode(x, z, o.nodeExtra)) return false;
      const y = this.groundY(x, z);
      if (roadClear(x, z, y + o.topH, null) < o.roadMargin) return false;
      if (!buildingClear(x, z, o.buildingMargin)) return false;
      return y;
    };
    const gapGrid = cell => {
      const map = new Map();
      return {
        ok(x, z, gap) {
          const ci = Math.floor(x / cell), cj = Math.floor(z / cell);
          for (let a = ci - 1; a <= ci + 1; a++) for (let b = cj - 1; b <= cj + 1; b++)
            for (const p of map.get(a * 100003 + b) || [])
              if (Math.hypot(x - p[0], z - p[1]) < gap) return false;
          return true;
        },
        add(x, z) { gridPush(map, cell, x, z, [x, z]); },
      };
    };
    // generation order: main roads first (they win the gap checks), then a
    // stable hash so the same duplicates survive every rebuild
    const roadOrder = (a, b) => b.rank - a.rank ||
      hash2(Math.round(a.ox + a.pts[0]), Math.round(a.oz + a.pts[1])) -
      hash2(Math.round(b.ox + b.pts[0]), Math.round(b.oz + b.pts[1]));
    const phaseOf = r => hash2(Math.round((r.ox + r.pts[0]) * 2),
      Math.round((r.oz + r.pts[1]) * 2));
    const ordered = [...roads].sort(roadOrder);

    // Candidate spot search shared by lamps and trees: the kerbside spot
    // first, then a step further out (past a parallel service lane), then
    // a step in toward the kerb (in front of a building front), then the
    // same offsets a few metres along the road (past a junction mouth or
    // a driveway). Without this, one building outline or parallel lane at
    // exactly kerb+0.78 m silently deleted the lamp for that whole slot.
    const trySpot = (r, s0, side, offsets, spacing, o, accept) => {
      for (const ds of [0, spacing * 0.24, -spacing * 0.24]) {
        const s = s0 + ds;
        if (s < 2.5 || s > r.len - 2.5) continue;
        const p = this.pointAt(r, s);
        for (const off of offsets) {
          // left normal is (dz,-dx); side +1 = left kerb
          const x = p.x + p.dz * off * side, z = p.z - p.dx * off * side;
          const y = spotOk(x, z, o);
          if (y === false || (accept && !accept(x, z))) continue;
          return { x, z, y, p };
        }
      }
      return null;
    };
    // slot arc-lengths for one way: phase-staggered by spacing, but a way
    // shorter than the phase offset still gets one slot near its middle
    // (OSM splits Taipei streets into many short ways; a 40 m alley whose
    // phase landed past its end used to get no lamp at all)
    const slotsOf = (r, spacing, phase) => {
      const out = [];
      for (let s = phase * spacing + spacing * 0.5; s < r.len - 3; s += spacing)
        if (s >= 3) out.push(s);
      if (!out.length && r.len >= 14) out.push(r.len / 2);
      return out;
    };

    // ---- lamps ---------------------------------------------------------------
    const lampCand = [], lampGap = gapGrid(16);
    gi = 0;
    for (const r of ordered) {
      const cfg = SF.lamp[r.hw];
      if (cfg && !r.bridge && !r.tunnel && !r.link) {
        const spacing = cfg.spacing * this.cfg.spacingScale;
        const base = r.w / 2 + SF.lamp.kerbOffset;
        const offsets = [base, base + 0.9, base + 1.8, r.w / 2 + SF.lamp.roadMargin];
        const o = { keepR: 1.2, nodeExtra: 4.5, topH: cfg.height,
          roadMargin: SF.lamp.roadMargin, buildingMargin: SF.lamp.buildingMargin,
          airside: SF.airside.lamp };
        let slot = 0;
        for (const s of slotsOf(r, spacing, phaseOf(r))) {
          const sides = cfg.bothSides ? [1, -1]
            : [(slot + (phaseOf(r) > 0.5 ? 1 : 0)) % 2 ? 1 : -1];
          slot++;
          for (const side of sides) {
            const spot = trySpot(r, s, side, offsets, spacing, o,
              (x, z) => lampGap.ok(x, z, SF.lamp.minGap));
            if (!spot) continue;
            lampGap.add(spot.x, spot.z);
            lampCand.push({ x: spot.x, z: spot.z, y: spot.y, hw: r.hw, rank: r.rank,
              yaw: Math.atan2(-spot.p.dz * side, spot.p.dx * side),   // arm toward the road
              height: cfg.height, arm: cfg.arm, glow: cfg.glow,
              score: distC(spot.x, spot.z) - r.rank * 35 });
          }
        }
      }
      if ((++gi & 31) === 0 && over()) yield;
    }
    lampCand.sort((a, b) => a.score - b.score);
    const lamps = lampCand.slice(0, this.cfg.lamps);
    const cappedLamps = lampCand.length - lamps.length;
    mark('lamps');

    // ---- trees -----------------------------------------------------------------
    const treeCand = [], treeGap = gapGrid(12), lampPts = gapGrid(12);
    for (const l of lamps) lampPts.add(l.x, l.z);
    gi = 0;
    for (const r of ordered) {
      const spacing0 = SF.tree.spacing[r.hw];
      if (spacing0 && !r.bridge && !r.tunnel && !r.link &&
          !((r.hw === 'residential' || r.hw === 'unclassified') && r.w < SF.tree.minRoadWidth)) {
        const spacing = spacing0 * this.cfg.spacingScale;
        const sw = SF.sidewalk.width[r.hw] || 0;
        const base = r.w / 2 + (sw ? Math.max(1.1, sw - 0.85) : 1.35);
        const offsets = [base, base + 0.9,
          Math.max(r.w / 2 + 0.85, base - 0.6), base + 1.8];
        const o = { keepR: 2.2, nodeExtra: 7, topH: 7,
          roadMargin: SF.tree.roadMargin, buildingMargin: SF.tree.buildingMargin,
          airside: SF.airside.tree };
        // staggered half a spacing against the lamps, opposite phase per side
        for (const side of [1, -1]) {
          const phase = (phaseOf(r) + 0.5 + (side > 0 ? 0 : 0.5)) % 1;
          for (const s of slotsOf(r, spacing, phase)) {
            const spot = trySpot(r, s, side, offsets, spacing, o,
              (x, z) => slopeAt(x, z) <= SF.tree.maxSlope &&
                treeGap.ok(x, z, SF.tree.minGap) &&
                lampPts.ok(x, z, SF.tree.lampGap));
            if (!spot) continue;
            treeGap.add(spot.x, spot.z);
            const h = hash2(Math.round(spot.x * 2), Math.round(spot.z * 2));
            treeCand.push({ x: spot.x, z: spot.z, y: spot.y, hw: r.hw, rank: r.rank,
              yaw: h * Math.PI * 2, scale: 0.85 + h * 0.4, seed: h,
              score: distC(spot.x, spot.z) - r.rank * 35 });
          }
        }
      }
      if ((++gi & 31) === 0 && over()) yield;
    }
    treeCand.sort((a, b) => a.score - b.score);
    const trees = treeCand.slice(0, this.cfg.trees);
    const cappedTrees = treeCand.length - trees.length;
    mark('trees');

    // ---- sidewalks ---------------------------------------------------------------
    const swBuf = new Buf(32768);
    const swPts = [];   // segment midpoints, for tests/diagnostics
    let swSegs = 0, swLen = 0;
    gi = 0;
    for (const r of roads) {
      const sw = SF.sidewalk.width[r.hw];
      if (sw && !r.bridge && !r.tunnel && !r.link) {
        const step = r.rank >= 2 ? SF.sidewalk.step : SF.sidewalk.stepMinor,
          inner = r.w / 2 + 0.02, outer = inner + sw;
        const topLift = ISLAND_LOOK.roadLift + r.rank * 0.012 + SF.sidewalk.lift;
        let p0 = this.pointAt(r, 0), y0 = this.groundY(p0.x, p0.z) + topLift;
        for (let s = 0; s < r.len - 2; s += step) {
          const s1 = Math.min(r.len, s + step);
          const p1 = this.pointAt(r, s1), y1 = this.groundY(p1.x, p1.z) + topLift;
          const pmx = (p0.x + p1.x) / 2, pmz = (p0.z + p1.z) / 2;
          if (distC(pmx, pmz) <= R) {
            let mdx = p0.dx + p1.dx, mdz = p0.dz + p1.dz;
            const ml = Math.hypot(mdx, mdz) || 1; mdx /= ml; mdz /= ml;
            for (const side of [1, -1]) {
              const mx = pmx + mdz * (inner + sw / 2) * side;
              const mz = pmz - mdx * (inner + sw / 2) * side;
              if (this.exclude(mx, mz) || this.keepClear(mx, mz, sw / 2)) continue;
              if (this.wetAt(mx, mz)) continue;
              if (airsideClear(mx, mz) < SF.airside.sidewalk) continue;
              // minor-road bands only where it is actually built up, so a
              // rural lane does not grow a pavement through farmland
              if (r.rank < 2 && !this.urbanAt(mx, mz, builtCells)) continue;
              // the band must not run across another carriageway (junction,
              // driveway) or through a building fronting the road edge
              if (roadClear(mx, mz, this.groundY(mx, mz) + 1, r) < 0.1) continue;
              const ix = pmx + mdz * (inner + 0.4) * side, iz = pmz - mdx * (inner + 0.4) * side;
              const ox = pmx + mdz * (outer - 0.4) * side, oz = pmz - mdx * (outer - 0.4) * side;
              if (inBuilding(ix, iz) && inBuilding(ox, oz)) continue;
              // steep cross-slope (hillside cut): a flat slab would float/bury
              if (Math.abs(this.groundY(ox, oz) - this.groundY(ix, iz)) > 0.9) continue;
              const at = (p, off, y) => [p.x + p.dz * off * side, y, p.z - p.dx * off * side];
              const i0 = at(p0, inner, y0), i1 = at(p1, inner, y1);
              const o0 = at(p0, outer, y0), o1 = at(p1, outer, y1);
              const ib0 = [i0[0], y0 - SF.sidewalk.lift - 0.04, i0[2]];
              const ib1 = [i1[0], y1 - SF.sidewalk.lift - 0.04, i1[2]];
              const ob0 = [o0[0], y0 - 0.5, o0[2]], ob1 = [o1[0], y1 - 0.5, o1[2]];
              // per-slab shade so the pavement reads as slabs, not a ramp
              // (r15: widened with the darker top colour, hand-painted feel)
              const shade = 0.88 + hash2(Math.round(pmx), Math.round(pmz) + side) * 0.2;
              const top = SF.sidewalk.topColor.map(v => v * shade);
              // winding (x east, z south): top up, kerb toward road, outer out
              if (side > 0) {
                swBuf.quad(cx, cz, o0, i0, i1, o1, top);
                swBuf.quad(cx, cz, i0, ib0, ib1, i1, SF.sidewalk.kerbColor);
                swBuf.quad(cx, cz, o0, o1, ob1, ob0, SF.sidewalk.kerbColor);
              } else {
                swBuf.quad(cx, cz, i0, o0, o1, i1, top);
                swBuf.quad(cx, cz, i0, i1, ib1, ib0, SF.sidewalk.kerbColor);
                swBuf.quad(cx, cz, o0, ob0, ob1, o1, SF.sidewalk.kerbColor);
              }
              swSegs++; swLen += s1 - s;
              swPts.push({ x: mx, z: mz, hw: r.hw });
            }
          }
          p0 = p1; y0 = y1;
          if ((++gi & 63) === 0 && over()) yield;
        }
      }
    }
    mark('sidewalks');

    // ---- zebra crossings + stop lines + tree pits (one markings mesh) ------------
    const mkBuf = new Buf(16384);
    const crossings = [];
    const armPoint = (a, d) => {
      // d metres from the node along the arm; heading away from the node
      const r = a.r, cum = this.cumOf(r);
      const p = this.pointAt(r, clamp(cum[a.vi] + a.dir * d, 0, r.len));
      return { x: p.x, z: p.z, dx: p.dx * a.dir, dz: p.dz * a.dir };
    };
    gi = 0;
    for (const nd of nodeList) {
      if ((++gi & 15) === 0 && over()) yield;
      if (distC(nd.x, nd.z) > R) continue;
      // major junction: a secondary-or-better road meeting a tertiary-or-
      // better (the signalised set in src/ambient.js), or a primary/trunk
      // meeting anything drivable
      if (!((nd.ranks[0] >= 3 && nd.ranks[1] >= 2) || (nd.ranks[0] >= 4 && nd.ranks[1] >= 1))) continue;
      if (this.exclude(nd.x, nd.z)) continue;
      let armsDone = 0;
      for (const a of nd.arms) {
        const r = a.r, cum = this.cumOf(r);
        const others = nd.arms.filter(o => o !== a);
        const clear = clamp(Math.max(...others.map(o =>
          o.r.w / 2 + (SF.sidewalk.width[o.r.hw] || 1.2) + 0.8)), 4, 26);
        const avail = a.dir > 0 ? r.len - cum[a.vi] : cum[a.vi];
        if (avail < clear + SF.crossing.depth + 2) continue;
        const mid = armPoint(a, clear + SF.crossing.depth / 2);
        if (this.exclude(mid.x, mid.z) || this.keepClear(mid.x, mid.z, 2)) continue;
        if (this.wetAt(mid.x, mid.z)) continue;
        if (airsideClear(mid.x, mid.z) < SF.airside.crossing) continue;
        // complex junction: another carriageway still crosses the band
        if (roadClear(mid.x, mid.z, this.groundY(mid.x, mid.z) + 1, r) < -r.w / 2 + 1) continue;
        const half = r.w / 2, yLift = ISLAND_LOOK.roadLift + r.rank * 0.012 + 0.035;
        const corner = (d, off) => {
          const p = armPoint(a, d);
          const x = p.x - p.dz * off, z = p.z + p.dx * off;   // off along (-dz,dx)
          return [x, this.groundY(x, z) + yLift, z];
        };
        const d0 = clear, d1 = clear + SF.crossing.depth;
        for (let off = -half + 0.45; off + SF.crossing.stripe < half - 0.4; off += SF.crossing.pitch)
          mkBuf.quad(cx, cz, corner(d0, off), corner(d0, off + SF.crossing.stripe),
            corner(d1, off + SF.crossing.stripe), corner(d1, off), SF.colors.zebra);
        // stop line on the approach half (traffic heading into the node;
        // on a one-way arm that is only the arm the traffic arrives on)
        const approach = !r.oneway || a.dir < 0;
        if (approach && avail > d1 + SF.crossing.stopGap + 0.6) {
          const ds = d1 + SF.crossing.stopGap;
          const [o0, o1] = r.oneway ? [-half + 0.3, half - 0.3] : [-half + 0.3, -0.3];
          mkBuf.quad(cx, cz, corner(ds, o0), corner(ds, o1),
            corner(ds + 0.4, o1), corner(ds + 0.4, o0), SF.colors.zebra);
        }
        armsDone++;
      }
      if (armsDone) crossings.push({ x: nd.x, z: nd.z, arms: armsDone });
    }
    // soil square at each tree base, on the sidewalk top
    for (const t of trees) {
      const y = t.y + ISLAND_LOOK.roadLift + 0.2, h = 0.85;
      const c = Math.cos(t.yaw), s = Math.sin(t.yaw);
      const pt = (u, v) => [t.x + u * c - v * s, y, t.z + u * s + v * c];
      mkBuf.quad(cx, cz, pt(-h, -h), pt(-h, h), pt(h, h), pt(h, -h), SF.colors.treePit);
    }
    mark('crossings');
    if (over()) yield;   // the swap below is one atomic step

    // ---- write instances + swap ---------------------------------------------------
    const dummy = new THREE.Object3D(), col = new THREE.Color();
    lamps.forEach((l, i) => {
      const hs = l.height / 8, as = l.arm / 2;
      dummy.position.set(l.x - cx, l.y - 0.05, l.z - cz);
      dummy.rotation.set(0, l.yaw, 0);
      dummy.scale.set(as, hs, as);
      dummy.updateMatrix();
      this.poles.setMatrixAt(i, dummy.matrix);
      this.heads.setMatrixAt(i, dummy.matrix);
      // ground pool under the head, tilted to the ground slope
      const hx = l.x + Math.sin(l.yaw) * l.arm * 0.92;
      const hz = l.z + Math.cos(l.yaw) * l.arm * 0.92;
      const gx = (this.groundY(hx + 3, hz) - this.groundY(hx - 3, hz)) / 6;
      const gz = (this.groundY(hx, hz + 3) - this.groundY(hx, hz - 3)) / 6;
      dummy.position.set(hx - cx, this.groundY(hx, hz) + ISLAND_LOOK.roadLift + 0.22, hz - cz);
      dummy.rotation.set(Math.atan(gz), 0, -Math.atan(gx));
      dummy.scale.set(l.glow, 1, l.glow);
      dummy.updateMatrix();
      this.glow.setMatrixAt(i, dummy.matrix);
      l.headX = hx; l.headZ = hz;
    });
    this.poles.count = this.heads.count = this.glow.count = lamps.length;
    this.poles.instanceMatrix.needsUpdate = true;
    this.heads.instanceMatrix.needsUpdate = true;
    this.glow.instanceMatrix.needsUpdate = true;
    trees.forEach((t, i) => {
      dummy.position.set(t.x - cx, t.y - 0.08, t.z - cz);
      dummy.rotation.set(0, t.yaw, 0);
      dummy.scale.set(t.scale, t.scale * (0.92 + t.seed * 0.25), t.scale);
      dummy.updateMatrix();
      this.trees.setMatrixAt(i, dummy.matrix);
      let seed = t.seed;
      this.trees.setColorAt(i, leafColor(() => (seed = (seed * 9.73 + 0.37) % 1), col));
    });
    mark('lampInstances');
    this.trees.count = trees.length;
    this.trees.instanceMatrix.needsUpdate = true;
    if (this.trees.instanceColor) this.trees.instanceColor.needsUpdate = true;
    mark('treeInstances');
    this.sidewalkMesh.geometry.dispose();
    this.sidewalkMesh.geometry = swBuf.geometry();
    this.sidewalkMesh.visible = swBuf.n > 0;
    this.markMesh.geometry.dispose();
    this.markMesh.geometry = mkBuf.geometry();
    this.markMesh.visible = mkBuf.n > 0;

    mark('merged');
    this.centre = { x: cx, z: cz };
    this.group.position.set(cx, 0, cz);
    this.tileSig = tileSig;
    this.checkT = Math.min(this.checkT, 0.25);
    this.items = { lamps, trees, crossings, sidewalkPts: swPts };
    const triOf = im => (im.geometry.index
      ? im.geometry.index.count : im.geometry.attributes.position.count) / 3;
    this.stats = { ...this.stats,
      lamps: lamps.length, trees: trees.length, crossings: crossings.length,
      sidewalkSegs: swSegs, sidewalkLen: Math.round(swLen), tiles: tiles.length,
      capped: { lamps: cappedLamps, trees: cappedTrees },
      // poles, heads, glow (night), trees, sidewalks, markings
      drawCalls: (lamps.length ? 2 : 0) + (trees.length ? 1 : 0) +
        (swSegs ? 1 : 0) + (mkBuf.n ? 1 : 0) +
        (this.night > 0.02 && lamps.length ? 1 : 0),
      triangles: Math.round(lamps.length * (triOf(this.poles) + triOf(this.heads) +
        triOf(this.glow)) + trees.length * triOf(this.trees) +
        swBuf.n / 3 + mkBuf.n / 3),
      rebuilds: this.stats.rebuilds + 1,
      rebuildMs: Math.round((performance.now() - t0) * 10) / 10 };
    this.applyNight();
    mark('write');
  }
}

// --- geometries (built once, shared by every instance) -------------------------
// pole + base + arm toward +z, 8 m tall, arm reaching 2 m (scaled per lamp)
function lampPoleGeometry() {
  const base = new THREE.CylinderGeometry(0.17, 0.21, 0.55, 7); base.translate(0, 0.27, 0);
  const pole = new THREE.CylinderGeometry(0.07, 0.11, 8, 7); pole.translate(0, 4, 0);
  const arm = new THREE.BoxGeometry(0.09, 0.09, 2.05); arm.translate(0, 7.92, 0.98);
  const brace = new THREE.BoxGeometry(0.06, 0.06, 1.5);
  brace.rotateX(0.62); brace.translate(0, 7.45, 0.55);
  const g = mergeGeometries([base, pole, arm, brace].map(x => x.toNonIndexed()), false);
  g.deleteAttribute('uv');
  return g;
}
function lampHeadGeometry() {
  const head = new THREE.BoxGeometry(0.34, 0.13, 0.78); head.translate(0, 7.84, 1.86);
  const g = head.toNonIndexed(); g.deleteAttribute('uv');
  return g;
}
// unit disc, bright centre fading to black rim (additive: black adds nothing)
function glowDiscGeometry() {
  const g = new THREE.CircleGeometry(1, 16);
  g.rotateX(-Math.PI / 2);
  const p = g.attributes.position, col = new Float32Array(p.count * 3);
  const c = SF.colors.glow;
  for (let k = 0; k < p.count; k++) {
    const d = Math.hypot(p.getX(k), p.getZ(k));
    const f = Math.max(0, 1 - d) ** 1.6;
    col[k * 3] = c[0] * f; col[k * 3 + 1] = c[1] * f; col[k * 3 + 2] = c[2] * f;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.deleteAttribute('uv');
  return g;
}
// street tree, ~6.5 m: trunk + three lumpy crown balls. Vertex colour is
// brightness/bark, instance colour tints the crown only (tint attribute,
// src/tinted.js via treeMaterial). Lower detail than the city treeGeometry
// ('street', ~340 tris) because hundreds of these are drawn: ~76 tris.
function streetTreeGeometry() {
  const parts = [];
  const paint = (g, rgb, tint) => {
    const n = g.attributes.position.count, col = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) { col[k * 3] = rgb[0]; col[k * 3 + 1] = rgb[1]; col[k * 3 + 2] = rgb[2]; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(n).fill(tint), 1));
    g.deleteAttribute('uv');
    return g.index ? g.toNonIndexed() : g;
  };
  const bark = new THREE.Color(0x5c4532);
  const trunk = new THREE.CylinderGeometry(0.13, 0.21, 3.1, 6, 1, true);
  trunk.translate(0, 1.55, 0);
  parts.push(paint(trunk, [bark.r, bark.g, bark.b], 0));
  const lumps = [[0, 4.6, 0, 2.05], [1.15, 3.8, 0.5, 1.45], [-1.05, 4.0, -0.55, 1.35]];
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const [lx, ly, lz, r] of lumps) {
    const g = new THREE.IcosahedronGeometry(r, 0);
    const p = g.attributes.position, jit = new Map();
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
      const key = x.toFixed(3) + ',' + y.toFixed(3) + ',' + z.toFixed(3);
      if (!jit.has(key)) jit.set(key, 0.85 + rand() * 0.28);
      const s = jit.get(key);
      p.setXYZ(k, lx + x * s, ly + y * s * 0.88, lz + z * s);
    }
    g.computeVertexNormals();
    // darker underneath, like src/trees.js
    const n = p.count, col = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) {
      const f = 0.58 + 0.42 * clamp((p.getY(k) - (ly - r)) / (2 * r), 0, 1);
      col[k * 3] = col[k * 3 + 1] = col[k * 3 + 2] = f;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
    g.deleteAttribute('uv');
    parts.push(g.index ? g.toNonIndexed() : g);
  }
  const g = mergeGeometries(parts, false);
  g.computeBoundingSphere();
  return g;
}
