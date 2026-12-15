#!/usr/bin/env node
/**
 * build-chunks.mjs — 把 public/data/osm-raw.json 投影成公尺座標並切成 chunk。
 *
 * 原點：lat0=25.04216, lon0=121.53535（北科大正校門）
 * 投影：x = (lon - lon0) * 111320 * cos(lat0)
 *       z = -(lat - lat0) * 110574          （北為 -z，符合 three.js 慣例）
 * Chunk：256 m × 256 m，cx = floor(x / 256)，cz = floor(z / 256)
 *
 * 輸出：
 *   public/data/chunks/index.json          chunk 清單、原點、投影、統計
 *   public/data/chunks/chunk_<cx>_<cz>.json 每 chunk 的 buildings / roads /
 *                                           water / green / pois
 * 目前先用 JSON（可讀、好除錯）；二進位格式（typed array / 自訂 bin）
 * 為後續優化，屆時 index.json 的 format 欄位會標示版本。
 *
 * Overpass 回傳的 way 幾何是完整路段（高架道路等會延伸到 bbox 外數公里），
 * 故所有幾何先裁切到 bbox 範圍再切 chunk，避免產生範圍外的遠方 chunk；
 * 被裁成多段的道路以同 id 的多筆 polyline 輸出。
 * 跨 chunk 的道路 / 建築 / 水域 / 綠地會複製到它實際經過的每個 chunk
 * （以線段與 chunk 矩形相交判定），渲染端可用 id 去重；
 * index.json 的 totals.unique 為去重後數量，chunkAssignments 為複製後總筆數。
 * 缺 levels / height / lanes 的資料保留 null，不捏造預設值（預設樓高由遊戲端決定）。
 *
 * 資料授權：© OpenStreetMap contributors，ODbL 1.0
 * 用法：node tools/build-chunks.mjs
 */
import { osmRawPath } from './osm-path.mjs';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeChunk } from '../src/chunkbin.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RAW_PATH = osmRawPath();
const CHUNK_DIR = join(ROOT, 'public', 'data', 'chunks');

const LAT0 = 25.04216;
const LON0 = 121.53535;
const CHUNK_SIZE = 256;
const ATTRIBUTION = '© OpenStreetMap contributors';
const LICENSE = 'ODbL 1.0 (Open Database License) — https://www.openstreetmap.org/copyright';

const COS_LAT0 = Math.cos((LAT0 * Math.PI) / 180);
const round2 = (v) => {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r; // 避免 -0
};
const project = (lat, lon) => [
  round2((lon - LON0) * 111320 * COS_LAT0),
  round2(-(lat - LAT0) * 110574),
];

// 裁切範圍（公尺）：由 osm-raw.json 的 bbox 投影而來，main() 讀檔後設定。
const FALLBACK_BBOX = { south: 25.0365, west: 121.5265, north: 25.0515, east: 121.5465 };
let AREA = null;
function setArea(bbox) {
  AREA = {
    minX: (bbox.west - LON0) * 111320 * COS_LAT0,
    maxX: (bbox.east - LON0) * 111320 * COS_LAT0,
    minZ: -(bbox.north - LAT0) * 110574,
    maxZ: -(bbox.south - LAT0) * 110574,
  };
}
setArea(FALLBACK_BBOX);

const parseNum = (v) => {
  if (v == null) return null;
  const n = parseFloat(String(v).replace(/m$/i, '').trim());
  return Number.isFinite(n) ? n : null;
};
const parseIntOrNull = (v) => {
  if (v == null) return null;
  const n = parseInt(String(v).split(';')[0], 10);
  return Number.isFinite(n) ? n : null;
};

/** 取 element 的所有 ring / line（公尺座標陣列的陣列）。 */
function geometryLines(el) {
  if (el.type === 'node' && el.lat != null && el.lon != null) {
    return [{ role: '', points: [project(el.lat, el.lon)], latLon: [[el.lat, el.lon]] }];
  }
  if (el.type === 'way' && Array.isArray(el.geometry)) {
    return [
      {
        role: '',
        points: el.geometry.map((g) => project(g.lat, g.lon)),
        latLon: el.geometry.map((g) => [g.lat, g.lon]),
      },
    ];
  }
  if (el.type === 'relation' && Array.isArray(el.members)) {
    const lines = [];
    for (const m of el.members) {
      if (Array.isArray(m.geometry) && m.geometry.length) {
        lines.push({
          role: m.role ?? '',
          points: m.geometry.map((g) => project(g.lat, g.lon)),
          latLon: m.geometry.map((g) => [g.lat, g.lon]),
        });
      } else if (m.lat != null && m.lon != null) {
        lines.push({ role: m.role ?? '', points: [project(m.lat, m.lon)], latLon: [[m.lat, m.lon]] });
      }
    }
    return lines;
  }
  return [];
}

const ringArea = (pts) => {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
  }
  return Math.abs(a / 2);
};
const isClosed = (pts) =>
  pts.length > 2 &&
  pts[0][0] === pts[pts.length - 1][0] &&
  pts[0][1] === pts[pts.length - 1][1];

// --- bbox 裁切 ------------------------------------------------------------
const dedupeConsecutive = (pts) =>
  pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);

/** Liang–Barsky：線段裁到 AREA，回傳 [a, b] 或 null。 */
function clipSegment([x1, z1], [x2, z2]) {
  const dx = x2 - x1;
  const dz = z2 - z1;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dz, dz];
  const q = [x1 - AREA.minX, AREA.maxX - x1, z1 - AREA.minZ, AREA.maxZ - z1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return null;
    }
  }
  return [
    [round2(x1 + t0 * dx), round2(z1 + t0 * dz)],
    [round2(x1 + t1 * dx), round2(z1 + t1 * dz)],
  ];
}

/** 開放折線裁切：回傳一或多段 polyline（進出 bbox 多次時分段）。 */
function clipPolyline(pts) {
  const pieces = [];
  let current = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const seg = clipSegment(pts[i], pts[i + 1]);
    if (!seg) {
      current = null;
      continue;
    }
    const [a, b] = seg;
    if (current && current[current.length - 1][0] === a[0] && current[current.length - 1][1] === a[1]) {
      current.push(b);
    } else {
      current = [a, b];
      pieces.push(current);
    }
  }
  return pieces.map(dedupeConsecutive).filter((piece) => piece.length >= 2);
}

/** 封閉 ring 裁切（Sutherland–Hodgman）；回傳封閉 ring 或 null。 */
function clipPolygonRing(pts) {
  let poly = isClosed(pts) ? pts.slice(0, -1) : [...pts];
  const edges = [
    { inside: (p) => p[0] >= AREA.minX, intersect: (a, b) => intersectAt(a, b, 'x', AREA.minX) },
    { inside: (p) => p[0] <= AREA.maxX, intersect: (a, b) => intersectAt(a, b, 'x', AREA.maxX) },
    { inside: (p) => p[1] >= AREA.minZ, intersect: (a, b) => intersectAt(a, b, 'z', AREA.minZ) },
    { inside: (p) => p[1] <= AREA.maxZ, intersect: (a, b) => intersectAt(a, b, 'z', AREA.maxZ) },
  ];
  function intersectAt(a, b, axis, value) {
    const i = axis === 'x' ? 0 : 1;
    const t = (value - a[i]) / (b[i] - a[i]);
    return [round2(a[0] + t * (b[0] - a[0])), round2(a[1] + t * (b[1] - a[1]))];
  }
  for (const edge of edges) {
    if (!poly.length) break;
    const next = [];
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i];
      const prev = poly[(i + poly.length - 1) % poly.length];
      if (edge.inside(cur)) {
        if (!edge.inside(prev)) next.push(edge.intersect(prev, cur));
        next.push(cur);
      } else if (edge.inside(prev)) {
        next.push(edge.intersect(prev, cur));
      }
    }
    poly = next;
  }
  poly = dedupeConsecutive(poly);
  if (poly.length < 3) return null;
  return [...poly, poly[0]];
}

/** 面狀 lines 裁切（保留 role）；裁掉的 ring 直接移除。 */
function clipPolygonLines(lines) {
  const out = [];
  for (const line of lines) {
    const ring = clipPolygonRing(line.points);
    if (ring) out.push({ role: line.role, points: ring });
  }
  return out;
}

/** 面狀 feature：polygon = 最大 outer ring；多 ring 時另附 rings（含 inner 洞）。 */
function polygonFields(lines) {
  const outer = lines.filter((l) => l.role !== 'inner');
  const pool = outer.length ? outer : lines;
  const main = pool.reduce((best, l) => (ringArea(l.points) > ringArea(best.points) ? l : best), pool[0]);
  const fields = { polygon: main.points };
  if (lines.length > 1) {
    fields.rings = lines.map((l) => ({ role: l.role || 'outer', polygon: l.points }));
  }
  return fields;
}

/** POI 代表點：node 用自身座標；way / relation 用外環頂點平均。 */
function representativePoint(el, lines) {
  if (el.type === 'node' && el.lat != null) {
    return { point: project(el.lat, el.lon), lat: el.lat, lon: el.lon };
  }
  // public_transport=stop_area 等 relation：成員多為 node，
  // 以落在 bbox 內的成員節點平均為代表點（無則用全部成員）。
  const nodeLines = lines.filter((l) => l.points.length === 1);
  if (nodeLines.length >= 2) {
    const inside = nodeLines.filter(
      (l) =>
        l.points[0][0] >= AREA.minX && l.points[0][0] <= AREA.maxX &&
        l.points[0][1] >= AREA.minZ && l.points[0][1] <= AREA.maxZ,
    );
    const use = inside.length ? inside : nodeLines;
    const avg = (get) => use.reduce((sum, l) => sum + get(l), 0) / use.length;
    return {
      point: [round2(avg((l) => l.points[0][0])), round2(avg((l) => l.points[0][1]))],
      lat: Math.round(avg((l) => l.latLon[0][0]) * 1e7) / 1e7,
      lon: Math.round(avg((l) => l.latLon[0][1]) * 1e7) / 1e7,
    };
  }
  const pool = lines.filter((l) => l.role !== 'inner');
  const main = (pool.length ? pool : lines).reduce(
    (best, l) => (l.points.length > best.points.length ? l : best),
    (pool.length ? pool : lines)[0],
  );
  let pts = main.points;
  let ll = main.latLon;
  if (isClosed(pts)) {
    pts = pts.slice(0, -1);
    ll = ll.slice(0, -1);
  }
  const avg = (arr, i) => arr.reduce((s, p) => s + p[i], 0) / arr.length;
  return {
    point: [round2(avg(pts, 0)), round2(avg(pts, 1))],
    lat: Math.round(avg(ll, 0) * 1e7) / 1e7,
    lon: Math.round(avg(ll, 1) * 1e7) / 1e7,
  };
}

// --- chunk 相交判定 -------------------------------------------------------
function segmentIntersectsRect([x1, z1], [x2, z2], minX, minZ, maxX, maxZ) {
  // Liang–Barsky 裁切：線段與矩形有交集回傳 true。
  const dx = x2 - x1;
  const dz = z2 - z1;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dz, dz];
  const q = [x1 - minX, maxX - x1, z1 - minZ, maxZ - z1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

function pointInPolygon([x, z], polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i];
    const [xj, zj] = polygon[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** feature（多條 line / ring）實際經過的 chunk 座標清單 [[cx, cz], …]。 */
function chunksForLines(lines) {
  const all = lines.flatMap((l) => l.points);
  if (!all.length) return [];
  const xs = all.map((p) => p[0]);
  const zs = all.map((p) => p[1]);
  const cxMin = Math.floor(Math.min(...xs) / CHUNK_SIZE);
  const cxMax = Math.floor(Math.max(...xs) / CHUNK_SIZE);
  const czMin = Math.floor(Math.min(...zs) / CHUNK_SIZE);
  const czMax = Math.floor(Math.max(...zs) / CHUNK_SIZE);
  const result = [];
  for (let cx = cxMin; cx <= cxMax; cx++) {
    for (let cz = czMin; cz <= czMax; cz++) {
      const minX = cx * CHUNK_SIZE;
      const minZ = cz * CHUNK_SIZE;
      const maxX = minX + CHUNK_SIZE;
      const maxZ = minZ + CHUNK_SIZE;
      let hit = false;
      for (const line of lines) {
        const pts = line.points;
        if (pts.length === 1) {
          hit = pts[0][0] >= minX && pts[0][0] < maxX && pts[0][1] >= minZ && pts[0][1] < maxZ;
        } else {
          for (let i = 0; i + 1 < pts.length && !hit; i++) {
            hit = segmentIntersectsRect(pts[i], pts[i + 1], minX, minZ, maxX, maxZ);
          }
          // 大型面狀 feature 完全包住 chunk（無頂點 / 邊落在 chunk 內）時補判。
          if (!hit && isClosed(pts)) hit = pointInPolygon([minX, minZ], pts);
        }
        if (hit) break;
      }
      if (hit) result.push([cx, cz]);
    }
  }
  return result;
}

// --- feature 轉換 ---------------------------------------------------------
function toFeatures(el) {
  const tags = el.tags ?? {};
  const lines = geometryLines(el);
  if (!lines.length || !lines.some((l) => l.points.length)) return [];
  const out = []; // { category, feature, lines（判定 chunk 用） }
  const name = tags.name ?? null;

  // 地下建物（捷運站體、地下街：layer<0、location=underground）不在地面上，
  // 擠出成地面方塊會蓋住道路，所以不輸出。
  const underground = tags.location === 'underground' || tags.location === 'underwater' ||
    (parseIntOrNull(tags.layer) ?? 0) < 0;
  if (tags.building && !underground) {
    const clipped = clipPolygonLines(lines);
    if (clipped.length) out.push({
      category: 'buildings',
      lines: clipped,
      feature: {
        id: el.id,
        osmType: el.type,
        building: tags.building,
        name,
        levels: parseNum(tags['building:levels']),
        height: parseNum(tags.height ?? tags['building:height']),
        ...polygonFields(clipped),
      },
    });
  }
  if (tags.highway && el.type !== 'node') { // bus_stop node 是 POI，不是道路線
    // relation 道路罕見；取最長一條線，way 則為唯一一條。
    const main = lines.reduce((b, l) => (l.points.length > b.points.length ? l : b), lines[0]);
    clipPolyline(main.points).forEach((piece, i) => {
      out.push({
        category: 'roads',
        countUnique: i === 0,
        lines: [{ role: '', points: piece }],
        feature: {
          id: el.id,
          osmType: el.type,
          highway: tags.highway,
          name,
          lanes: parseIntOrNull(tags.lanes),
          bridge: tags.bridge ?? null,
          tunnel: tags.tunnel ?? null,
          layer: parseIntOrNull(tags.layer),
          oneway: tags.oneway ?? null,
          polyline: piece,
        },
      });
    });
  }
  if (tags.waterway || tags.natural === 'water') {
    const main = lines.reduce((b, l) => (l.points.length > b.points.length ? l : b), lines[0]);
    const closed = isClosed(main.points);
    const base = {
      id: el.id,
      osmType: el.type,
        waterway: tags.waterway ?? null,
        natural: tags.natural ?? null,
        water: tags.water ?? null,
      name,
    };
    if (closed) {
      const clipped = clipPolygonLines(lines);
      if (clipped.length) {
        out.push({ category: 'water', lines: clipped, feature: { ...base, ...polygonFields(clipped) } });
      }
    } else {
      clipPolyline(main.points).forEach((piece, i) => {
        out.push({
          category: 'water',
          countUnique: i === 0,
          lines: [{ role: '', points: piece }],
          feature: { ...base, polyline: piece },
        });
      });
    }
  }
  if (
    tags.leisure === 'park' ||
    ['grass', 'meadow', 'recreation_ground', 'village_green'].includes(tags.landuse)
  ) {
    const main = lines.reduce((b, l) => (l.points.length > b.points.length ? l : b), lines[0]);
    const closed = isClosed(main.points);
    const base = {
      id: el.id,
      osmType: el.type,
        leisure: tags.leisure ?? null,
        landuse: tags.landuse ?? null,
      name,
    };
    if (closed) {
      const clipped = clipPolygonLines(lines);
      if (clipped.length) {
        out.push({ category: 'green', lines: clipped, feature: { ...base, ...polygonFields(clipped) } });
      }
    } else {
      clipPolyline(main.points).forEach((piece, i) => {
        out.push({
          category: 'green',
          countUnique: i === 0,
          lines: [{ role: '', points: piece }],
          feature: { ...base, polyline: piece },
        });
      });
    }
  }
  if (
    tags.shop === 'convenience' ||
    tags.amenity === 'restaurant' ||
    tags.amenity === 'pharmacy' ||
    tags.amenity === 'bank' ||
    tags.amenity === 'school' ||
    tags.amenity === 'university' ||
    tags.railway === 'subway_entrance' ||
    tags.railway === 'station' ||
    tags.public_transport
  ) {
    const rep = representativePoint(el, lines);
    const inArea =
      rep.point[0] >= AREA.minX && rep.point[0] <= AREA.maxX &&
      rep.point[1] >= AREA.minZ && rep.point[1] <= AREA.maxZ;
    if (inArea) out.push({
      category: 'pois',
      lines: [{ role: '', points: [rep.point] }],
      feature: {
        id: el.id,
        osmType: el.type,
        name,
        shop: tags.shop ?? null,
        amenity: tags.amenity ?? null,
        railway: tags.railway ?? null,
        public_transport: tags.public_transport ?? null,
        ref: tags.ref ?? null,
        entrance: tags.entrance ?? null,
        kind: tags.shop==='convenience'?'convenience':tags.railway==='subway_entrance'?'subway_entrance':tags.railway==='station'?'station':tags.amenity??'other',
        point: rep.point,
        lat: rep.lat,
        lon: rep.lon,
      },
    });
  }
  return out;
}

async function main() {
  let raw;
  try {
    raw = JSON.parse(await readFile(RAW_PATH, 'utf8'));
  } catch (err) {
    console.error(`[build-chunks] 讀不到 ${RAW_PATH}：${err.message}`);
    console.error('[build-chunks] 請先執行 node tools/fetch-osm.mjs');
    process.exitCode = 1;
    return;
  }
  setArea(raw.bbox ?? FALLBACK_BBOX);
  const elements = raw.elements ?? [];
  console.log(`[build-chunks] 讀入 ${elements.length} 個 elements（抓取時間 ${raw.fetchedAt ?? '未知'}）`);

  const chunks = new Map(); // "cx,cz" -> {cx, cz, buildings, roads, water, green, pois}
  const unique = { buildings: 0, roads: 0, water: 0, green: 0, pois: 0 };
  const assignments = { buildings: 0, roads: 0, water: 0, green: 0, pois: 0 };
  let skippedNoGeometryOrOutsideArea = 0;

  for (const el of elements) {
    const features = toFeatures(el);
    if (!features.length) {
      skippedNoGeometryOrOutsideArea += 1;
      continue;
    }
    for (const { category, feature, lines, countUnique } of features) {
      if (countUnique !== false) unique[category] += 1;
      for (const [cx, cz] of chunksForLines(lines)) {
        const key = `${cx},${cz}`;
        if (!chunks.has(key)) {
          chunks.set(key, { cx, cz, buildings: [], roads: [], water: [], green: [], pois: [] });
        }
        chunks.get(key)[category].push(feature);
        assignments[category] += 1;
      }
    }
  }

  await mkdir(CHUNK_DIR, { recursive: true });
  // 清掉舊 chunk 檔，避免範圍 / 資料變更後留下過期檔案。
  for (const file of await readdir(CHUNK_DIR)) {
    if (/^chunk_-?\d+_-?\d+\.(json|bin)$/.test(file)) await unlink(join(CHUNK_DIR, file));
  }

  const chunkList = [...chunks.values()].sort((a, b) => a.cx - b.cx || a.cz - b.cz);
  const indexChunks = [];
  for (const chunk of chunkList) {
    const file = `chunk_${chunk.cx}_${chunk.cz}.bin`;
    const bounds = {
      minX: chunk.cx * CHUNK_SIZE,
      maxX: (chunk.cx + 1) * CHUNK_SIZE,
      minZ: chunk.cz * CHUNK_SIZE,
      maxZ: (chunk.cz + 1) * CHUNK_SIZE,
    };
    const counts = {
      buildings: chunk.buildings.length,
      roads: chunk.roads.length,
      water: chunk.water.length,
      green: chunk.green.length,
      pois: chunk.pois.length,
    };
    const binFile = `chunk_${chunk.cx}_${chunk.cz}.bin`;
    await writeFile(join(CHUNK_DIR, binFile), encodeChunk(chunk.cx, chunk.cz, chunk));
    indexChunks.push({ cx: chunk.cx, cz: chunk.cz, file, bounds, counts });
  }

  const index = {
    attribution: ATTRIBUTION,
    license: LICENSE,
    format: 'tgc1-binary-v1',
    formatNote: '二進位 TGC1 chunk（src/chunkbin.js 定義）；名稱在 data/names.json。',
    generatedAt: new Date().toISOString(),
    sourceFetchedAt: raw.fetchedAt ?? null,
    bbox: raw.bbox ?? null,
    areaBoundsMeters: {
      minX: round2(AREA.minX), maxX: round2(AREA.maxX),
      minZ: round2(AREA.minZ), maxZ: round2(AREA.maxZ),
    },
    clippingNote: '幾何已裁切到 bbox 範圍；被裁成多段的道路以同 id 多筆 polyline 輸出。',
    origin: { lat0: LAT0, lon0: LON0, label: '北科大正校門' },
    projection: 'x=(lon-lon0)*111320*cos(lat0); z=-(lat-lat0)*110574（公尺，北為 -z）',
    chunkSize: CHUNK_SIZE,
    chunkCount: indexChunks.length,
    totals: {
      unique,
      chunkAssignments: assignments,
      note: 'unique 為去重後 feature 數；跨 chunk 的 feature 會複製到經過的每個 chunk，故 chunkAssignments 較大，渲染端可用 id 去重。',
    },
    skippedNoGeometryOrOutsideArea,
    chunks: indexChunks,
  };
  const names = {};
  for (const chunk of chunkList)
    for (const cat of ['buildings','roads','water','green','pois'])
      for (const f of chunk[cat]) if (f.name) names[f.id] = f.name;
  await writeFile(join(CHUNK_DIR, '..', 'names.json'), JSON.stringify(names), 'utf8');
  await writeFile(join(CHUNK_DIR, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8');

  console.log(`[build-chunks] chunk 數：${indexChunks.length}（${CHUNK_SIZE}m × ${CHUNK_SIZE}m）`);
  console.log('[build-chunks] unique 統計：', JSON.stringify(unique));
  console.log('[build-chunks] chunkAssignments 統計：', JSON.stringify(assignments));
  console.log(`[build-chunks] 無幾何 / 裁切後在範圍外跳過：${skippedNoGeometryOrOutsideArea}`);
  console.log(
    '[build-chunks] chunk 範圍 cx',
    Math.min(...indexChunks.map((c) => c.cx)),
    '…',
    Math.max(...indexChunks.map((c) => c.cx)),
    '，cz',
    Math.min(...indexChunks.map((c) => c.cz)),
    '…',
    Math.max(...indexChunks.map((c) => c.cz)),
  );
  console.log(`[build-chunks] 已寫入 ${join(CHUNK_DIR, 'index.json')} 與 ${indexChunks.length} 個 chunk 檔`);
}

main().catch((err) => {
  console.error('[build-chunks] 未預期錯誤：', err);
  process.exitCode = 1;
});
