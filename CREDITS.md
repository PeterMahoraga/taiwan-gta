# CREDITS

禁止使用任何從 GTA 系列擷取的模型、貼圖、音效。本專案素材如下。

## CC0 素材（官方站點下載，詳見 docs/ASSETS.md）

- Kenney（kenney.nl）— CC0
  - Car Kit、City Kit Commercial、City Kit Roads、City Kit Suburban
  - 路徑：`public/models/kenney-*/`，每包內附 License.txt
- Poly Haven（polyhaven.com）— CC0
  - 貼圖 asphalt_02、concrete_pavement、brick_wall_001、grass_ground
  - HDRI urban_street_01、venice_sunset
  - 路徑：`public/textures/polyhaven/`
- ambientCG（ambientcg.com）— CC0 1.0
  - Asphalt010 PBR 貼圖，路徑：`public/textures/ambientcg/Asphalt010/`

## 地圖資料

- © OpenStreetMap contributors — ODbL 1.0
  （https://www.openstreetmap.org/copyright）
  遊戲畫面角落亦有標註。資料經 Overpass API 下載，
  腳本 `tools/fetch-osm.mjs`。

## 自製程序化素材（原創）

- 建築牆面貼圖（20 種台灣建築原型 × 4 變化，單一 atlas＋夜窗 emissive atlas）、
  屋頂、道路、人行道、草地、
  直立招牌、虛構便利商店、樹木交叉面片 — `src/textures.js` 以 Canvas 產生
- 角色（主角 + 8 種 NPC 外型）— `src/character.js` 程序化低多邊形 + keyframe 動畫
- 車輛（機車、轎車、黃計程車、公車、貨車、跑車、警車）— `src/vehicle.js` 程序化建模
- 北科大校門、騎樓便利商店、檳榔攤、廟宇 — `src/city.js` 程序化建模
- 時段色調表（timecycle 概念仿 SA 氛圍，參數為自訂）— `src/timecycle.js`

## 缺少素材（未取得，不以方塊冒充）

- Quaternius 角色／車輛／街道：2026-12-13 重試官方連結，Google Drive 配額仍超限，待 24 小時後重試
- Mixamo 骨架動畫：需 Adobe 登入，未取得；目前用程序化動畫替代
- 內政部 20 m DTM 地形：官方免費免申請（政府資料開放授權條款-第1版，data.gov.tw 資料集 35430／178729），但 TGOS 下載連結對自動化存取回 403，需以一般瀏覽器下載臺北市分幅；里程碑區暫為平地
- 詳見 `docs/ASSETS.md`

## 壓縮工具
- Draco（Google，Apache-2.0）經 @gltf-transform 壓縮 Kenney GLB；
  解碼器檔案在 public/draco/（Three.js 隨附）
