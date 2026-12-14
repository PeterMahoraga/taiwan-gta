#!/usr/bin/env node
/**
 * 捷運地下車站：從 OSM 產生 public/data/metro.json。
 *
 * 真實資料（OSM）：車站位置、月台（位置、方向、長寬、樓層）、出口位置與編號。
 * 程式產生（不是真實格局）：大廳形狀、通道、樓梯位置、樓層深度。
 *
 * 每層一個可走的多邊形（clipper 聯集）：
 *   大廳層 (-1)：每個月台正上方一個長方形大廳，多個月台用通道連起來；
 *               每個出口一條樓梯從地面下來，樓梯底再用通道接到大廳
 *   月台層：島式月台本身
 * 樓梯 = 上層地板的洞（四周欄杆，上端是入口）＋下層的實心區（下端是入口）。
 *
 * 出口位置：OSM 點如果在建築裡（出口設在大樓一樓），把出口亭移到附近
 * 人行道或空地上，記錄 moved。
 *
 * 用法：node tools/build-metro.mjs
 */
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ClipperLib from 'clipper-lib';
import { osmRawPath } from './osm-path.mjs';
import { METRO } from '../src/config/metro.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LAT0 = 25.04216, LON0 = 121.53535;
const P = (lat, lon) => [(lon - LON0) * 111320 * Math.cos(LAT0 * Math.PI / 180), -(lat - LAT0) * 110574];
const r2 = v => Math.round(v * 100) / 100;

const raw = JSON.parse(await readFile(osmRawPath(), 'utf8'));
const els = raw.elements || raw;
const net = JSON.parse(await readFile(join(ROOT, 'public/data/network.json'), 'utf8'));
const surfDir = join(ROOT, 'public/data/surfaces');
const surf = { sidewalk: [], carriage: [], path: [] };
for (const f of await readdir(surfDir)) {
  const s = JSON.parse(await readFile(join(surfDir, f), 'utf8'));
  for (const k of Object.keys(surf)) for (const poly of s[k] || []) surf[k].push(poly.map(r => { const a = []; for (let i = 0; i < r.length; i += 2) a.push([r[i], r[i + 1]]); return a; }));
}

// plan length of a stair: flights at the stair angle, a landing between flights
function stairLength(drop) { const n = Math.max(1, Math.ceil(drop / METRO.flightRise - 1e-6)); return drop / Math.tan(METRO.stairAngle * Math.PI / 180) + (n - 1) * METRO.landing; }

// ---- geometry helpers --------------------------------------------------------
const SCALE = 100;
const { Clipper, ClipType, PolyType, PolyFillType, PolyTree } = ClipperLib;
const toPath = pts => pts.map(([x, z]) => ({ X: Math.round(x * SCALE), Y: Math.round(z * SCALE) }));
function bool(type, a, b) {
  const c = new Clipper();
  c.AddPaths(a, PolyType.ptSubject, true);
  if (b && b.length) c.AddPaths(b, PolyType.ptClip, true);
  const out = new ClipperLib.Paths();
  c.Execute(type, out, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  return out;
}
const union = a => bool(ClipType.ctUnion, a, []);
// paths -> [[outer, hole...], ...] with rings as [[x,z],...] in metres
function polygons(paths) {
  const c = new Clipper();
  c.AddPaths(paths, PolyType.ptSubject, true);
  const tree = new PolyTree();
  c.Execute(ClipType.ctUnion, tree, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  const out = [];
  const ring = p => Clipper.CleanPolygon(p, 0.02 * SCALE).map(q => [q.X / SCALE, q.Y / SCALE]);
  const walk = node => {
    for (const ch of node.Childs()) {
      if (ch.IsHole()) continue;
      const poly = [ring(ch.Contour())];
      for (const h of ch.Childs()) { poly.push(ring(h.Contour())); walk(h); }
      if (Math.abs(Clipper.Area(ch.Contour())) / (SCALE * SCALE) > 1) out.push(poly);
    }
  };
  walk(tree);
  return out;
}
// rectangle: centre c, unit axis u, length along u, width across
function rect(c, u, len, wid) {
  const v = [-u[1], u[0]], a = len / 2, b = wid / 2;
  return [[c[0] - u[0] * a - v[0] * b, c[1] - u[1] * a - v[1] * b], [c[0] + u[0] * a - v[0] * b, c[1] + u[1] * a - v[1] * b],
    [c[0] + u[0] * a + v[0] * b, c[1] + u[1] * a + v[1] * b], [c[0] - u[0] * a + v[0] * b, c[1] - u[1] * a + v[1] * b]];
}
// a segment a->b as a rectangle of the given width
const band = (a, b, wid) => { const d = Math.hypot(b[0] - a[0], b[1] - a[1]); return rect([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], [(b[0] - a[0]) / d, (b[1] - a[1]) / d], d, wid); };
const inPoly = (x, z, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [a, b] = pts[i], [d, e] = pts[j]; if ((b > z) !== (e > z) && x < (d - a) * (z - b) / (e - b) + a) c = !c; } return c; };
const inPolys = (x, z, polys) => polys.some(p => inPoly(x, z, p[0]) && !p.slice(1).some(h => inPoly(x, z, h)));
const segDist = (x, z, a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], L = dx * dx + dz * dz; let t = L ? ((x - a[0]) * dx + (z - a[1]) * dz) / L : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t); };
// nearest point on a polygon set's boundary
function nearestOn(polys, x, z) {
  let best = null;
  for (const poly of polys) for (const r of poly) for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length], dx = b[0] - a[0], dz = b[1] - a[1], L = dx * dx + dz * dz;
    let t = L ? ((x - a[0]) * dx + (z - a[1]) * dz) / L : 0; t = Math.max(0, Math.min(1, t));
    const p = [a[0] + dx * t, a[1] + dz * t], d = Math.hypot(x - p[0], z - p[1]);
    if (!best || d < best.d) best = { p, d };
  }
  return best;
}

// ---- OSM ----------------------------------------------------------------------
const nodeXZ = e => P(e.lat, e.lon);
const stationsOSM = els.filter(e => e.type === 'node' && e.tags && e.tags.railway === 'station' && e.tags.subway === 'yes');
// stations without a station node: an underground platform's stop_area
// relation names it, its platform centre stands in for the node
for (const rel of els.filter(e => e.type === 'relation' && e.tags && e.tags.public_transport === 'stop_area')) {
  for (const m of rel.members || []) {
    if (m.type !== 'way') continue;
    const pl = els.find(e => e.type === 'way' && e.id === m.ref && e.tags && e.tags.railway === 'platform' && e.geometry && parseFloat(e.tags.level) < 0);
    if (!pl || stationsOSM.some(s => s.tags.name === rel.tags.name)) continue;
    const g = pl.geometry, lat = g.reduce((a, p) => a + p.lat, 0) / g.length, lon = g.reduce((a, p) => a + p.lon, 0) / g.length;
    stationsOSM.push({ type: 'node', id: rel.id, lat, lon, tags: { ...rel.tags, railway: 'station', subway: 'yes' } });
  }
}
const platformsOSM = els.filter(e => e.type === 'way' && e.tags && e.tags.railway === 'platform' && e.geometry && parseFloat(e.tags.level) < 0);
const exitsOSM = els.filter(e => e.type === 'node' && e.tags && e.tags.railway === 'subway_entrance' && e.tags.ref && !/緊急/.test(e.tags.name || ''));
const buildings = [];
for (const e of els) {
  if (!e.tags || !e.tags.building) continue;
  if (e.type === 'way' && e.geometry) buildings.push(e.geometry.map(p => P(p.lat, p.lon)));
  if (e.type === 'relation' && e.members) for (const m of e.members) if (m.role === 'outer' && m.geometry) buildings.push(m.geometry.map(p => P(p.lat, p.lon)));
}

const LINES = METRO.lines;
function lineOf(st, pl) {
  const n = pl.tags.name || '';
  for (const [k, L] of Object.entries(LINES)) if (n.includes(L.name)) return k;
  // unnamed underground platform: the station's other underground line (known)
  return (METRO.unnamedPlatformLine[st.tags.name]) || null;
}

const out = { note: 'Generated by tools/build-metro.mjs from OSM (© OpenStreetMap contributors, ODbL). Station positions, platforms, levels and exits are from OSM; concourse shape, passages, stairs and depths are generated.',
  levelY: {}, stations: [], levels: [], stairs: [], platforms: [], exits: [], tracks: [] };
const kiosks = [];
const yOf = lvl => r2(-METRO.levelStep * Math.abs(lvl));

for (const st of stationsOSM) {
  const sc = nodeXZ(st), name = st.tags.name, nameEn = st.tags['name:en'] || '';
  const near = (e, r) => { const [x, z] = e.geometry ? e.geometry.map(p => P(p.lat, p.lon)).reduce((s, p, i, a) => [s[0] + p[0] / a.length, s[1] + p[1] / a.length], [0, 0]) : nodeXZ(e); return Math.hypot(x - sc[0], z - sc[1]) < r; };
  const plats = platformsOSM.filter(p => near(p, METRO.searchRadius));
  if (!plats.length) continue;
  const S = { name, nameEn, c: sc.map(r2), lines: [] };
  out.stations.push(S);
  const cy = yOf(-1), concourse = [], holes = [], openings = { [cy]: [] };
  const addOpen = (y, a, b) => { (openings[y] = openings[y] || []).push([a.map(r2), b.map(r2)]); };
  const platformPolys = {};
  for (const pl of plats) {
    // the platform polygon: longest edge gives the axis
    let g = pl.geometry.map(p => P(p.lat, p.lon)); if (g.length > 1 && Math.hypot(g[0][0] - g.at(-1)[0], g[0][1] - g.at(-1)[1]) < 0.01) g = g.slice(0, -1);
    let best = 0, u = [1, 0];
    for (let i = 0; i < g.length; i++) { const a = g[i], b = g[(i + 1) % g.length], d = Math.hypot(b[0] - a[0], b[1] - a[1]); if (d > best) { best = d; u = [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; } }
    const v = [-u[1], u[0]], c = g.reduce((s, p) => [s[0] + p[0] / g.length, s[1] + p[1] / g.length], [0, 0]);
    let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
    for (const p of g) { const s = (p[0] - c[0]) * u[0] + (p[1] - c[1]) * u[1], t = (p[0] - c[0]) * v[0] + (p[1] - c[1]) * v[1]; s0 = Math.min(s0, s); s1 = Math.max(s1, s); t0 = Math.min(t0, t); t1 = Math.max(t1, t); }
    const pc = [c[0] + u[0] * (s0 + s1) / 2 + v[0] * (t0 + t1) / 2, c[1] + u[1] * (s0 + s1) / 2 + v[1] * (t0 + t1) / 2];
    // axis points east-ish / south-ish so the data is stable
    if (u[0] < -0.01 || (Math.abs(u[0]) < 0.01 && u[1] < 0)) { u = [-u[0], -u[1]]; }
    const len = s1 - s0, wid = Math.min(METRO.platform.maxWidth, Math.max(METRO.platform.minWidth, t1 - t0));
    const lvl = parseFloat(pl.tags.level), y = yOf(lvl), line = lineOf(st, pl);
    const P0 = { station: name, line, osm: pl.id, level: lvl, y, c: pc.map(r2), u: u.map(v => +v.toFixed(5)), len: r2(len), w: r2(wid) };
    out.platforms.push(P0); if (line && !S.lines.includes(line)) S.lines.push(line);
    (platformPolys[y] = platformPolys[y] || []).push(toPath(rect(pc, u, len, wid)));
    // one wide stair down the middle of the platform, from the concourse
    const drop = cy - y, L = stairLength(drop), W = METRO.platform.stairWidth;
    const top = [pc[0] - u[0] * L / 2, pc[1] - u[1] * L / 2], bot = [pc[0] + u[0] * L / 2, pc[1] + u[1] * L / 2];
    out.stairs.push({ station: name, kind: 'platform', line, top: top.map(r2), dir: u.map(v => +v.toFixed(5)), len: r2(L), w: W, yTop: cy, yBot: y });
    holes.push(toPath(rect(pc, u, L, W)));
    addOpen(cy, [top[0] - v[0] * W / 2, top[1] - v[1] * W / 2], [top[0] + v[0] * W / 2, top[1] + v[1] * W / 2]);
    addOpen(y, [bot[0] - v[0] * W / 2, bot[1] - v[1] * W / 2], [bot[0] + v[0] * W / 2, bot[1] + v[1] * W / 2]);
    // the concourse above the platform
    concourse.push(toPath(rect(pc, u, Math.max(METRO.concourse.minLen, L + METRO.concourse.margin), METRO.concourse.width)));
    P0.concourse = { c: pc.map(r2), u: P0.u, len: r2(Math.max(METRO.concourse.minLen, L + METRO.concourse.margin)), w: METRO.concourse.width, stairLen: r2(L) };
  }
  // several platforms: join their concourses centre to centre
  const pcs = out.platforms.filter(p => p.station === name);
  for (let i = 1; i < pcs.length; i++) concourse.push(toPath(band(pcs[0].c, pcs[i].c, METRO.concourse.link)));
  let cPolys = polygons(union(concourse));

  // ---- exits ----
  const exits = exitsOSM.filter(e => near(e, METRO.searchRadius) && nearestStation(e) === st);
  const cor = [], shafts = [], placed = [];
  for (const e of exits) {
    const ex = placeExit(nodeXZ(e), cPolys);
    if (!ex) { console.warn('no room for exit', name, e.tags.ref); continue; }
    const { top, dir, yTop, L, W, kiosk } = ex;
    const v = [-dir[1], dir[0]], bot = [top[0] + dir[0] * L, top[1] + dir[1] * L];
    out.stairs.push({ station: name, kind: 'exit', ref: e.tags.ref, top: top.map(r2), dir: dir.map(v => +v.toFixed(5)), len: r2(L), w: W, yTop, yBot: cy });
    shafts.push(toPath(rect([(top[0] + bot[0]) / 2, (top[1] + bot[1]) / 2], dir, L, W)));
    addOpen(cy, [bot[0] - v[0] * W / 2, bot[1] - v[1] * W / 2], [bot[0] + v[0] * W / 2, bot[1] + v[1] * W / 2]);
    const land = [bot[0] + dir[0] * METRO.exit.landing, bot[1] + dir[1] * METRO.exit.landing];
    placed.push({ e, land, ex, own: cor.length });
    cor.push(toPath(band(bot, land, METRO.exit.passage)));
    out.exits.push({ station: name, ref: e.tags.ref, name: e.tags.name || '', osm: nodeXZ(e).map(r2), moved: r2(ex.moved), top: top.map(r2), dir: dir.map(v => +v.toFixed(5)), len: r2(L), w: W, y: yTop, kiosk });
  }
  // passages from each landing to the nearest walkable floor (concourse, or a
  // passage already laid), nearest exits first; a passage must not cut
  // through any stair shaft or platform stair hole, so try nearer points
  // first and take the first that keeps clear
  const blockers = [...shafts, ...holes].map(path => bool(ClipType.ctUnion, [path], []));
  const PW = METRO.exit.passage;
  placed.sort((a, b) => (nearestOn(cPolys, ...a.land)?.d ?? 0) - (nearestOn(cPolys, ...b.land)?.d ?? 0));
  const linked = new Set();                        // cor entries joined to the concourse
  const clear = path => !blockers.some(bk => bool(ClipType.ctIntersection, [path], bk).some(pp => Math.abs(Clipper.Area(pp)) > 0.05 * SCALE * SCALE));
  for (const { e, land, own, ex } of placed) {
    if (inPolys(land[0], land[1], cPolys) || nearestOn(cPolys, ...land).d < 0.5) { linked.add(own); continue; }
    const walkNow = polygons(union([...concourse, ...cor.filter((_, i) => linked.has(i))]));
    const cands = [];
    for (const poly of walkNow) for (const r of poly) for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.75));
      for (let k = 0; k < n; k++) { const q = [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]; cands.push({ q, d: Math.hypot(q[0] - land[0], q[1] - land[1]) }); }
    }
    cands.sort((x, y) => x.d - y.d);
    // straight from the landing, or with one turn to the side of the stair
    const side = [-ex.dir[1], ex.dir[0]], vias = [null];
    for (const k of [4, 6, 8, 10, 12, 15]) for (const sg of [1, -1]) vias.push([land[0] + side[0] * k * sg, land[1] + side[1] * k * sg]);
    let done = false;
    for (const via of vias) {
      const from = via || land;
      const leg0 = via ? toPath(band([land[0] - (via[0] - land[0]) / Math.hypot(via[0] - land[0], via[1] - land[1]) * PW / 2, land[1] - (via[1] - land[1]) / Math.hypot(via[0] - land[0], via[1] - land[1]) * PW / 2],
                                    [via[0] + (via[0] - land[0]) / Math.hypot(via[0] - land[0], via[1] - land[1]) * PW / 2, via[1] + (via[1] - land[1]) / Math.hypot(via[0] - land[0], via[1] - land[1]) * PW / 2], PW)) : null;
      if (leg0 && !clear(leg0)) continue;
      for (const { q } of cands) {
        const dl = Math.hypot(q[0] - from[0], q[1] - from[1]); if (dl < 0.5) continue;
        const d = [(q[0] - from[0]) / dl, (q[1] - from[1]) / dl];
        const far = [q[0] + d[0] * 2, q[1] + d[1] * 2], start = [from[0] - d[0] * PW / 2, from[1] - d[1] * PW / 2];
        if (!clear(toPath(band(from, far, PW)))) continue;
        if (leg0) cor.push(leg0);
        cor.push(toPath(band(start, far, PW)));
        linked.add(own); if (leg0) linked.add(cor.length - 2); linked.add(cor.length - 1);
        done = true; break;
      }
      if (done) break;
    }
    if (!done) console.warn('no clear passage for exit', name, e.tags.ref);
  }
  // concourse level: rooms + passages, minus the holes down to the platforms
  // and the exit stair shafts coming down
  let walk = union([...concourse, ...cor]);
  walk = bool(ClipType.ctDifference, walk, [...holes, ...shafts]);
  out.levels.push({ station: name, y: cy, ceil: r2(cy + METRO.concourse.height), kind: 'concourse', polys: round(polygons(walk)), openings: openings[cy], holes: holes.length });
  for (const [y, paths] of Object.entries(platformPolys)) {
    const yy = +y, stairsHere = out.stairs.filter(s => s.station === name && s.kind === 'platform' && s.yBot === yy);
    const solid = stairsHere.map(s => toPath(rect([s.top[0] + s.dir[0] * s.len / 2, s.top[1] + s.dir[1] * s.len / 2], s.dir, s.len, s.w)));
    const w = bool(ClipType.ctDifference, union(paths), solid);
    out.levels.push({ station: name, y: yy, ceil: r2(yy + METRO.platform.height), kind: 'platform', polys: round(polygons(w)), openings: openings[yy] || [] });
  }
}
function round(polys) { return polys.map(p => p.map(r => r.map(q => q.map(r2)))); }
function nearestStation(e) {
  const [x, z] = nodeXZ(e); let b = null, bd = Infinity;
  for (const s of stationsOSM) { const [sx, sz] = nodeXZ(s), d = Math.hypot(x - sx, z - sz); if (d < bd) { bd = d; b = s; } }
  return b;
}

// Put the exit's kiosk on open ground next to the OSM point: inside the
// sidewalk (or a path / open land), not on the carriageway, not in a
// building, not on another kiosk. Stairs run along the street, down towards
// the concourse.
var local = null;
function bboxOf(pts) { return pts.reduce((b, [x, z]) => [Math.min(b[0], x), Math.min(b[1], z), Math.max(b[2], x), Math.max(b[3], z)], [Infinity, Infinity, -Infinity, -Infinity]); }
function near60(pts, ox, oz) { const b = bboxOf(pts); return b[2] > ox - 60 && b[0] < ox + 60 && b[3] > oz - 60 && b[1] < oz + 60; }
function placeExit([ox, oz], cPolys) {
  const E = METRO.exit;
  local = { buildings: buildings.filter(b => near60(b, ox, oz)),
    carriage: surf.carriage.filter(p => near60(p[0], ox, oz)), sidewalk: surf.sidewalk.filter(p => near60(p[0], ox, oz)) };
  // street direction near the point
  let ang = 0, bd = Infinity;
  for (const r of net.roads) { if (!r.p || !r.drivable) continue; for (let i = 0; i + 3 < r.p.length; i += 2) { const d = segDist(ox, oz, [r.p[i], r.p[i + 1]], [r.p[i + 2], r.p[i + 3]]); if (d < bd) { bd = d; ang = Math.atan2(r.p[i + 3] - r.p[i + 1], r.p[i + 2] - r.p[i]); } } }
  let best = null;
  for (let rad = 0; rad <= E.searchRadius; rad += 0.5) {
    const n = rad === 0 ? 1 : Math.ceil(2 * Math.PI * rad / 0.5);
    for (let k = 0; k < n; k++) {
      const a = 2 * Math.PI * k / n, cx = ox + Math.cos(a) * rad, cz = oz + Math.sin(a) * rad;
      for (const da of [0, Math.PI, Math.PI / 2, -Math.PI / 2]) {
        const dir = [Math.cos(ang + da), Math.sin(ang + da)];
        for (const yTop of [0.15, 0]) {
          const L = stairLength(yTop - yOf(-1)), W = E.stairWidth;
          const klen = L + E.pad, kw = W + 2 * E.wall;
          // kiosk centre: pad first, then the stair
          const kc = [cx, cz], kpoly = rect(kc, dir, klen, kw);
          const top = [kc[0] - dir[0] * (klen / 2 - E.pad), kc[1] - dir[1] * (klen / 2 - E.pad)];
          const entry = [kc[0] - dir[0] * (klen / 2 + 1.2), kc[1] - dir[1] * (klen / 2 + 1.2)];
          if (!fits(kpoly, entry, yTop)) continue;
          const bot = [top[0] + dir[0] * L, top[1] + dir[1] * L];
          const toC = nearestOn(cPolys, bot[0] + dir[0] * E.landing, bot[1] + dir[1] * E.landing);
          // prefer stairs that run down towards the concourse (the passage then
          // does not have to turn back past its own stair)
          const land = [bot[0] + dir[0] * E.landing, bot[1] + dir[1] * E.landing];
          const back = toC && toC.d > 0.5 ? Math.max(0, -((toC.p[0] - land[0]) * dir[0] + (toC.p[1] - land[1]) * dir[1]) / toC.d) : 0;
          const score = rad + (toC ? toC.d * 0.05 : 0) + (da ? 0.3 : 0) + back * 4;
          if (!best || score < best.score) best = { score, top, dir, yTop, L, W, moved: rad, kiosk: { c: kc.map(r2), dir: dir.map(v => +v.toFixed(5)), len: r2(klen), w: r2(kw), y: yTop } };
        }
      }
    }
    if (best && rad >= best.moved + 1.5) break;
  }
  if (best) kiosks.push(rect(best.kiosk.c, best.kiosk.dir, best.kiosk.len + 1, best.kiosk.w + 0.6));
  return best;
}
function fits(kpoly, entry, yTop) {
  // sample the footprint (corners, edges, inside) and the entry spot
  const pts = [];
  for (let i = 0; i <= 8; i++) for (let j = 0; j <= 2; j++) {
    const s = i / 8, t = j / 2;
    const a = [kpoly[0][0] + (kpoly[1][0] - kpoly[0][0]) * s, kpoly[0][1] + (kpoly[1][1] - kpoly[0][1]) * s];
    const b = [kpoly[3][0] + (kpoly[2][0] - kpoly[3][0]) * s, kpoly[3][1] + (kpoly[2][1] - kpoly[3][1]) * s];
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  for (const [x, z] of [...pts, entry]) {
    if (inPolys(x, z, local.carriage)) return false;
    if (local.buildings.some(b => inPoly(x, z, b))) return false;
    if (kiosks.some(k => inPoly(x, z, k))) return false;
    const onSide = inPolys(x, z, local.sidewalk);
    if (yTop > 0 ? !onSide : onSide) return false;
  }
  // keep 0.6 m clear of building walls (the game's footprints differ from
  // OSM by a few centimetres), tested as polygons, not only at the samples
  const [c0, c2] = [kpoly[0], kpoly[2]], kc = [(c0[0] + c2[0]) / 2, (c0[1] + c2[1]) / 2];
  const ux = [kpoly[1][0] - kpoly[0][0], kpoly[1][1] - kpoly[0][1]], ul = Math.hypot(...ux), vx = [kpoly[3][0] - kpoly[0][0], kpoly[3][1] - kpoly[0][1]], vl = Math.hypot(...vx);
  const grown = toPath(rect(kc, [ux[0] / ul, ux[1] / ul], ul + 1.2, vl + 1.2));
  for (const b of local.buildings) if (bool(ClipType.ctIntersection, [grown], [toPath(b)]).some(pp => Math.abs(Clipper.Area(pp)) > 0)) return false;
  return true;
}

await writeFile(join(ROOT, 'public/data/metro.json'), JSON.stringify(out));
const s = (a, k) => a.reduce((n, x) => n + (x[k] || 0), 0);
console.log(`metro.json: ${out.stations.length} stations (${out.stations.map(s => s.name + ' ' + s.lines.join('/')).join(', ')}), ${out.platforms.length} platforms, ${out.exits.length} exits (moved ${out.exits.filter(e => e.moved > 0.4).length}, up to ${Math.max(0, ...out.exits.map(e => e.moved)).toFixed(1)} m), ${out.stairs.length} stairs, ${out.levels.length} levels`);
for (const e of out.exits) console.log(`  ${e.station} 出口 ${e.ref}: moved ${e.moved} m, top y ${e.y}, len ${e.len}`);
