#!/usr/bin/env node
/**
 * build-streets.mjs — 由 public/data/osm-raw.json 產生「街道網路」與「地面鋪面」。
 *
 * 輸出：
 *   public/data/network.json            全區道路網（主幹道查詢、小地圖、位置欄、車流、標線）
 *     roads[]  {id,name,hw,lanes,w,sw,oneway,bridge,layer,p:[x,z,...],h?:[...]}
 *              w = 車道寬（m，依 OSM lanes，沒有則依道路等級）
 *              sw = 單側人行道寬（m，0 = 無）
 *              h = 高架橋各頂點高度（m，只有 bridge 才有）
 *     nodes[]  路口 {x,z,a:[[roadIdx,vertexIdx],...]}（≥2 條車道路共用的 OSM 節點）
 *   public/data/surfaces/s_<cx>_<cz>.json   每個 256 m chunk 的鋪面多邊形（含洞）
 *     carriage  車道（所有車道路聯集 → 路口自然補面，不會有兩條 ribbon 交疊的破口）
 *     sidewalk  人行道（車道外擴人行道寬，再扣掉車道；遊戲端擠出 15 cm → 路緣石）
 *     path      人行步道 / 自行車道 / 階梯
 *     grass / campus / parking / plaza / paving  依 OSM landuse、leisure、amenity
 *   座標單位：公尺，取到 0.1 m。投影與 build-chunks.mjs 完全相同（不改投影）。
 *
 * 多邊形運算用 clipper-lib（Angus Johnson Clipper 6.4.2，Boost License）。
 * 資料授權：© OpenStreetMap contributors，ODbL 1.0
 *
 * 用法：node tools/build-streets.mjs
 */
import { osmRawPath } from './osm-path.mjs';
import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ClipperLib from 'clipper-lib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RAW_PATH = osmRawPath();
const OUT_NET = join(ROOT, 'public', 'data', 'network.json');
const SURF_DIR = join(ROOT, 'public', 'data', 'surfaces');

const LAT0 = 25.04216, LON0 = 121.53535, CHUNK = 256;
const COS_LAT0 = Math.cos((LAT0 * Math.PI) / 180);
const project = (lat, lon) => [(lon - LON0) * 111320 * COS_LAT0, -(lat - LAT0) * 110574];
const SCALE = 100; // clipper 整數座標：公分
const r1 = (v) => Math.round(v * 10) / 10;

// ---- 道路分級 ---------------------------------------------------------------
const DRIVABLE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential',
  'unclassified', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link',
  'secondary_link', 'tertiary_link']);
const WALK = new Set(['footway', 'path', 'cycleway', 'steps', 'pedestrian', 'track', 'bridleway']);
const BASE_W = { motorway: 22, trunk: 15, primary: 17, secondary: 12.5, tertiary: 9, residential: 6,
  unclassified: 6, living_street: 5, service: 4.2, pedestrian: 5, footway: 2.2, path: 1.8,
  cycleway: 2.2, steps: 2.4, track: 3, bridleway: 2 };
const SIDEWALK = { trunk: 3, primary: 4, secondary: 3.5, tertiary: 3, residential: 1.6,
  unclassified: 1.6, living_street: 0, service: 0 };
const baseClass = (hw) => hw.replace(/_link$/, '');
// 天橋走道面高度（m）：台北市人行陸橋淨高約 4.6 m，加橋面厚度
const FOOTBRIDGE_H = 5.6;
const cumLen = (pts) => { const c = [0];
  for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return c; };
const parseIntOrNull = (v) => { if (v == null) return null;
  const n = parseInt(String(v).split(';')[0], 10); return Number.isFinite(n) && n > 0 ? n : null; };
export function roadWidth(hw, lanes, oneway) {
  const c = baseClass(hw);
  if (lanes && DRIVABLE.has(hw)) {
    const lane = ['primary', 'trunk', 'secondary', 'motorway'].includes(c) ? 3.3 : 3.0;
    // 台灣幹道車道外側多半有機車道/路肩
    const shoulder = ['primary', 'secondary', 'trunk'].includes(c) ? 2.4 : ['tertiary'].includes(c) ? 1.2 : 0.4;
    return Math.min(40, lanes * lane + shoulder);
  }
  const w = BASE_W[c] ?? 4;
  return hw.endsWith('_link') ? Math.min(w, 7) : (oneway && DRIVABLE.has(hw) ? w * 0.75 : w);
}

// ---- 地面分類 ---------------------------------------------------------------
function groundKind(t) {
  if (['park', 'garden', 'nature_reserve', 'golf_course', 'dog_park'].includes(t.leisure)) return 'grass';
  if (['grass', 'meadow', 'village_green', 'recreation_ground', 'forest', 'farmland', 'orchard',
    'allotments', 'cemetery'].includes(t.landuse)) return 'grass';
  if (['scrub', 'wood', 'grassland'].includes(t.natural)) return 'grass';
  if (t.amenity === 'parking' || t.landuse === 'garages') return 'parking';
  if (t.place === 'square' || t['area:highway'] || (t.highway === 'pedestrian' && t.area === 'yes') ||
    ['pitch', 'sports_centre', 'track', 'playground', 'stadium'].includes(t.leisure)) return 'plaza';
  if (['school', 'university', 'college', 'kindergarten', 'hospital'].includes(t.amenity) ||
    t.landuse === 'education') return 'campus';
  if (['residential', 'commercial', 'retail', 'construction', 'railway', 'religious',
    'industrial'].includes(t.landuse) || t.amenity === 'place_of_worship' ||
    t.amenity === 'marketplace') return 'paving';
  return null;
}

// ---- clipper 小工具 ----------------------------------------------------------
const { Clipper, ClipperOffset, ClipType, PolyType, PolyFillType, JoinType, EndType, PolyTree } = ClipperLib;
const toPath = (pts) => pts.map(([x, z]) => ({ X: Math.round(x * SCALE), Y: Math.round(z * SCALE) }));
function offsetLines(lines, halfWidths) {
  // 每條線用自己的半寬外擴，結果聯集
  const all = [];
  for (let i = 0; i < lines.length; i++) {
    const co = new ClipperOffset(2, 0.25 * SCALE);
    co.AddPath(toPath(lines[i]), JoinType.jtRound, EndType.etOpenRound);
    const out = new ClipperLib.Paths();
    co.Execute(out, halfWidths[i] * SCALE);
    all.push(...out);
  }
  return union(all);
}
function union(paths) {
  const c = new Clipper();
  c.AddPaths(paths, PolyType.ptSubject, true);
  const out = new ClipperLib.Paths();
  c.Execute(ClipType.ctUnion, out, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  return out;
}
function boolOp(type, a, b) {
  const c = new Clipper();
  c.AddPaths(a, PolyType.ptSubject, true);
  c.AddPaths(b, PolyType.ptClip, true);
  const out = new ClipperLib.Paths();
  c.Execute(type, out, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  return out;
}
// 轉成 [[outer, hole, hole...], ...]，ring = [x,z,x,z,...]（公尺，0.1 m）
function toPolygons(paths) {
  const c = new Clipper();
  c.AddPaths(paths, PolyType.ptSubject, true);
  const tree = new PolyTree();
  c.Execute(ClipType.ctUnion, tree, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  const polys = [];
  const ring = (path) => {
    const cleaned = Clipper.CleanPolygon(path, 0.05 * SCALE);
    const out = [];
    for (const p of cleaned) out.push(r1(p.X / SCALE), r1(p.Y / SCALE));
    return out;
  };
  const area = (path) => Math.abs(Clipper.Area(path)) / (SCALE * SCALE);
  const walk = (node) => {
    for (const ch of node.Childs()) {
      if (!ch.IsHole()) {
        if (area(ch.Contour()) >= 1.0) {
          const poly = [ring(ch.Contour())];
          for (const h of ch.Childs()) if (area(h.Contour()) >= 0.5) poly.push(ring(h.Contour()));
          if (poly[0].length >= 6) polys.push(poly);
        }
        for (const h of ch.Childs()) walk(h); // 洞裡的島
      }
    }
  };
  walk(tree);
  return polys;
}
const rect = (x0, z0, x1, z1) => [toPath([[x0, z0], [x1, z0], [x1, z1], [x0, z1]])];

// ---- 主程式 -----------------------------------------------------------------
async function main() {
  const raw = JSON.parse(await readFile(RAW_PATH, 'utf8'));
  const els = raw.elements ?? [];
  const bb = raw.bbox;
  const [minX, maxZ] = project(bb.south, bb.west);
  const [maxX, minZ] = project(bb.north, bb.east);

  // 1. 道路
  const roads = [];
  for (const el of els) {
    const t = el.tags ?? {};
    if (el.type !== 'way' || !t.highway || !Array.isArray(el.geometry)) continue;
    const hw = t.highway;
    if (!DRIVABLE.has(hw) && !WALK.has(hw)) continue;
    if (t.area === 'yes') continue; // 面狀步道交給地面
    if (t.tunnel && t.tunnel !== 'no') continue;
    if (['corridor', 'indoor'].includes(t.footway) || t.indoor === 'yes' || t.level?.startsWith?.('-')) continue;
    const pts = el.geometry.map((g) => project(g.lat, g.lon));
    if (pts.length < 2) continue;
    const lanes = parseIntOrNull(t.lanes);
    const oneway = t.oneway === 'yes' || t.oneway === '1' || t.junction === 'roundabout';
    const bridge = !!t.bridge && t.bridge !== 'no';
    const layer = parseIntOrNull(t.layer) ?? (bridge ? 1 : 0);
    const w = roadWidth(hw, lanes, oneway);
    const sw = bridge ? 0 : (SIDEWALK[baseClass(hw)] ?? 0);
    roads.push({ id: el.id, name: t.name ?? null, hw, lanes, w: r1(w), sw, oneway, bridge, layer,
      drivable: DRIVABLE.has(hw), pts });
  }

  // 1b. 鐵路（捷運、台鐵）：只給全圖（M）畫線。地下段標 u=1。
  const RAIL = new Set(['subway', 'rail', 'light_rail', 'monorail']);
  const rails = [];
  for (const el of els) {
    const t = el.tags ?? {};
    if (el.type !== 'way' || !RAIL.has(t.railway) || !Array.isArray(el.geometry)) continue;
    if (t.service && ['yard', 'siding', 'spur'].includes(t.service)) continue;
    const under = (t.tunnel && t.tunnel !== 'no') || (parseIntOrNull(t.layer) ?? 0) < 0 || t.location === 'underground';
    rails.push({ t: t.railway, name: t.name ?? null, u: under ? 1 : 0,
      p: el.geometry.flatMap((g) => project(g.lat, g.lon)).map(r1) });
  }

  // 1c. 全圖（M）用的水域、綠地：只取封閉 way，座標取整公尺
  const mapWater = [], mapRivers = [], mapGreen = [];
  const closed = (g) => g.length >= 4 && g[0].lat === g.at(-1).lat && g[0].lon === g.at(-1).lon;
  const flat = (g) => g.flatMap((q) => project(q.lat, q.lon)).map(Math.round);
  for (const el of els) {
    const t = el.tags ?? {};
    if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
    if (t.natural === 'water' && closed(el.geometry)) mapWater.push(flat(el.geometry));
    else if (t.waterway && ['river', 'canal', 'stream', 'drain'].includes(t.waterway)) mapRivers.push(flat(el.geometry));
    else if ((t.leisure === 'park' || ['grass', 'forest', 'meadow', 'recreation_ground'].includes(t.landuse) || t.natural === 'wood') && closed(el.geometry))
      mapGreen.push(flat(el.geometry));
  }

  // 2. 路口：共用節點（同一座標）且屬於 ≥2 條車道路，或同一條路中段被另一條路接上
  const key = (p) => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}`;
  const nodeMap = new Map();
  roads.forEach((r, ri) => {
    if (!r.drivable) return;
    r.pts.forEach((p, vi) => {
      const k = key(p);
      if (!nodeMap.has(k)) nodeMap.set(k, { x: p[0], z: p[1], a: [] });
      nodeMap.get(k).a.push([ri, vi]);
    });
  });
  const nodes = [...nodeMap.values()].filter((n) => new Set(n.a.map((a) => a[0])).size >= 2);

  // 3. 高架橋頂點高度：端點接到地面道路 = 0，其餘 = layer × 6.5 m，沿線依距離內插
  //    人行橋另外分三種（見 walkBridgeKind）：接樓梯的天橋、樓與樓之間的空橋、
  //    兩端接地面步道的小橋（跨水溝、小溪）。
  const elevated = new Map(); // key -> height
  const stepsEnds = new Set();
  for (const r of roads) if (r.hw === 'steps' && !r.bridge) { stepsEnds.add(key(r.pts[0])); stepsEnds.add(key(r.pts.at(-1))); }
  const buildingKeys = new Set();
  for (const el of els) if (el.type === 'way' && el.tags?.building && Array.isArray(el.geometry))
    for (const g of el.geometry) buildingKeys.add(key(project(g.lat, g.lon)));
  const walkKeys = new Set();
  for (const r of roads) if (!r.bridge && r.hw !== 'steps') for (const p of r.pts) walkKeys.add(key(p));
  for (const r of roads) {
    if (!r.bridge || r.drivable) continue;
    if (r.pts.some((p) => stepsEnds.has(key(p)))) r.kind = 'overpass';
    else if ([r.pts[0], r.pts.at(-1)].some((p) => walkKeys.has(key(p)) && !buildingKeys.has(key(p)))) r.kind = 'low';
    else r.kind = 'skybridge';
  }
  const RAMP_GRADE = 0.06; // 匝道坡度 6 %
  const CLEAR_H = 6.0;      // 匝道要高過這個高度才可以跨過地面道路（橋下淨空 4.6 m + 梁深）
  const groundSegs = [];
  for (const r of roads) if (!r.bridge && r.drivable && r.hw !== 'service' && !(r.layer < 0))
    for (let i = 1; i < r.pts.length; i++) groundSegs.push([r.pts[i - 1], r.pts[i], r.w / 2]);
  const cross = (a, b, c, d) => { // 線段 ab 與 cd 交點在 ab 上的比例
    const r0 = [b[0] - a[0], b[1] - a[1]], s0 = [d[0] - c[0], d[1] - c[1]], den = r0[0] * s0[1] - r0[1] * s0[0];
    if (Math.abs(den) < 1e-9) return -1;
    const t = ((c[0] - a[0]) * s0[1] - (c[1] - a[1]) * s0[0]) / den, u = ((c[0] - a[0]) * r0[1] - (c[1] - a[1]) * r0[0]) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : -1;
  };
  // 回傳從 pts[0] 量起、開始爬坡的距離
  function climbStart(pts, cum, top) {
    const hits = [];
    for (let i = 1; i < pts.length; i++) for (const [c, d, hw] of groundSegs) {
      const t = cross(pts[i - 1], pts[i], c, d); if (t < 0) continue;
      const sx = cum[i - 1] + (cum[i] - cum[i - 1]) * t; if (sx > 0.5) hits.push(sx + hw + 2);
    }
    let s0 = 0;
    for (let k = 0; k < 4; k++) for (const x of hits) if (x > s0 && (x - s0) * RAMP_GRADE < Math.min(top, CLEAR_H) + 0.5) s0 = x;
    return s0;
  }
  const bridgeH = (r) => r.kind === 'overpass' ? FOOTBRIDGE_H : r.layer * 6.5;
  for (const r of roads) if (r.bridge && r.kind !== 'low') for (const p of r.pts.slice(1, -1)) elevated.set(key(p), bridgeH(r));
  for (const r of roads) if (r.kind === 'overpass') for (const p of r.pts) elevated.set(key(p), FOOTBRIDGE_H);
  const groundKeys = new Set();
  for (const r of roads) if (!r.bridge && r.drivable) for (const p of r.pts) groundKeys.add(key(p));
  for (let pass = 0; pass < 3; pass++) for (const r of roads) {
    if (!r.bridge) continue;
    const cum = cumLen(r.pts), L = cum.at(-1) || 1;
    if (r.kind === 'low') { // 小橋：兩端 0.1 m，中間拱到 0.5 m
      r.h = r.pts.map((p, i) => r1(Math.min(0.5, 0.1 + Math.min(cum[i], L - cum[i]) * 0.2)));
      continue;
    }
    const H = bridgeH(r);
    const endH = (p) => groundKeys.has(key(p)) && !elevated.has(key(p)) ? 0 : (elevated.get(key(p)) ?? H);
    const h0 = endH(r.pts[0]), h1 = endH(r.pts[r.pts.length - 1]);
    // 匝道：一端 0 一端高 → 從地面端以 RAMP_GRADE 爬到高端的高度後持平
    //（真的匝道是短坡，OSM 的 bridge 段常常拉得很長，全段線性內插會讓匝道
    //  低低地壓過橫交的道路）；兩端都高 → 兩端高度線性內插
    // 從地面端開始爬的匝道，若在爬坡途中橫越地面道路，就等過了那條路
    //（路寬一半 + 2 m）才開始爬：匝道不能 1、2 m 高地壓在路口上
    const sa = h0 === 0 ? climbStart(r.pts, cum, h1 || H) : 0;
    const sb = h1 === 0 ? climbStart([...r.pts].reverse(), [...cum].reverse().map((c) => L - c), h0 || H) : 0;
    const up = (s, top, s0) => Math.max(0, Math.min(top, (s - s0) * Math.max(RAMP_GRADE, top / Math.max(1, L - s0))));
    r.h = r.pts.map((p, i) => {
      if (h0 === 0 && h1 === 0) return r1(Math.min(up(cum[i], H, sa), up(L - cum[i], H, sb)));
      if (h0 === 0 && h1 > 0) return r1(up(cum[i], h1, sa));
      if (h1 === 0 && h0 > 0) return r1(up(L - cum[i], h0, sb));
      return r1(h0 + (h1 - h0) * (cum[i] / L));
    });
    if (h0 > 0) elevated.set(key(r.pts[0]), h0);
    if (h1 > 0) elevated.set(key(r.pts[r.pts.length - 1]), h1);
  }
  // 3b. 天橋樓梯：接到天橋的一端 = 橋面高度，另一端 = 地面。
  //     短於 3 m 的段（樓梯中間的平台）不升高，高度只分給長段。
  //     樓梯在 OSM 裡畫到橋的中心線，但橋面有寬度：在離橋端「半個橋寬 + 0.3 m」
  //     的地方加一個點，這一小段是平的（橋面高度），樓梯在橋邊就爬到頂。
  const deckHalf = new Map();
  for (const r of roads) if (r.bridge) for (const p of r.pts) deckHalf.set(key(p), Math.max(deckHalf.get(key(p)) ?? 0, r.w / 2));
  for (const r of roads) {
    if (r.hw !== 'steps' || r.bridge) continue;
    const a = elevated.get(key(r.pts[0])) ?? 0, b = elevated.get(key(r.pts.at(-1))) ?? 0;
    if (!a && !b) continue;
    const flat = new Set();
    const landing = (pts, end) => {   // end 0 = 開頭, 1 = 結尾
      const k = key(end ? pts.at(-1) : pts[0]), half = deckHalf.get(k);
      if (!half) return pts;
      const p0 = end ? pts.at(-1) : pts[0], p1 = end ? pts.at(-2) : pts[1];
      const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), d = half + 0.3;
      if (L < d + 1) return pts;
      const q = [p0[0] + (p1[0] - p0[0]) * d / L, p0[1] + (p1[1] - p0[1]) * d / L];
      return end ? [...pts.slice(0, -1), q, p0] : [p0, q, ...pts.slice(1)];
    };
    if (a) { const n = r.pts.length; r.pts = landing(r.pts, 0); if (r.pts.length > n) flat.add(0); }
    if (b) { const n = r.pts.length; r.pts = landing(r.pts, 1); if (r.pts.length > n) flat.add(r.pts.length - 2); }
    const seg = r.pts.slice(1).map((p, i) => Math.hypot(p[0] - r.pts[i][0], p[1] - r.pts[i][1]));
    let flights = seg.map((d, i) => d >= 3 && !flat.has(i) ? d : 0);
    if (!flights.some((d) => d > 0)) flights = seg;
    const total = flights.reduce((x, y) => x + y, 0) || 1;
    let run = 0;
    r.h = [r1(a)];
    for (const d of flights) { run += d; r.h.push(r1(a + (b - a) * run / total)); }
    r.stairs = 1;
  }
  // 4. 鋪面聯集
  const groundRoads = roads.filter((r) => !r.bridge);
  const drv = groundRoads.filter((r) => r.drivable);
  const carriage = offsetLines(drv.map((r) => r.pts), drv.map((r) => r.w / 2));
  const withWalk = drv.filter((r) => r.sw > 0);
  const walkOuter = offsetLines(withWalk.map((r) => r.pts), withWalk.map((r) => r.w / 2 + r.sw));
  const sidewalk = boolOp(ClipType.ctDifference, walkOuter, carriage);
  const walkers = groundRoads.filter((r) => !r.drivable);
  const pathAll = offsetLines(walkers.map((r) => r.pts), walkers.map((r) => r.w / 2));
  const path = boolOp(ClipType.ctDifference, pathAll, union([...carriage, ...sidewalk]));

  const groundPaths = { grass: [], campus: [], parking: [], plaza: [], paving: [] };
  for (const el of els) {
    const t = el.tags ?? {};
    if (t.building) continue;
    const kind = groundKind(t);
    if (!kind) continue;
    const rings = [];
    if (el.type === 'way' && Array.isArray(el.geometry)) {
      const pts = el.geometry.map((g) => project(g.lat, g.lon));
      const closed = pts.length > 3 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1];
      if (closed) rings.push({ role: 'outer', pts });
    } else if (el.type === 'relation' && Array.isArray(el.members)) {
      // multipolygon：把同角色的片段接成環
      const segs = { outer: [], inner: [] };
      for (const m of el.members) if (Array.isArray(m.geometry) && m.geometry.length > 1)
        (m.role === 'inner' ? segs.inner : segs.outer).push(m.geometry.map((g) => project(g.lat, g.lon)));
      for (const role of ['outer', 'inner']) for (const ring of joinRings(segs[role])) rings.push({ role, pts: ring });
    }
    if (!rings.length) continue;
    const outer = rings.filter((r) => r.role === 'outer').map((r) => toPath(r.pts));
    const inner = rings.filter((r) => r.role === 'inner').map((r) => toPath(r.pts));
    const shape = inner.length ? boolOp(ClipType.ctDifference, outer, inner) : outer;
    groundPaths[kind].push(...shape);
  }
  const ground = {};
  for (const k of Object.keys(groundPaths)) ground[k] = groundPaths[k].length ? union(groundPaths[k]) : [];

  // 5. 依 chunk 裁切輸出
  await mkdir(SURF_DIR, { recursive: true });
  for (const f of await readdir(SURF_DIR)) if (/^s_-?\d+_-?\d+\.json$/.test(f)) await unlink(join(SURF_DIR, f));
  const layers = { carriage, sidewalk, path, ...ground };
  const chunkFiles = [];
  const totals = {};
  for (let cx = Math.floor(minX / CHUNK); cx <= Math.floor(maxX / CHUNK); cx++) {
    for (let cz = Math.floor(minZ / CHUNK); cz <= Math.floor(maxZ / CHUNK); cz++) {
      const clipRect = rect(cx * CHUNK, cz * CHUNK, (cx + 1) * CHUNK, (cz + 1) * CHUNK);
      const out = { cx, cz };
      let any = false;
      for (const [name, paths] of Object.entries(layers)) {
        if (!paths.length) continue;
        const polys = toPolygons(boolOp(ClipType.ctIntersection, paths, clipRect));
        if (polys.length) { out[name] = polys; any = true; totals[name] = (totals[name] ?? 0) + polys.length; }
      }
      if (!any) continue;
      const file = `s_${cx}_${cz}.json`;
      await writeFile(join(SURF_DIR, file), JSON.stringify(out));
      chunkFiles.push({ cx, cz, file });
    }
  }

  const net = {
    attribution: '© OpenStreetMap contributors',
    license: 'ODbL 1.0 — https://www.openstreetmap.org/copyright',
    generatedAt: new Date().toISOString(),
    sourceFetchedAt: raw.fetchedAt ?? null,
    note: '由 tools/build-streets.mjs 產生。w=車道寬、sw=單側人行道寬（公尺）；h=高架橋頂點高度。',
    chunkSize: CHUNK,
    surfaces: chunkFiles,
    roads: roads.map((r) => {
      const o = { id: r.id, name: r.name, hw: r.hw, w: r.w, sw: r.sw,
        p: r.pts.flatMap(([x, z]) => [r1(x), r1(z)]) };
      if (r.lanes) o.lanes = r.lanes;
      if (r.oneway) o.oneway = 1;
      if (r.bridge) { o.bridge = 1; o.layer = r.layer; o.h = r.h; if (r.kind) o.kind = r.kind; }
      if (r.stairs) { o.stairs = 1; o.h = r.h; }
      return o;
    }),
    nodes: nodes.map((n) => ({ x: r1(n.x), z: r1(n.z), a: n.a })),
  };
  if (rails.length) net.rails = rails;
  net.map = { water: mapWater, rivers: mapRivers, green: mapGreen };
  await writeFile(OUT_NET, JSON.stringify(net));
  console.log(`[build-streets] 鐵路 ${rails.length} 段`);
  console.log(`[build-streets] 道路 ${roads.length}（車道路 ${roads.filter((r) => r.drivable).length}、高架 ${roads.filter((r) => r.bridge).length}）、路口 ${nodes.length}`);
  console.log(`[build-streets] 鋪面 chunk ${chunkFiles.length}；多邊形數`, totals);
}

// 把 multipolygon 的線段首尾相接成封閉環
function joinRings(segs) {
  const rings = [];
  const pool = segs.map((s) => s.slice());
  const same = (a, b) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
  while (pool.length) {
    let cur = pool.shift();
    let guard = 0;
    while (!same(cur[0], cur.at(-1)) && guard++ < 500) {
      const i = pool.findIndex((s) => same(s[0], cur.at(-1)) || same(s.at(-1), cur.at(-1)));
      if (i < 0) break;
      const s = pool.splice(i, 1)[0];
      cur = cur.concat(same(s[0], cur.at(-1)) ? s.slice(1) : s.reverse().slice(1));
    }
    if (cur.length > 3 && same(cur[0], cur.at(-1))) rings.push(cur);
  }
  return rings;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
