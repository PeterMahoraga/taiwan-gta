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

S2 到 S12 **未完成**。

**S1（汽車物理與追車鏡頭）：程式寫好、物理測試通過，但未截圖，所以還不算驗收完成。**
這裡的瀏覽器下載被執行環境擋住，沒有在瀏覽器裡開過，以下全部只經過 node 物理測試。

| 項目 | 做法 | 測試數字（`npm run test-car`，2026-12-14） |
|---|---|---|
| handling 表 | `src/config/handling.js`：國民轎車、計程車、跑車、警車、廂型車，欄位照 6.1；另有扭力曲線、齒比等引擎欄位。目前只有玩家的國民轎車在用 | — |
| 懸吊 | `src/vehicle/carPhysics.js`：每輪往下打射線，彈簧＋阻尼＋觸底硬限位＋前後防傾桿；Rapier 只負責車身剛體與碰撞 | 靜止時四輪壓縮都在 0.150 m（畫出來的輪子位置）；四輪負載 3416/3416/2708/2708 N，合計 99.9% 車重；5 秒不動只移 1.0 cm |
| 引擎、變速箱 | 扭力曲線（怠速 800、峰值 4,000、紅線 6,500 rpm）、5 檔自動，紅線 90% 升檔、40% 降檔、換檔斷動力 0.15 秒，前驅 | 0-100 km/h **11.60 秒**（目標 10-13）；1→5 檔依序換；70 秒後極速 180.0 km/h |
| 輪胎 | 簡化 Pacejka，縱向與側向分開算再用摩擦圓限制；超過抓地上限後依 tractionLoss 慢慢掉；μ 依地表（柏油 1.0、鋪面 0.85） | — |
| 煞車 | ABS 把滑移率維持在輪胎峰值附近 | 100 km/h 煞停 **39.9 m**（目標 38-45），2.92 秒，橫向偏移 0.00 m |
| 手煞車 | 鎖後輪，後輪側向抓地降到 35% | 60 km/h 全打方向：最大偏航角速度 0.58 rad/s，拉手煞車 1.78 rad/s（3.06 倍）；1.5 秒內轉向 39° 對 105° |
| 載重轉移 | 不另外寫公式，由懸吊力自然產生，F3 顯示每輪負載 | 加速時前輪負載 3427 → 約 2800 N，後輪 2704 → 約 3400 N |
| 轉向 | steer = lock ×（1 − v/(v+25)），0.15 秒平滑 | 60 與 100 km/h 全打方向、100 km/h 蛇行都沒有翻車（車身最大傾斜 5.1°） |
| 倒車、空中、翻正 | 停住後按住 S 0.25 秒進 R 檔，倒車上限 30 km/h；四輪離地可微調姿態；R 翻正 | 3 秒倒退 13.3 m；2 m 高落下四輪著地 |
| 追車鏡頭 | `src/camera/chaseCamera.js`：車速越快拉越遠（近距 6→8.5 m、遠距 7.5→10 m），轉彎延遲甩動，射線 spring arm；C 切換近距／遠距／車頂／第一人稱／電影鏡頭；按住 B 回頭看 | node 模擬：30 m/s 時近距 8.5 m、遠距 10.0 m；轉彎時鏡頭落後車頭約 8-15°。**畫面未看過** |
| F3 | 加上轉速、檔位、轉向角、地表，以及每輪 κ、α、負載、壓縮量 | 未在瀏覽器看過 |

S1 沒做到的：
- 截圖（5 個機位＋S1 專屬截圖）：**未截圖**
- 第 18 節「引擎耐久降到 250 以下會起火並爆炸」：沒做。現在的車況是 0-100%，低於 22% 起火但不會爆炸
- 草地、沙地的 μ：地面資料沒有逐點的地表類型，現在只分「路面」和「鋪面」
- 機車仍用舊的 Rapier 車輛控制器，留到 S2
- 鏡頭震動（撞擊、爆炸）：沒做
- NPC 車流、停放車仍是原本的做法，沒有用新物理
- `npm run test-physics` 測的是舊的 Rapier 車輛控制器（機車還在用），不是玩家車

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
- `SKIP_BUILD=1 npm test`：31 PASS / 0 FAIL（S1 後；含 test-car）
- `npm run smoke`：all PASS。近 LOD 平均每 chunk 15.4 個 draw call，中 LOD 3.1
- `npm run test-drive`（第二輪新增）：all PASS。S1 換成新物理後重跑：一樣 148/150 段開得過，卡住的是同 2 段
- `npm run test-car`（S1 新增）：12 項 all PASS，數字見上表
- 出生點高畫質 draw call **估算**約 386（模型推算，不是實測；請用 F3 面板看實際值）

## 未在瀏覽器驗證、可能出問題的地方

- Kenney 車與路燈的 GLB 用 Draco 壓縮，解碼只在瀏覽器裡跑。失敗時會退回程序模型，console 會有警告。
- 兩張 2k HDRI 共約 13 MB，載入完成前是沒有環境光的畫面。
- 標線靠 polygonOffset 疊在路面上，部分 GPU 可能閃爍。
- 非幹道的機車停車列放在路邊車道上，沒有碰撞體。
- S1 汽車手感、鏡頭 5 種模式、F3 數字、輪子隨懸吊上下：全部沒在瀏覽器看過。物理每幀用固定 1/60 秒，螢幕更新率高於 60 Hz 時遊戲會跑得比較快（這是原本就有的問題）。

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

S1 自己試開：`npm run dev` 後走到車旁按 E 上車。W 油門、S 煞車（停住後按住會倒車）、
A/D 轉向、Space 手煞車、C 換鏡頭、按住 B 回頭看、R 翻正、F3 看轉速檔位與四輪數值。

驗收時請看：建築牆面看得到、沒有浮空；道路與人行道清楚、市區地面不是草地；
玩家車是模型不是方塊；小地圖是真的街道形狀。
