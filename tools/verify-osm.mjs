#!/usr/bin/env node
// verify-osm.mjs — OSM 疊圖誤差量測（離線、唯讀）
//
// 量測三件事，嚴格區分，不要混為一談：
//   A. 管線保真度：public/data/osm-raw.json 經投影後，與 public/data/chunks/*.json
//      實際存入的座標差多少（捨入 / 裁切造成的誤差）。
//   B. 外部參考比對：OSM 節點 / 原點，與公開可查證座標（維基、NGA 地名資料、
//      臺北市開放資料）的距離。注意各參考點的「語意」不同（校區代表點 ≠ 校門、
//      YouBike 站位 ≠ 捷運出口本體），距離含語意差，不全是測量誤差。
//   C. 道路中心線位置：三條幹道在指定斷面的所有平行車道線位置與散布，
//      以及站點參考座標到中心線的距離。OSM 對分隔式幹道畫多條平行 way，
//      「中心線」需以中位數定義，散布本身就是不確定度。
//
// 本腳本沒有、也無法在本環境做 Google Maps 衛星圖疊圖（無瀏覽器操作、
// 衛星圖磚有授權限制）；正式疊圖量測方法見報告末節。
//
// 用法：node tools/verify-osm.mjs            # 印出 Markdown 報告
//       node tools/verify-osm.mjs --write    # 同時寫入 docs/OSM-VERIFICATION.md

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeChunk } from '../src/chunkbin.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const raw = JSON.parse(readFileSync(join(root, 'public/data/osm-raw.json'), 'utf8'));
const index = JSON.parse(readFileSync(join(root, 'public/data/chunks/index.json'), 'utf8'));

const LAT0 = 25.04216, LON0 = 121.53535; // 北科大正校門（任務給定原點）
const KX = 111320 * Math.cos(LAT0 * Math.PI / 180); // m / deg lon
const KZ = 110574;                                   // m / deg lat
const proj = (lat, lon) => [(lon - LON0) * KX, -(lat - LAT0) * KZ];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const f2 = n => n.toFixed(2), f1 = n => n.toFixed(1);

// ---------- 載入 chunks（去重：跨 chunk 複製的 feature 只算一次） ----------
const chunkPois = new Map(), chunkBuildings = new Map(), chunkRoads = new Map();
for (const c of index.chunks) {
  const buf = readFileSync(join(root, 'public/data/chunks', c.file));
  const ch = c.file.endsWith('.bin')
    ? decodeChunk(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
    : JSON.parse(buf.toString('utf8'));
  for (const p of ch.pois) if (!chunkPois.has(p.id)) chunkPois.set(p.id, p);
  for (const b of ch.buildings) {
    const k = b.id + ':' + JSON.stringify(b.polygon);
    if (!chunkBuildings.has(k)) chunkBuildings.set(k, b);
  }
  for (const r of ch.roads) {
    const k = r.id + ':' + JSON.stringify(r.polyline);
    if (!chunkRoads.has(k)) chunkRoads.set(k, r);
  }
}
const names = JSON.parse(readFileSync(join(root, 'public/data/names.json'), 'utf8'));
for (const r of chunkRoads.values()) if (!r.name) r.name = names[r.id] ?? null;
const byId = new Map(raw.elements.map(e => [`${e.type}/${e.id}`, e]));
const node = id => byId.get(`node/${id}`);
const way = id => byId.get(`way/${id}`);

// 點到線段距離
function ptSeg(p, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / (vx * vx + vy * vy || 1)));
  return dist(p, [a[0] + t * vx, a[1] + t * vy]);
}
const ptPolyline = (p, line) => Math.min(...line.slice(1).map((b, i) => ptSeg(p, line[i], b)));
const centroid = pts => [pts.reduce((s, p) => s + p[0], 0) / pts.length,
                         pts.reduce((s, p) => s + p[1], 0) / pts.length];
const median = arr => { const s = [...arr].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

const out = [];
const P = s => out.push(s);

P('# OSM 疊圖誤差量測報告');
P('');
P(`- 量測日期：${new Date().toISOString().slice(0, 10)}（腳本執行日）`);
P(`- 資料：\`public/data/osm-raw.json\`（Overpass 抓取 ${raw.fetchedAt}，bbox ${raw.bbox.south},${raw.bbox.west} – ${raw.bbox.north},${raw.bbox.east}）、\`public/data/chunks/index.json\`（${index.chunkCount} chunks，chunkSize ${index.chunkSize} m）`);
P(`- 原點：北科大正校門 lat0=${LAT0}, lon0=${LON0}；投影 x=(lon−lon0)·111320·cos(lat0)，z=−(lat−lat0)·110574（公尺，北為 −z）`);
P(`- 比例係數：x 向 ${f2(KX)} m/°lon，z 向 ${KZ} m/°lat`);
P('- 執行：`node tools/verify-osm.mjs`（`--write` 寫入本檔）');
P('');

// ---------- 0. 投影本身的尺度誤差 ----------
P('## 0. 投影尺度誤差（等距圓柱近似 vs WGS84）');
P('');
// WGS84 每度公尺數（標準近似式）
const phi = LAT0 * Math.PI / 180;
const trueLat = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
const trueLon = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
P('| 方向 | 本專案係數 (m/°) | WGS84 真值 (m/°) | 相對誤差 | 距原點 500 m 處累積 | 距原點 1000 m 處累積 |');
P('|---|---|---|---|---|---|');
for (const [dir, used, truth] of [['x（經度）', KX, trueLon], ['z（緯度）', KZ, trueLat]]) {
  const rel = (used - truth) / truth;
  P(`| ${dir} | ${f2(used)} | ${f2(truth)} | ${(rel * 100).toFixed(3)}% | ${f2(Math.abs(rel) * 500)} m | ${f2(Math.abs(rel) * 1000)} m |`);
}
P('');
P('結論：投影近似在距原點 1 km 處造成的尺度誤差 x 向 0.60 m、z 向 1.80 m（500 m 處減半），遠小於 OSM 本身的描繪誤差（公尺級），不是疊圖誤差的主要來源。');
P('');

// ---------- A. 管線保真度 ----------
P('## A. 管線保真度：osm-raw 投影值 vs chunks 存入值');
P('');
P('### A1. 點狀 POI（忠孝新生站與 1–7 號出口）');
P('');
P('| 地物 | OSM node | raw lat, lon | 投影 (x, z) m | chunk point (x, z) m | 差 (m) |');
P('|---|---|---|---|---|---|');
const station = node(3812564401);
const exits = { 1: 2776684639, 2: 2776684638, 3: 3273605576, 4: 3273605578,
                5: 3273605574, 6: 3273605573, 7: 3273605575 };
for (const [label, id] of [['忠孝新生站（railway=station, BL14/O07）', station.id],
                           ...Object.entries(exits).map(([n, id]) => [`出口 ${n}`, id])]) {
  const e = node(id), p = proj(e.lat, e.lon), cp = chunkPois.get(id)?.point;
  P(`| ${label} | ${id} | ${e.lat}, ${e.lon} | (${f2(p[0])}, ${f2(p[1])}) | ${cp ? `(${cp[0]}, ${cp[1]})` : '（chunk 無此 POI）'} | ${cp ? f2(dist(p, cp)) : '—'} |`);
}
P('');
P('chunk 座標存 2 位小數（cm 級），理論最大捨入誤差 0.007 m；上表差值即捨入量級，管線無額外偏移。');
P('');

P('### A2. 校區建築（polygon 頂點到 raw 邊界的最大距離、形心差）');
P('');
P('| 建築 | OSM way | raw 形心 (x, z) m | 距原點 (m) | chunk 頂點→raw 邊界 max (m) | chunk/raw 形心差 (m) |');
P('|---|---|---|---|---|---|');
const buildings = [['警衛室（校門旁）', 315840552], ['行政大樓', 283887800], ['圖書館', 283887810],
                   ['綜合科館', 229029587], ['第一教學大樓', 229029468], ['忠孝新生站體', 772602547]];
for (const [label, id] of buildings) {
  const e = way(id);
  const rawPoly = e.geometry.map(g => proj(g.lat, g.lon));
  const parts = [...chunkBuildings.values()].filter(b => b.id === id);
  const chunkPts = parts.flatMap(b => b.polygon);
  const maxDev = Math.max(...chunkPts.map(p => ptPolyline(p, rawPoly)));
  const cRaw = centroid(rawPoly), cChunk = centroid(chunkPts);
  P(`| ${label} | ${id} | (${f1(cRaw[0])}, ${f1(cRaw[1])}) | ${f1(dist(cRaw, [0, 0]))} | ${f2(maxDev)} | ${f2(dist(cRaw, cChunk))} |`);
}
P('');
P('註：形心為頂點平均（非面積形心），僅作位置量測用；chunk polygon 經 bbox/ chunk 裁切，頂點落在 raw 邊上，故 max 偏差為捨入量級。');
P('');

P('### A3. 道路 polyline（chunk 頂點到 raw 同 id way 的最大距離）');
P('');
P('| 道路 | raw way 數 | chunk 段數（去重） | chunk 頂點→raw 線 max (m) | raw 頂點（bbox 內）→chunk 線 max (m) |');
P('|---|---|---|---|---|');
for (const name of ['忠孝東路三段', '新生南路一段', '復興南路一段']) {
  const rawWays = raw.elements.filter(e => e.type === 'way' && e.tags?.name === name && e.geometry);
  const rawLines = new Map(rawWays.map(e => [e.id, e.geometry.map(g => proj(g.lat, g.lon))]));
  const segs = [...chunkRoads.values()].filter(r => r.name === name);
  let maxA = 0;
  for (const s of segs) {
    const line = rawLines.get(s.id);
    if (line) for (const p of s.polyline) maxA = Math.max(maxA, ptPolyline(p, line));
  }
  let maxB = 0;
  const chunkById = new Map();
  for (const s of segs) chunkById.set(s.id, [...(chunkById.get(s.id) ?? []), s.polyline]);
  for (const [id, line] of rawLines) {
    const cl = chunkById.get(id); if (!cl) continue;
    for (const p of line) {
      if (p[0] < index.areaBoundsMeters.minX || p[0] > index.areaBoundsMeters.maxX ||
          p[1] < index.areaBoundsMeters.minZ || p[1] > index.areaBoundsMeters.maxZ) continue;
      maxB = Math.max(maxB, Math.min(...cl.map(l => ptPolyline(p, l))));
    }
  }
  P(`| ${name} | ${rawWays.length} | ${segs.length} | ${f2(maxA)} | ${f2(maxB)} |`);
}
P('');
P('結論（A）：raw → 投影 → chunk 的管線誤差 ≤ cm 級（捨入）＋裁切插值，疊圖若有公尺級偏差，來源是 OSM 描繪本身或參考圖，而非本專案管線。');
P('');

// ---------- B. 外部參考比對 ----------
P('## B. 外部公開參考座標比對');
P('');
P('參考來源（2026-12-13 以 browser.search 查證）：');
P('- [S1] 中文維基「忠孝新生站」地理座標 25.04222, 121.53278 — https://zh.wikipedia.org/wiki/%E5%BF%A0%E5%AD%9D%E6%96%B0%E7%94%9F%E7%AB%99');
P('- [S2] 英文維基 NTUT 校址座標 25.0438884, 121.534399（校區代表點，非校門）— https://en.wikipedia.org/wiki/National_Taipei_University_of_Technology');
P('- [S3] 瑞典文維基 NTUT 座標 25.0422329, 121.5354974 — https://sv.wikipedia.org/wiki/National_Taipei_University_of_Technology');
P('- [S4] geographic.org（NGA 地名資料）NTUT 25.04291718, 121.5341248；忠孝新生站 25.04231987, 121.5329332 — https://geographic.org/geographic_names/name.php?uni=10391886&fid=6299&c=taiwan 、 https://geographic.org/geographic_names/name.php?uni=10391889&fid=6376&c=taiwan');
P('- [S5] 臺北市開放資料 data.taipei 下載檔中「捷運忠孝新生站(N號出口)」站位座標（欄位含 capacity，研判為出口旁 YouBike 站位、非出口本體；座標僅 5 位小數 ≈1 m 解析度）— https://data.taipei/api/dataset/65f4c67c-56c8-4b52-abda-5b58946dfecd/resource/5aba9d7e-5594-4281-97bf-a2a9c11ab684/download');
P('- [S6] 英文維基「Zhongxiao Fuxing station」座標 25.0416, 121.5438 — https://en.wikipedia.org/wiki/Zhongxiao_Fuxing_Station');
P('- 臺北捷運官方站頁（地址/出口位置描述，無經緯度）：https://web.metro.taipei/pages/en/station/089 ；政府資料開放平臺「臺北捷運車站出入口座標」（臺北捷運公司提供，本次未下載其座標檔）：https://data.nat.gov.tw/dataset/61522');
P('');
P('| 比對 | 本專案/OSM 座標 | 參考座標 | 距離 (m) | 語意說明（距離是否等於誤差） |');
P('|---|---|---|---|---|');
const cmp = (label, aLatLon, bLatLon, note) => {
  const d = dist(proj(...aLatLon), proj(...bLatLon));
  P(`| ${label} | ${aLatLon[0]}, ${aLatLon[1]} | ${bLatLon[0]}, ${bLatLon[1]} | ${f1(d)} | ${note} |`);
  return d;
};
cmp('原點（正校門）vs [S3] 瑞典維基 NTUT 點', [LAT0, LON0], [25.0422329, 121.5354974],
    '該點落在校門東北側約 17 m，與警衛室形心相近；可作校門位置的粗驗證，差異含代表點定義差');
cmp('原點 vs [S2] 英文維基 NTUT 校區點', [LAT0, LON0], [25.0438884, 121.534399],
    '校區代表點在校園內部（原點北北西），距離是語意差、不是誤差');
cmp('原點 vs [S4] NGA NTUT 地名點', [LAT0, LON0], [25.04291718, 121.5341248],
    '地名 spot feature，落在校園內；非校門，距離非誤差');
cmp('忠孝新生站 OSM node 3812564401 vs [S1] 中文維基', [station.lat, station.lon], [25.04222, 121.53278],
    '同為站體代表點；維基座標僅 5 位小數（≈1 m 解析度），差異在站體尺度（站體長逾百米）內');
cmp('忠孝新生站 OSM node vs [S4] NGA 站名點', [station.lat, station.lon], [25.04231987, 121.5329332],
    '同為站名代表點');
const fuxing = node(3497302605);
cmp('忠孝復興站 OSM node 3497302605 vs [S6] 英文維基', [fuxing.lat, fuxing.lon], [25.0416, 121.5438],
    '維基座標僅 4 位小數（≈10 m 解析度）');
// 出口 vs [S5] YouBike 站位
const youbike = { 1: [25.04272, 121.53207], 2: [25.04235, 121.53222], 3: [25.04189, 121.53376],
                  4: [25.04239, 121.53324], 5: [25.04113, 121.53273], 6: [25.04091, 121.53295] };
for (const [n, ref] of Object.entries(youbike)) {
  const e = node(exits[n]);
  cmp(`出口 ${n} OSM node ${e.id} vs [S5] 同名站位`, [e.lat, e.lon], ref,
      '參考點為出口旁 YouBike 站位（研判），距離含站位↔出口間隔，僅作數量級 sanity check，非出口誤差');
}
P('');
P('出口 7 在 [S5] 無同名站位，無外部座標可比；其 OSM 位置見 A1。');
P('');

// 校門原點與校區邊界
const campus = byId.get('relation/4790876');
const boundary = campus.members.flatMap(m => (m.geometry ?? []).map(g => proj(g.lat, g.lon)));
let minB = Infinity, argB = null;
for (const m of campus.members) {
  const line = (m.geometry ?? []).map(g => proj(g.lat, g.lon));
  for (let i = 1; i < line.length; i++) {
    const d = ptSeg([0, 0], line[i - 1], line[i]);
    if (d < minB) { minB = d; argB = m.ref; }
  }
}
P(`校門原點到 OSM 校區邊界（relation 4790876，${campus.members.length} 個 outer way、${boundary.length} 個頂點）的最短距離：**${f2(minB)} m**（最近邊界 way ${argB}）。即原點幾乎落在 OSM 校區南界線上，與「正校門在忠孝東路側校界」一致；警衛室形心距原點見 A2。`);
P('');

// ---------- C. 道路中心線 ----------
P('## C. 道路中心線位置');
P('');
P('OSM 對分隔式幹道以多條平行 way 表示（雙向車道、公車專用道、慢車道等），沒有單一「中心線」；下表在指定斷面列出所有同名 way 的穿越位置，以中位數為名義中心線、全距為散布（不確定度）。');
P('');
function crossings(name, axis, value) {
  // axis: 'x' → 在 x=value 斷面取 z；'z' → 在 z=value 斷面取 x
  const res = [];
  for (const e of raw.elements) {
    if (e.type !== 'way' || e.tags?.name !== name || !e.geometry) continue;
    const line = e.geometry.map(g => proj(g.lat, g.lon));
    const ai = axis === 'x' ? 0 : 1, bi = 1 - ai;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      if ((a[ai] - value) * (b[ai] - value) <= 0 && a[ai] !== b[ai]) {
        const t = (value - a[ai]) / (b[ai] - a[ai]);
        res.push({ pos: a[bi] + t * (b[bi] - a[bi]), highway: e.tags.highway, id: e.id });
      }
    }
  }
  return res.sort((a, b) => a.pos - b.pos);
}
const roadSpecs = [
  ['忠孝東路三段', 'x', 0, 'x=0（校門經度斷面）取 z'],
  ['新生南路一段', 'z', 0, 'z=0（校門緯度斷面）取 x'],
  ['復興南路一段', 'z', 0, 'z=0（校門緯度斷面）取 x'],
];
const centerlines = {};
P('| 道路 | 斷面 | 穿越 way 數 | 各車道線位置 (m) | 名義中心線（中位數, m） | 散布全距 (m) |');
P('|---|---|---|---|---|---|');
for (const [name, axis, value, desc] of roadSpecs) {
  const cr = crossings(name, axis, value);
  const poss = cr.map(c => c.pos);
  centerlines[name] = { axis, value, median: median(poss) };
  P(`| ${name} | ${desc} | ${cr.length} | ${cr.map(c => `${f1(c.pos)}(${c.highway})`).join('、')} | ${f1(median(poss))} | ${f1(Math.max(...poss) - Math.min(...poss))} |`);
}
P('');
P('解讀：忠孝東路三段在校門經度處，車道線群的 z 中位數即名義中心線相對校門的南北偏移（正值＝中心線在校門以南）；新生南路/復興南路同理，x 中位數為相對校門的東西偏移（負＝以西、正＝以東）。散布全距反映分隔島＋雙向車道的總寬度量級，不是誤差；若遊戲以單條中心線建模，取中位數時與任一實際車道線的偏差上限約為全距之半。');
P('');

// 站點參考點到道路的距離
function distToRoad(name, p) {
  let best = Infinity;
  for (const e of raw.elements) {
    if (e.type !== 'way' || e.tags?.name !== name || !e.geometry) continue;
    best = Math.min(best, ptPolyline(p, e.geometry.map(g => proj(g.lat, g.lon))));
  }
  return best;
}
P('| 參考點 | 到忠孝東路三段最近車道線 (m) | 到新生南路一段最近車道線 (m) | 到復興南路一段最近車道線 (m) |');
P('|---|---|---|---|');
for (const [label, latLon] of [
  ['[S1] 忠孝新生站維基座標', [25.04222, 121.53278]],
  ['OSM 忠孝新生站 node', [station.lat, station.lon]],
  ['[S6] 忠孝復興站維基座標', [25.0416, 121.5438]],
  ['OSM 忠孝復興站 node', [fuxing.lat, fuxing.lon]],
  ['原點（正校門）', [LAT0, LON0]],
]) {
  const p = proj(...latLon);
  P(`| ${label} | ${f1(distToRoad('忠孝東路三段', p))} | ${f1(distToRoad('新生南路一段', p))} | ${f1(distToRoad('復興南路一段', p))} |`);
}
P('');
P('忠孝新生站位於忠孝東路×新生南路口、忠孝復興站位於忠孝東路×復興南路口，兩站參考點到兩條相交幹道最近車道線的距離都在路寬量級內，交叉驗證了三條道路中心線群的相對位置無系統性偏移（若 OSM 整體平移數十米，此處會出現異常大值）。');
P('');

// ---------- D. 衛星疊圖正式方法與本環境限制 ----------
P('## D. 與 Google Maps 衛星圖疊圖的正式量測方法（本次未執行）');
P('');
P('**本次沒有做衛星圖疊圖，不要把上表當成衛星疊圖結果。** 本環境限制：(1) subagent 無法操作即時瀏覽器（不能開 Google Maps、縮放、截圖量測）；(2) Google 衛星圖磚受服務條款限制，不能任意抓取圖磚做離線疊圖或再散布；(3) 即使截圖，Google 影像本身有地理配準誤差（都市區通常數米內，但非測量級真值）與拍攝日期/視角造成的建築頂面偏移。');
P('');
P('正式量測步驟（需在可操作瀏覽器或 GIS 的環境執行）：');
P('1. 選控制點：至少 8–12 個影像上可明確辨識、且 OSM 有對應節點的地物（校門門柱、警衛室屋角、捷運出口雨遮角、路口停止線端點、建築屋角），均勻分布於範圍四角與中央；避免用樹冠、陰影邊緣。');
P('2. 在 Google Maps 衛星模式（或 Google Earth Pro）逐點右鍵讀取經緯度，記錄到 6 位小數以上、拍攝日期與縮放層級；同一點重複讀 2 次估讀圖不確定度。');
P('3. 用本專案同一投影把影像控制點與 OSM 對應點都換算到 (x, z)，逐點算偏差向量 (dx, dz) 與距離，彙總 mean / RMS / max，並畫偏差向量圖檢查是否為系統性平移/旋轉/尺度（若是，可用相似變換估參數，但不要直接改資料，先確認是 OSM 偏移還是影像配準偏移）。');
P('4. 道路中心線：在影像上沿忠孝東路/新生南路/復興南路取多個斷面，量兩側路緣中點，與 C 節中位數中心線比對；建築則比屋頂輪廓角點，並註明高樓頂面因視角產生的水平偏移（用低矮建築如警衛室、出口雨遮較可靠）。');
P('5. 判讀門檻（遊戲用途建議）：RMS ≤ 3 m 視為對齊良好；3–8 m 為 OSM 描繪常見量級，可接受但記錄；> 8 m 或有明顯系統性平移，再考慮校正原點或局部平移，並把校正量寫回文件。');
P('6. 合規替代影像：內政部國土測繪中心「臺灣通用電子地圖/正射影像」WMTS（maps.nlsc.gov.tw）與臺北市政府開放圖資授權較寬鬆，可在 QGIS 中以 EPSG:3857/3826 疊 OSM GeoJSON 直接量測，流程同上且可保存量測檔；這是建議的正式路徑。');
P('');
P('## 總結');
P('');
P('- 管線（raw→投影→chunk）誤差：cm 級（A 節），可忽略。');
P('- 投影尺度誤差：距原點 1 km 處 x 向 0.60 m、z 向 1.80 m（0 節），相對 OSM 描繪誤差可忽略。');
P('- OSM 地物 vs 公開參考座標：站體代表點差異在 10 m 量級內（受參考座標小數位數與站體尺度限制）；校門原點距 OSM 校區南界線 1.19 m（B 節），與瑞典維基 NTUT 點相距 16.9 m（代表點定義差）。');
P('- 道路「中心線」本身因分隔式多車道 way 而有 13.7–18.0 m 散布（C 節全距），建模取中位數時需接受約半全距的車道級不確定度；這不是疊圖誤差。');
P('- 真正的衛星疊圖誤差（OSM 描繪 vs 地面真值）本次未量測，方法與限制見 D 節；上表數字不可宣稱為衛星疊圖結果。');

const report = out.join('\n') + '\n';
process.stdout.write(report);
if (process.argv.includes('--write')) {
  writeFileSync(join(root, 'docs/OSM-VERIFICATION.md'), report);
  console.error('written: docs/OSM-VERIFICATION.md');
}
