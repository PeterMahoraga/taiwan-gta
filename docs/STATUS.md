# 狀態（只寫畫面上實際看到的）

更新：2026-12-14（第二輪）

## 畫面上實際看到的

**沒有。這一輪未截圖。**

執行環境無法啟動有 WebGL 的瀏覽器：Playwright 的 Chromium 下載被擋，
可用的遠端瀏覽器也沒有 WebGL。所以下面所有修改都還沒有人在畫面上看過。
舊版本檔列的 M1–M4「完成」同樣只有數字模擬，從沒取得遊戲截圖，已全部作廢。

5 張驗收截圖請照本檔最後一節在 Windows 上自己截。截圖存到 `screenshots/` 之後，
本節才可以改寫成「看到了什麼」。

## 規格書里程碑（docs/SA-STYLE-SPEC.md）

S1 到 S12 全部**未完成**。S1（汽車物理與追車鏡頭）的做法已列出，等確認後才動手。

## 2026-12-14 第二輪：車開不進小街（未截圖，只經物理測試）

| 找到的原因 | 修法 | 怎麼檢查的 |
|---|---|---|
| 地下的捷運站體與地下街（忠孝新生站、東區地下街、忠孝復興站、松江南京站等，OSM 標 layer<0 或 location=underground）被擠成地面方塊，蓋在新生南路、忠孝東路、松江路上 | `tools/build-chunks.mjs` 不再輸出地下建物（3,080 → 3,070 棟） | `npm run test-drive` |
| 建物碰撞用外接矩形，斜的或 L 形建物把旁邊的巷子整段擋住 | 每個 chunk 用合併後的真實建物網格當碰撞體（trimesh） | 道路中心線上有建物碰撞體的比例：修前 7.03%，修後 0.43%（主要道路修前 24.85%，修後 0%） |
| building=roof（鋼架頂棚、加油站頂棚）也被當成實心建物 | 改成柱子撐起的頂板，底下沒有碰撞，車可以開過去 | 同上 |
| Kenney 轎車放大 1.55 倍後寬 2.33 m，3 m 的巷子兩邊都擦到 | 寬度方向縮成 0.8 倍，約 1.86 m | `npm run test-drive`：用真實地圖開 150 段小巷，148 段開得過 |
| 15 cm 人行道緣石 | 原本就爬得上去，沒有改 | 從靜止以步行速度、0°、35°、65° 斜角爬上緣石，三種都 PASS |
| 高速撞牆可能穿過 | 玩家車開啟 CCD | 未另外測 |

開不過的 2 段：一條加油站洗車道、一條服務道路，車在轉角卡住，原因未查。



| 問題 | 修法 | 怎麼檢查的 |
|---|---|---|
| 1. 建築隱形 | `mergeGeometries(list,true)` 每棟一個 group，materialIndex 一路長到上千，牆和屋頂都找不到材質。改用 `src/geomerge.js` 的 `mergeByMaterial(geos,2)`，只留屋頂 0、牆面 1 兩組 | `npm run test-merge`：合併 10 棟後 materialIndex ∈ {0,1}，PASS |
| 2. 假的 MAIN_ROADS | 刪掉寫死的假主幹道。`tools/build-streets.mjs` 從 OSM 產生 `public/data/network.json`（2,143 條路、1,082 個節點、60 段高架），`StreetNetwork` 用 64 m 空間格網查最近的 primary/secondary/tertiary。小地圖、位置欄、騎樓臨街判斷、車流全部改用它 | `npm test` 30 PASS；`npm run smoke` 72 個 chunk 全部建得起來 |
| 3. 草地底板 | 移除整片草地。底板改成水泥鋪面；OSM park/garden/grass 才是草地，campus/plaza/parking/住宅/商業區是鋪面或磚。車道用 clipper 聯集（路口是多邊形），人行道外擴並抬高 15 cm（含碰撞體） | smoke 測試；俯視圖（matplotlib）檢查面朝上、位置對 |
| 4. 程序貼圖 | 路面、鋪面、人行道、草地改用 Poly Haven CC0 PBR（diff/nor_gl/rough）；HDRI 白天 urban_street_01、黃昏 venice_sunset（RGBELoader + PMREMGenerator）；保留時間循環與霧；太陽陰影範圍跟著玩家；建築牆腳頂點色 AO | `npm run build` 成功；執行期未驗證 |
| 5. 方塊車 | 玩家車改用 Kenney Car Kit `sedan.glb`：輪子位置取自 `wheel-*` 節點，四輪轉動、前輪轉向；載入失敗才退回方塊車並在 console 警告 | Node 物理測試用同一組碰撞體與懸吊參數：四輪接地，油門 5 秒到 24.1 m/s |
| 6. FBX/OBJ | 刪除四個 Kenney 包的 `FBX format/`、`OBJ format/`（遊戲只載 GLB，GLB 內嵌貼圖） | build 成功，`src/` 無引用 |
| 道路細節 | 依 OSM 寬度與單行道畫車道線、雙黃線、路緣白線、斑馬線、停止線、機車待轉區；避開路口內部；polygonOffset 防閃爍 | 俯視圖檢查忠孝新生路口；全區 62,416 個標線三角形 |
| 街道家具 | 全部 InstancedMesh：Kenney 彎臂路燈（CC0 GLB）、行道樹、垃圾桶、消防栓、變電箱、紅綠郵筒、公車站牌、機車停車列 | smoke：77.7 km 有人行道的街道上，平均每 100 m 有樹 9.2、路燈 4.1、垃圾桶 2.5、站牌 0.85、機車 14.4（是平均，不保證每一段 100 m 都有站牌） |

## 沒做到的

- **照片立面**：未做。這裡連 polyhaven.com、ambientcg.com、kenney.nl 都被擋（HTTP 403），
  下載不到新的 CC0 立面照片。建築仍是程序產生的 atlas，而且一張貼圖拉滿整棟高度，
  **沒有**做到每 3.2 m 一層重複、窗戶對齊、一樓店面專用貼圖。
- **重抓 OSM**：`tools/fetch-osm.mjs` 已加上 landuse、leisure、amenity=parking、area:highway，
  但 Overpass 也被擋，仍用舊的 `osm-raw.json`，地面分類只限於舊資料裡已有的標籤。
- **Kenney Roads 道具**：只用了彎臂路燈。紅綠燈仍是程序模型。
- **截圖**：見上。
- **推上 GitHub**：這裡的 GitHub 連線沒有寫入權限（push 回 403），commit 用 bundle 交給你推。

## 數字檢查（2026-12-14 實際執行）

- `npm run build`：成功
- `npm run test-merge`：PASS
- `SKIP_BUILD=1 npm test`：30 PASS / 0 FAIL
- `npm run smoke`：all PASS。近 LOD 平均每 chunk 15.4 個 draw call，中 LOD 3.1
- `npm run test-drive`（第二輪新增）：all PASS
- 出生點高畫質 draw call **估算**約 386（模型推算，不是實測；請用 F3 面板看實際值）

## 未在瀏覽器驗證、可能出問題的地方

- Kenney 車與路燈的 GLB 用 Draco 壓縮，解碼只在瀏覽器裡跑。失敗時會退回程序模型，console 會有警告。
- 兩張 2k HDRI 共約 13 MB，載入完成前是沒有環境光的畫面。
- 標線靠 polygonOffset 疊在路面上，部分 GPU 可能閃爍。
- 非幹道的機車停車列放在路邊車道上，沒有碰撞體。

## 5 張驗收截圖：在 Windows 上自己截

在專案資料夾開 PowerShell：

```powershell
npm ci
npm i --no-save playwright
npx playwright install chromium
npm run build
npm run preview
```

preview 開著，另開一個 PowerShell 視窗：

```powershell
npm run screenshots
```

會用 Chromium（`--use-angle=swiftshader --enable-unsafe-swiftshader`）開 preview 頁面，
依序截北科大校門口、忠孝新生路口、新生高架下、華山文創園區、八德路，
每張都先停止遊戲主迴圈、只渲染那一格，存到 `screenshots/`。
重新 build 之後要重開 preview 再截。也可以手動在網址後面加 `?shot=ntut-gate` 等名稱看單一機位。

驗收時請看：建築牆面看得到、沒有浮空；道路與人行道清楚、市區地面不是草地；
玩家車是模型不是方塊；小地圖是真的街道形狀。
