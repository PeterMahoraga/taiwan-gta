# CREDITS

禁止使用任何從 GTA 系列擷取的模型、貼圖、音效。本專案素材如下。

## CC0 素材（官方站點下載，詳見 docs/ASSETS.md）

- Kenney（kenney.nl）— CC0
  - Car Kit、City Kit Commercial、City Kit Roads、City Kit Suburban
  - 路上車流與路邊停車用 Car Kit 的 sedan、taxi、suv、hatchback-sports、van、delivery、truck、police、sedan-sports、suv-luxury、ambulance、firetruck、garbage-truck、truck-flat、delivery-flat
  - 路徑：`public/models/kenney-*/`，每包內附 License.txt
- Poly Haven（polyhaven.com）— CC0
  - 貼圖 asphalt_02、concrete_pavement、brick_wall_001、grass_ground、mossy_rock（Rob Tuytel，山坡岩石）
  - HDRI urban_street_01、venice_sunset
  - 路徑：`public/textures/polyhaven/`
- ambientCG（ambientcg.com）— CC0 1.0
  - Asphalt010 PBR 貼圖，路徑：`public/textures/ambientcg/Asphalt010/`

## 地圖資料

- © OpenStreetMap contributors — ODbL 1.0
  （https://www.openstreetmap.org/copyright）
  遊戲畫面角落亦有標註。
  - 北科大周邊街道：經 Overpass API 下載，腳本 `tools/fetch-osm.mjs`。
  - 全台灣街道、建築、鐵路、水域與捷運路線：Geofabrik 的台灣 OSM 匯出檔
    （taiwan-261213.osm.pbf，由專案擁有者上傳到本 repo 的 Release「osm-data」），
    `tools/osm-pbf.mjs` 讀檔，`tools/build-island.mjs` 產生 `public/data/island/`，
    `tools/build-mrt.mjs` 產生 `public/data/mrt.json`（檔內附 ODbL 標註）。

## 地形高程

- Copernicus DEM GLO-30（30 m 全球數值地形）
  © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018
  provided under COPERNICUS by the European Union and ESA; all rights reserved.
  依資料集說明「available on a free basis for the general public」使用。
  從 copernicus-dem-30m.s3.amazonaws.com（AWS Open Data）下載。
  臺北周邊 6 塊 1°×1° 圖幅：`tools/fetch-dem.mjs` 移除建物高度後重取樣成 40 m 格網，輸出 `public/data/terrain/dem.bin`。
  全台灣：`tools/build-island.mjs` 重取樣成 32 m 格網，存進 `public/data/island/`。

## 自製程序化素材（原創）

- 建築牆面貼圖（20 種台灣建築原型 × 4 變化，單一 atlas＋夜窗 emissive atlas）、
  屋頂、道路、人行道、草地、
  直立招牌、虛構便利商店、遠景樹冠紋理 — `src/textures.js` 以 Canvas 產生
- 樹（行道樹、山林樹、遠景低面數樹）— `src/trees.js` 程序化低多邊形
- 停放機車 — `src/scooter.js` 程序化低多邊形
- 角色（主角 + 8 種 NPC 外型）— `src/character.js` 程序化低多邊形 + keyframe 動畫
- 車輛（機車、轎車、黃計程車、公車、貨車、跑車、警車）— `src/vehicle.js` 程序化建模
- 北科大校門、騎樓便利商店、檳榔攤、廟宇 — `src/city.js` 程序化建模
- 捷運站（出口亭、樓梯、大廳、閘門、月台、月台門、站名與指示牌）— `src/metro.js` 程序化建模，牆面、地磚、天花板、站名牌貼圖以 Canvas 產生；站點、月台、出口位置來自 OSM（ODbL，見上）
- 捷運列車、站間隧道、月台看板 — `src/train.js`、`src/trainline.js` 程序化建模（方塊與頂點色），看板文字以 Canvas 產生；不使用外部模型或貼圖
- 時段色調表（timecycle 概念仿 SA 氛圍，參數為自訂）— `src/timecycle.js`
- 松山機場（跑道、滑行道、停機坪、航廈、塔台、棚廠、跑道燈、標線）— `src/airport.js` 程序化建模；只有 10/28 跑道兩端門檻座標、長度、寬度取自 pilotnav.com 的 RCSS 頁面（2026-12-14 讀取，公開航空資料），其餘配置是遊戲自訂，不是真實機場平面圖
- 民航機、直升機、戰鬥機 — `src/aircraftModels.js` 程序化低多邊形（旋轉體、擠出平面、方塊），不使用外部模型；民航機塗裝與「藍鵲航空 BLUE MAGPIE AIR」是虛構的航空公司，不是任何真實航空公司的標誌
- 飛行物理 — `src/flight.js`（直升機升力 = 集體槳距 × 轉速²、地面效應；戰鬥機 L = ½ρv²SC_L(α)、15° 失速、起落架），參數為自訂
- 全島捷運與輕軌（17 條線的高架橋、車站、地下站入口亭、隧道、列車）— `src/mrt.js`、`src/mrtline.js` 程序化建模（方塊與頂點色），列車車廂沿用 `src/train.js`；路線、站名、高架或地下的分段來自 OSM（ODbL，見上），月台長度、車廂數、發車間隔是遊戲自訂
- 車廂乘客（坐姿與站姿各 4 種配色）— `src/passengers.js` 程序化方塊人
- 槍枝、槍口火光、彈道、火花、彈孔、爆炸、消防栓水柱 — `src/weapons.js`、`src/combat.js`、`src/fx.js` 程序化建模
- 音效（槍聲、拳擊、命中、爆炸、換彈）— `src/sfx.js` 以 Web Audio 即時合成，不使用錄音檔
- 戰鬥機機砲、飛彈 — `src/jetWeapons.js` 程序化
- 街道資料以外的田地（色塊、田埂）— `src/city.js` 底面 shader 程序產生，不是真實地景
- 路上的機車騎士（衣服、安全帽配色）與台北市公車（11.2 m，4 種塗裝、LED 路線牌）— `src/traffic.js` 程序化方塊；公車塗裝是遊戲自訂，不是任何真實客運公司的
- 補上的公寓樓：OSM 沒畫到建築的街區（台北市資料區 3,360 棟，`tools/build-fill.mjs` 產生 `public/data/chunks/fill.json`；全島市區由 `src/islandFill.js` 依街道逐塊產生）。位置和大小是遊戲依街道推算的，不是 OSM 資料，也不是真實建築
- 遠景簡化樓（頂點色方塊）— `src/island.js` 程序產生

## 缺少素材（未取得，不以方塊冒充）

- Quaternius 角色／車輛／街道：2026-12-13 重試官方連結，Google Drive 配額仍超限，待 24 小時後重試
- Mixamo 骨架動畫：需 Adobe 登入，未取得；目前用程序化動畫替代
- 內政部 20 m DTM 地形：TGOS 下載連結對自動化存取回 403；目前改用 Copernicus GLO-30（見上方「地形高程」）
- 詳見 `docs/ASSETS.md`

## 壓縮工具
- Draco（Google，Apache-2.0）經 @gltf-transform 壓縮 Kenney GLB；
  解碼器檔案在 public/draco/（Three.js 隨附）
