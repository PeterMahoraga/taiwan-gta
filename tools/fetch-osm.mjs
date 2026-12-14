#!/usr/bin/env node
/**
 * fetch-osm.mjs — 下載北科大周邊 OpenStreetMap 資料（Overpass API）。
 *
 * 範圍（約 1 km × 1 km）：
 *   south=25.0365, west=121.5265, north=25.0515, east=121.5465
 *   （東至復興南路、西至新生南路以西、北至長安東路、南至仁愛路）
 *
 * 抓取內容：
 *   - building 輪廓（building:levels / height / building:height / name）
 *   - highway 道路（lanes / bridge / tunnel / layer / name）
 *   - waterway、natural=water 水域
 *   - 地面：全部 landuse、leisure（公園/綠地/運動場⋯）、amenity=parking、
 *     學校/醫院範圍、area:highway、place=square（給遊戲鋪草地或鋪面用）
 *   - POI：shop=convenience、amenity=school/university、
 *          railway=subway_entrance/station、public_transport
 *
 * 輸出：
 *   public/data/osm-raw.json      Overpass 回傳 elements（out geom，含座標）
 *   public/data/osm-summary.json  各類數量、bbox、抓取時間、授權標示
 *
 * 資料授權：© OpenStreetMap contributors，ODbL 1.0
 *   https://www.openstreetmap.org/copyright
 *
 * 用法：node tools/fetch-osm.mjs
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'data');

const BBOX = { south: 25.0365, west: 121.5265, north: 25.0515, east: 121.5465 };
const BBOX_STR = `${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}`;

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
const QUERY = `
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
out geom;
`.trim();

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

async function fetchFromEndpoint(endpoint) {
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

async function main() {
  const fetchedAt = new Date().toISOString();
  const errors = [];
  let data = null;
  let usedEndpoint = null;

  for (const endpoint of ENDPOINTS) {
    try {
      console.log(`[fetch-osm] 嘗試 ${endpoint} …`);
      data = await fetchFromEndpoint(endpoint);
      usedEndpoint = endpoint;
      console.log(`[fetch-osm] 成功：${data.elements.length} 個 elements`);
      break;
    } catch (err) {
      console.error(`[fetch-osm] 失敗 ${endpoint}：${err.message}`);
      errors.push({ endpoint, error: err.message });
    }
  }

  if (!data) {
    console.error('[fetch-osm] 所有 Overpass endpoint 皆失敗，未寫入任何資料檔。');
    for (const e of errors) console.error(`  - ${e.endpoint}: ${e.error}`);
    process.exitCode = 1;
    return;
  }

  // 分類統計（可重疊）＋ POI 細分。
  const counts = { buildings: 0, roads: 0, water: 0, green: 0, pois: 0 };
  const poiBreakdown = {
    'shop=convenience': 0,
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
  const rawPath = join(OUT_DIR, 'osm-raw.json');
  const summaryPath = join(OUT_DIR, 'osm-summary.json');
  await writeFile(rawPath, JSON.stringify(raw), 'utf8');
  await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  console.log(`[fetch-osm] 已寫入 ${rawPath}`);
  console.log(`[fetch-osm] 已寫入 ${summaryPath}`);
  console.log('[fetch-osm] 統計：', JSON.stringify({ totalElements: summary.totalElements, elementTypes, counts, poiBreakdown }, null, 2));
}

main().catch((err) => {
  console.error('[fetch-osm] 未預期錯誤：', err);
  process.exitCode = 1;
});
