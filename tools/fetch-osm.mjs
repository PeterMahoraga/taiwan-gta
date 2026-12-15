#!/usr/bin/env node
/**
 * fetch-osm.mjs — 下載 OpenStreetMap 資料（Overpass API），可抓大範圍。
 *
 * 用法（在你自己的電腦上跑，需要能連 Overpass）：
 *   node tools/fetch-osm.mjs                     北科大周邊（預設，約 2 × 1.7 km）
 *   node tools/fetch-osm.mjs --area taipei       台北市（約略外框，分塊抓）
 *   node tools/fetch-osm.mjs --area taipei-core  台北市中心（萬華到信義、圓山到公館）
 *   node tools/fetch-osm.mjs --bbox 25.00,121.48,25.10,121.60   自訂 南,西,北,東
 *   加 --tile 0.02 可改分塊大小（度），預設 0.02（約 2 km）
 *
 * 大範圍會切成小塊逐一查詢（Overpass 一次查太大會逾時），每塊存在
 * osm-cache/tiles/（不進 git），中斷後重跑會跳過已抓好的塊。全部抓完後依
 * type+id 去重，合併成一份。
 *
 * 輸出：
 *   預設範圍：public/data/osm-raw.json、public/data/osm-summary.json（原本的位置）
 *   其他範圍：osm-cache/osm-raw.json（太大，不放進網站），summary 仍寫 public/data/
 *   build-chunks / build-streets 會優先讀 osm-cache/osm-raw.json（見 tools/osm-path.mjs）
 *
 * 全台灣：Overpass 不適合一次抓全島（上千塊、資料量很大）。範圍外框只是外框，
 * 外框內的海面也會被查詢；請先從 taipei-core 或 taipei 開始。
 *
 * 抓取內容：
 *   - building 輪廓（building:levels / height / building:height / name）
 *   - highway 道路（lanes / bridge / tunnel / layer / name）
 *   - waterway、natural=water 水域
 *   - 地面：全部 landuse、leisure（公園/綠地/運動場⋯）、amenity=parking、
 *     學校/醫院範圍、area:highway、place=square（給遊戲鋪草地或鋪面用）
 *   - 鐵路：railway=subway/rail/light_rail 路線（捷運、台鐵，給全圖顯示）
 *   - POI：shop=convenience、amenity=school/university、
 *          railway=subway_entrance/station、public_transport、
 *          amenity=restaurant/pharmacy/bank（r15 新增；目前 shipped 資料
 *          還沒有這三種 POI，需重抓 + build-chunks 才會進 chunk，
 *          在那之前遊戲 runtime 以程序化 cell 選點，見 src/config/poi.js）
 *
 * 資料授權：© OpenStreetMap contributors，ODbL 1.0
 *   https://www.openstreetmap.org/copyright
 */
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'data');

// 範圍外框（南、西、北、東，度）。taipei 只是涵蓋台北市的約略外框，會包到
// 一部分新北市；要精確請用 --bbox。
export const AREAS = {
  ntut: { south: 25.0365, west: 121.5265, north: 25.0515, east: 121.5465, label: '北科大周邊' },
  'taipei-core': { south: 25.00, west: 121.49, north: 25.09, east: 121.58, label: '台北市中心' },
  taipei: { south: 24.96, west: 121.45, north: 25.21, east: 121.67, label: '台北市（約略外框）' },
};
export function parseArgs(argv) {
  const opt = { area: 'ntut', bbox: null, tile: 0.02 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--area') opt.area = argv[++i];
    else if (a === '--bbox') {
      const v = argv[++i].split(',').map(Number);
      if (v.length !== 4 || v.some(Number.isNaN)) throw new Error('--bbox 要寫成 南,西,北,東');
      opt.bbox = { south: v[0], west: v[1], north: v[2], east: v[3], label: '自訂範圍' };
      opt.area = 'custom';
    } else if (a === '--tile') opt.tile = Number(argv[++i]);
  }
  if (!opt.bbox) {
    if (!AREAS[opt.area]) throw new Error(`不認得的範圍 ${opt.area}，可用：${Object.keys(AREAS).join('、')}`);
    opt.bbox = AREAS[opt.area];
  }
  return opt;
}
// 把外框切成 tile×tile 度的小塊（邊緣小塊較小）。座標四捨五入到 1e-6 度。
export function tilesOf(bbox, tile) {
  const r = v => Math.round(v * 1e6) / 1e6, out = [];
  for (let s = bbox.south; s < bbox.north - 1e-9; s += tile)
    for (let w = bbox.west; w < bbox.east - 1e-9; w += tile)
      out.push({ south: r(s), west: r(w), north: r(Math.min(bbox.north, s + tile)), east: r(Math.min(bbox.east, w + tile)) });
  return out;
}
// 多塊結果合併：同一個 type+id 只留一份（out geom 給的是整條 way 的幾何，
// 跨塊的 way 每塊都一樣，留第一份即可）。
export function mergeElements(lists) {
  const seen = new Set(), out = [];
  for (const list of lists) for (const el of list) {
    const k = el.type + '/' + el.id;
    if (seen.has(k)) continue;
    seen.add(k); out.push(el);
  }
  return out;
}

const ATTRIBUTION = '© OpenStreetMap contributors';
const LICENSE = 'ODbL 1.0 (Open Database License) — https://www.openstreetmap.org/copyright';

const USER_AGENT =
  'taiwan-gta-sa-osm-pipeline/1.0 (educational game prototype; Node.js fetch-osm.mjs)';

// 主 endpoint 失敗（逾時 / 429 / 5xx / 網路錯誤）時依序試備援。
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.nchc.org.tw/api/interpreter',
];

const REQUEST_TIMEOUT_MS = 120_000;

// out geom：way / relation 直接帶 geometry 座標，後續 build-chunks 不必再 join node。
export const queryFor = (b) => { const BBOX_STR = `${b.south},${b.west},${b.north},${b.east}`; return `
[out:json][timeout:90];
(
  way["building"](${BBOX_STR});
  relation["building"](${BBOX_STR});
  way["highway"](${BBOX_STR});
  way["waterway"](${BBOX_STR});
  relation["waterway"](${BBOX_STR});
  way["natural"="water"](${BBOX_STR});
  relation["natural"="water"](${BBOX_STR});
  way["leisure"](${BBOX_STR});
  relation["leisure"](${BBOX_STR});
  way["landuse"](${BBOX_STR});
  relation["landuse"](${BBOX_STR});
  way["amenity"~"^(parking|school|university|college|kindergarten|hospital|place_of_worship)$"](${BBOX_STR});
  relation["amenity"~"^(parking|school|university|college|kindergarten|hospital)$"](${BBOX_STR});
  way["area:highway"](${BBOX_STR});
  way["place"="square"](${BBOX_STR});
  relation["place"="square"](${BBOX_STR});
  node["shop"="convenience"](${BBOX_STR});
  way["shop"="convenience"](${BBOX_STR});
  node["amenity"~"^(restaurant|pharmacy|bank)$"](${BBOX_STR});
  way["amenity"~"^(restaurant|pharmacy|bank)$"](${BBOX_STR});
  relation["amenity"~"^(restaurant|pharmacy|bank)$"](${BBOX_STR});
  node["amenity"~"^(school|university)$"](${BBOX_STR});
  way["amenity"~"^(school|university)$"](${BBOX_STR});
  relation["amenity"~"^(school|university)$"](${BBOX_STR});
  node["railway"~"^(subway_entrance|station)$"](${BBOX_STR});
  way["railway"~"^(subway_entrance|station)$"](${BBOX_STR});
  relation["railway"~"^(subway_entrance|station)$"](${BBOX_STR});
  node["public_transport"](${BBOX_STR});
  way["public_transport"](${BBOX_STR});
  relation["public_transport"](${BBOX_STR});
);
  way["railway"~"^(subway|rail|light_rail|monorail)$"](${BBOX_STR});
);
out geom;
`.trim(); };

/** 一個 element 可同時屬於多類（例如學校建築同時是 building 與 POI），故分類可重疊。 */
export function categorize(tags = {}, type = 'way') {
  const cats = [];
  if (tags.building && type !== 'node') cats.push('buildings');
  // highway=bus_stop 等 node 是站牌點位（經 public_transport 查詢進來），不是道路線。
  if (tags.highway && type !== 'node') cats.push('roads');
  if (tags.waterway || tags.natural === 'water') cats.push('water');
  if (
    tags.leisure === 'park' ||
    ['grass', 'meadow', 'recreation_ground', 'village_green'].includes(tags.landuse)
  ) {
    cats.push('green');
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
    cats.push('pois');
  }
  return cats;
}

async function fetchFromEndpoint(endpoint, QUERY) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'application/json',
      },
      body: new URLSearchParams({ data: QUERY }),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}: ${text.slice(0, 300)}`);
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`回應不是合法 JSON（前 300 字）：${text.slice(0, 300)}`);
    }
    if (!Array.isArray(json.elements)) {
      throw new Error('回應缺少 elements 陣列');
    }
    return json;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`逾時（>${REQUEST_TIMEOUT_MS / 1000}s）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTile(b) {
  const errors = [];
  for (const endpoint of ENDPOINTS) {
    try {
      const data = await fetchFromEndpoint(endpoint, queryFor(b));
      return { data, endpoint, errors };
    } catch (err) {
      console.error(`[fetch-osm]   失敗 ${endpoint}：${err.message}`);
      errors.push({ endpoint, error: err.message });
    }
  }
  return { data: null, endpoint: null, errors };
}
const exists = p => access(p).then(() => true, () => false);

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  const BBOX = { south: opt.bbox.south, west: opt.bbox.west, north: opt.bbox.north, east: opt.bbox.east };
  const isDefault = opt.area === 'ntut';
  const tiles = isDefault ? [BBOX] : tilesOf(BBOX, opt.tile);
  const QUERY = queryFor(BBOX);
  const fetchedAt = new Date().toISOString();
  console.log(`[fetch-osm] 範圍 ${opt.bbox.label}：${BBOX.south},${BBOX.west} – ${BBOX.north},${BBOX.east}，${tiles.length} 塊`);
  const cacheDir = join(ROOT, 'osm-cache', 'tiles');
  await mkdir(cacheDir, { recursive: true });
  const lists = [], errors = [];
  let usedEndpoint = null, meta = null;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i], file = join(cacheDir, `${t.south}_${t.west}_${t.north}_${t.east}.json`);
    if (!isDefault && await exists(file)) {
      lists.push(JSON.parse(await readFile(file, 'utf8')).elements);
      console.log(`[fetch-osm] ${i + 1}/${tiles.length} 已有快取`);
      continue;
    }
    console.log(`[fetch-osm] ${i + 1}/${tiles.length} 抓取 ${t.south},${t.west} …`);
    const r = await fetchTile(t);
    errors.push(...r.errors);
    if (!r.data) {
      console.error('[fetch-osm] 這一塊所有 Overpass endpoint 皆失敗，停止（已抓的塊留在 osm-cache/tiles，重跑會接著抓）。');
      process.exitCode = 1;
      return;
    }
    usedEndpoint = r.endpoint; meta = r.data;
    if (!isDefault) await writeFile(file, JSON.stringify({ bbox: t, elements: r.data.elements }), 'utf8');
    lists.push(r.data.elements);
    if (i < tiles.length - 1) await new Promise(res => setTimeout(res, 1500)); // 對公用伺服器客氣一點
  }
  const data = { elements: mergeElements(lists), version: meta?.version, generator: meta?.generator, osm3s: meta?.osm3s };
  console.log(`[fetch-osm] 合併後 ${data.elements.length} 個 elements`);

  // 分類統計（可重疊）＋ POI 細分。
  const counts = { buildings: 0, roads: 0, water: 0, green: 0, pois: 0 };
  const poiBreakdown = {
    'shop=convenience': 0,
    'amenity=restaurant': 0,
    'amenity=pharmacy': 0,
    'amenity=bank': 0,
    'amenity=school': 0,
    'amenity=university': 0,
    'railway=subway_entrance': 0,
    'railway=station': 0,
    public_transport: 0,
  };
  const elementTypes = { node: 0, way: 0, relation: 0 };
  for (const el of data.elements) {
    if (el.type in elementTypes) elementTypes[el.type] += 1;
    const tags = el.tags ?? {};
    for (const cat of categorize(tags, el.type)) counts[cat] += 1;
    if (tags.shop === 'convenience') poiBreakdown['shop=convenience'] += 1;
    if (tags.amenity === 'restaurant') poiBreakdown['amenity=restaurant'] += 1;
    if (tags.amenity === 'pharmacy') poiBreakdown['amenity=pharmacy'] += 1;
    if (tags.amenity === 'bank') poiBreakdown['amenity=bank'] += 1;
    if (tags.amenity === 'school') poiBreakdown['amenity=school'] += 1;
    if (tags.amenity === 'university') poiBreakdown['amenity=university'] += 1;
    if (tags.railway === 'subway_entrance') poiBreakdown['railway=subway_entrance'] += 1;
    if (tags.railway === 'station') poiBreakdown['railway=station'] += 1;
    if (tags.public_transport) poiBreakdown.public_transport += 1;
  }

  const raw = {
    attribution: ATTRIBUTION,
    license: LICENSE,
    bbox: BBOX,
    area: opt.area,
    tiles: tiles.length,
    fetchedAt,
    endpoint: usedEndpoint,
    query: QUERY,
    // Overpass 原始中繼資料（版本 / 資料庫時間戳），若有則保留。
    version: data.version ?? null,
    generator: data.generator ?? null,
    osm3s: data.osm3s ?? null,
    elements: data.elements,
  };

  const summary = {
    attribution: ATTRIBUTION,
    license: LICENSE,
    bbox: BBOX,
    fetchedAt,
    endpoint: usedEndpoint,
    failedEndpointsBeforeSuccess: errors,
    totalElements: data.elements.length,
    elementTypes,
    counts,
    countsNote: '分類可重疊（例：學校建築同時計入 buildings 與 pois），故各類加總可能大於 totalElements。',
    poiBreakdown,
    query: QUERY,
  };

  await mkdir(OUT_DIR, { recursive: true });
  // 大範圍的原始資料不放進網站（public/），只放 osm-cache/
  const rawPath = isDefault ? join(OUT_DIR, 'osm-raw.json') : join(ROOT, 'osm-cache', 'osm-raw.json');
  const summaryPath = join(OUT_DIR, 'osm-summary.json');
  await writeFile(rawPath, JSON.stringify(raw), 'utf8');
  await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  console.log(`[fetch-osm] 已寫入 ${rawPath}`);
  console.log(`[fetch-osm] 已寫入 ${summaryPath}`);
  console.log('[fetch-osm] 統計：', JSON.stringify({ totalElements: summary.totalElements, elementTypes, counts, poiBreakdown }, null, 2));
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === resolve(process.argv[1]).toLowerCase();
if (isMain) main().catch((err) => {
  console.error('[fetch-osm] 未預期錯誤：', err);
  process.exitCode = 1;
});
