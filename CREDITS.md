# CREDITS

禁止使用任何從 GTA 系列擷取的模型、貼圖、音效。本專案素材如下。

## CC0 素材（官方站點下載，詳見 docs/ASSETS.md）

- Kenney（kenney.nl）— CC0
  - Car Kit、City Kit Commercial、City Kit Roads、City Kit Suburban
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
  遊戲畫面角落亦有標註。資料經 Overpass API 下載，
  腳本 `tools/fetch-osm.mjs`。

## 地形高程

- Copernicus DEM GLO-30（30 m 全球數值地形）
  © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018
  provided under COPERNICUS by the European Union and ESA; all rights reserved.
  依資料集說明「available on a free basis for the general public」使用。
  從 copernicus-dem-30m.s3.amazonaws.com（AWS Open Data）下載臺北周邊 6 塊 1°×1° 圖幅，
  腳本 `tools/fetch-dem.mjs` 移除建物高度後重取樣成 40 m 格網，輸出 `public/data/terrain/dem.bin`。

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

## 缺少素材（未取得，不以方塊冒充）

- Quaternius 角色／車輛／街道：2026-12-13 重試官方連結，Google Drive 配額仍超限，待 24 小時後重試
- Mixamo 骨架動畫：需 Adobe 登入，未取得；目前用程序化動畫替代
- 內政部 20 m DTM 地形：TGOS 下載連結對自動化存取回 403；目前改用 Copernicus GLO-30（見上方「地形高程」）
- 全台灣 OSM（Geofabrik）：2026-12-14 重試，連線中途被切斷，未取得；街道資料仍只有北科大周邊約 2 km × 1.7 km
- 詳見 `docs/ASSETS.md`

## 壓縮工具
- Draco（Google，Apache-2.0）經 @gltf-transform 壓縮 Kenney GLB；
  解碼器檔案在 public/draco/（Three.js 隨附）
