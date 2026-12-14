# 素材清單與授權（ASSETS）

取得日期：2026-12-13。原則：只用授權清楚的免費素材（CC0），全部從官方站點以 curl 下載；
**未使用任何 GTA 系列擷取素材**，未下載來源不明或授權不明的檔案。
模型包只保留 GLB（Draco 壓縮、內嵌貼圖）與各包內附 `License.txt`。
2026-12-14 刪除了全部 `FBX format/` 與 `OBJ format/` 資料夾（遊戲只載 GLB）；
`public/models/` 現在約 4.8 MB。

## 成功下載

### Kenney（kenney.nl，CC0）

授權依據：各資產頁標示「CC0 licensed」，且每包內附 `License.txt` 寫明
「License: (Creative Commons Zero, CC0) http://creativecommons.org/publicdomain/zero/1.0/」，
可個人／教育／商業使用，標註 Kenney 非強制。下載走官方頁面的
`https://kenney.nl/download-link/<id>` 簽名連結（免登入、免表單）。

| 名稱 | 官方 URL | 授權 | 檔案路徑 | 大小 |
|---|---|---|---|---|
| Car Kit（45 assets，含車輛與零件） | https://kenney.nl/assets/car-kit | CC0 | `public/models/kenney-car-kit/`（GLB 50） | zip 4,814,237 B；解壓後 9,839,561 B |
| City Kit (Commercial)（50 assets，商業建築） | https://kenney.nl/assets/city-kit-commercial | CC0 | `public/models/kenney-city-kit-commercial/`（GLB 41） | zip 4,096,974 B；解壓後 5,896,963 B |
| City Kit (Roads)（90 assets，道路／橋／路燈／號誌等） | https://kenney.nl/assets/city-kit-roads | CC0 | `public/models/kenney-city-kit-roads/`（GLB 95） | zip 2,852,289 B；解壓後 4,459,361 B |
| City Kit (Suburban)（40 assets，住宅建築） | https://kenney.nl/assets/city-kit-suburban | CC0 | `public/models/kenney-city-kit-suburban/`（GLB 40） | zip 3,038,740 B；解壓後 4,572,704 B |

模型位於各包 `Models/GLB format/`，貼圖已內嵌在 GLB 裡
（`Models/GLB format/Textures/colormap.png` 是原包附的同一張色票）。
表中「解壓後」大小是當初含 FBX/OBJ 的數字，現已刪除那兩種格式。

### Poly Haven（polyhaven.com，CC0）

授權依據：https://polyhaven.com/license 標示全部素材 CC0。
經官方 API `https://api.polyhaven.com/files/<id>` 取得 `dl.polyhaven.org` 直連下載。
貼圖取 1k JPG 的 Diffuse／nor_gl／Rough 三張；HDRI 取 2k HDR。

| 名稱 | 官方 URL | 授權 | 檔案路徑 | 大小 |
|---|---|---|---|---|
| Asphalt 02（路面） | https://polyhaven.com/a/asphalt_02 | CC0 | `public/textures/polyhaven/asphalt_02/`（diff/nor_gl/rough 1k jpg） | 2,515,861 B |
| Concrete Pavement（人行道／混凝土鋪面） | https://polyhaven.com/a/concrete_pavement | CC0 | `public/textures/polyhaven/concrete_pavement/`（diff/nor_gl/rough 1k jpg） | 2,586,341 B |
| Brick Wall 001（磚牆） | https://polyhaven.com/a/brick_wall_001 | CC0 | `public/textures/polyhaven/brick_wall_001/`（diffuse/nor_gl/rough 1k jpg） | 1,080,753 B |
| Grass Ground（草地） | https://polyhaven.com/a/grass_ground | CC0 | `public/textures/polyhaven/grass_ground/`（diff/nor_gl/rough 1k jpg） | 2,515,290 B |
| Mossy Rock（山坡岩石，作者 Rob Tuytel） | https://polyhaven.com/a/mossy_rock | CC0 | `public/textures/polyhaven/mossy_rock/`（diff/nor_gl/rough 1k jpg，2026-12-14 經 api.polyhaven.com 取得） | 2,901,083 B |
| Urban Street 01 HDRI（市街環境光） | https://polyhaven.com/a/urban_street_01 | CC0 | `public/textures/polyhaven/hdri/urban_street_01_2k.hdr` | 7,286,632 B |
| Venice Sunset HDRI（夕陽環境光） | https://polyhaven.com/a/venice_sunset | CC0 | `public/textures/polyhaven/hdri/venice_sunset_2k.hdr` | 5,723,224 B |

### ambientCG（ambientcg.com，CC0）

授權依據：https://ambientcg.com/license 標示 Creative Commons CC0 1.0 Universal。
經官方下載端點 `https://ambientcg.com/get?file=Asphalt010_1K-JPG.zip` 下載，
只保留 JPG 貼圖（Color/Displacement/NormalDX/NormalGL/Opacity/Roughness）。

| 名稱 | 官方 URL | 授權 | 檔案路徑 | 大小 |
|---|---|---|---|---|
| Asphalt 010（1K JPG 路面 PBR） | https://ambientcg.com/view?id=Asphalt010 | CC0 | `public/textures/ambientcg/Asphalt010/`（6 張 jpg） | zip 8,410,675 B；解壓後 6,907,768 B |

## 遊戲實際使用中的素材（2026-12-14）

| 素材 | 用在哪裡 | 程式 |
|---|---|---|
| Kenney Car Kit `sedan.glb` | 玩家可駕駛的車（輪子取自 `wheel-*` 節點） | `src/playercar.js` |
| Kenney Car Kit 其他 7 台（taxi、police、suv…） | 路邊停放車 | `src/assets.js` |
| Kenney City Kit (Roads) `light-curved.glb` | 街道彎臂路燈（InstancedMesh） | `src/city.js` |
| Poly Haven asphalt_02、concrete_pavement、grass_ground | 車道、鋪面與人行道、草地的 PBR 貼圖 | `src/pbr.js`、`src/city.js` |
| Poly Haven urban_street_01、venice_sunset HDRI | 白天與黃昏環境光 | `src/main.js` |
| Poly Haven grass_ground、mossy_rock | 山坡近景細節（依坡度混合，世界座標 UV） | `src/terrain.js` |
| Copernicus DEM GLO-30 | 臺北周邊真實山形（`public/data/terrain/dem.bin`，1,165,576 B） | `tools/fetch-dem.mjs`、`src/terrain.js` |

brick_wall_001 已在 `src/pbr.js` 登記但目前沒有材質使用；ambientCG Asphalt010 目前未使用。

## 缺少清單（下載失敗／未取得，未繞過任何限制）

### 2026-12-14：照片立面與新素材全部下載不到

這次要補 12 種以上 CC0 建築立面照片（含一樓店面）與更多 Kenney/Poly Haven 素材，
但本執行環境對 polyhaven.com、dl.polyhaven.org、ambientcg.com、kenney.nl
與 Overpass API 的連線全部被代理回 HTTP 403。未繞過，所以**沒有新增任何素材**，
建築立面仍是程序產生的貼圖。要補的話，請在自己的電腦從 ambientCG
（https://ambientcg.com ，全站 CC0）挑 facade 類素材下載，再告訴我放在哪個資料夾。


### Quaternius（quaternius.com，CC0）— Google Drive 配額超限

三包官方頁面均標示 CC0（連結至 creativecommons.org/publicdomain/zero/1.0），
官方下載按鈕指向公開 Google Drive 資料夾，資料夾可公開列出（免登入），
但實際檔案下載時 Google Drive 回覆「Quota exceeded — Too many users have viewed
or downloaded this file recently… may take up to 24 hours」（擁有者端配額），
連 `License.txt` 也下不下來。未使用鏡像站或任何繞過方式。

| 名稱 | 官方 URL | 失敗原因 | 建議替代 |
|---|---|---|---|
| Cars（Realistic Car Pack：Cop/NormalCar/SportsCar/SUV/Taxi，FBX） | https://quaternius.com/packs/cars.html | Drive 配額超限 | 先用 Kenney Car Kit GLB 車輛；24 小時後重試官方連結 |
| Ultimate Modular Characters（角色 glTF，含 Casual/Suit/Swat/Worker 等） | https://quaternius.com/packs/ultimatemodularcharacters.html | Drive 配額超限 | 自製程序化低多邊形角色（膠囊＋方塊拼裝、程式化走路動畫）；24 小時後重試 |
| Modular Streets（街道／路燈／交通號誌，FBX） | https://quaternius.com/packs/modularstreets.html | Drive 配額超限 | 先用 Kenney City Kit (Roads)；24 小時後重試 |
| Downtown City MegaKit | https://quaternius.com/packs/downtowncitymegakit.html | 官方頁面未找到公開 Drive 直連（未深入嘗試其他管道） | 用 Kenney City Kit (Commercial) 建築拼裝城市街區 |

重試方式（配額恢復後）：開啟上述官方頁面點 Download 進 Drive 資料夾，
只取 `FBX/`（車輛、街道）或 `Individual Characters/glTF/`（角色）子資料夾與 `License.txt`，
放到 `public/models/quaternius-<pack>/`，並回來更新本清單。

### Mixamo（mixamo.com）— 需登入，未嘗試

Mixamo 角色與動畫下載需要 Adobe 帳號登入，依任務規則不登入、不繞過，列入缺少清單。
建議替代：自製程序化角色與程式化動畫（走／跑／駕駛姿勢以骨骼或節點旋轉程序生成），
或待 Quaternius 角色包配額恢復後使用其內建動畫（`Animations.fbx`）。

### 其他未取得（遊戲可能需要，先以程序化模型替代）

- 機車、飛機／戰鬥機：本次官方來源未取得授權清楚的現成模型，
  建議自製程序化低多邊形模型（機身／機翼／旋翼以方塊與圓柱拼裝）。
- 台灣在地元素（招牌、騎樓、廟宇、夜市攤位等）：無現成 CC0 包，
  建議以 Kenney 建築為底、自製程序化招牌與貼圖文字拼裝。

## 備註

- CC0 不要求標註來源，但保留各包 `License.txt` 與本清單以便追溯。

## 重試記錄（2026-12-13 22:50，官方來源、不登入、不繞過配額/限制）

### Quaternius 三包 — 仍失敗（Google Drive 配額超限）

官方頁面（https://quaternius.com/packs/cars.html 、
https://quaternius.com/packs/ultimatemodularcharacters.html 、
https://quaternius.com/packs/modularstreets.html ）均標示 CC0
（https://creativecommons.org/publicdomain/zero/1.0/），Download 指向公開
Google Drive 資料夾（Cars: 1fKlbDry77iY8KlEoxzUxIAZQL_XhzWlA；
Ultimate Modular Characters: 1USAAquX2JJWuA2m6zol0KUkFe3UkZ8zX；
Modular Streets: 1-YvMpLDYBIy-0Ms7ZlFmUpChTbHku8IJ）。
資料夾可公開列出（免登入），但實際下載檔案（含各包 License.txt）時
Google Drive 仍回覆「Quota exceeded — Too many users have viewed or
downloaded this file recently… may take up to 24 hours」。未使用鏡像站、
未繞過配額。`public/models/quaternius-*/` 未建立，無檔案取得。
建議：24 小時後（2026-12-14 晚間後）再以官方連結重試，只保留
glTF/FBX + License.txt。

### 內政部 20m DTM — 官方免費免申請，但 TGOS 直連被 403 擋下

官方取得方式已查證：政府資料開放平臺資料集 35430
「內政部20公尺網格數值地形模型資料」與 178729
「2026年版全台灣20公尺網格數值地形模型DTM資料」，
授權為政府資料開放授權條款-第1版、計費免費、無需申請/登入/付費
（1m 解析度才屬一般公務機密需機關申請，本專案不需要）。
經官方 API（data.gov.tw/api/v2/rest/dataset/35430 與 /178729）
取得資源索引 CSV（opdadm.moi.gov.tw no-auth 端點，下載成功），
其中「分幅_臺北市20MDEM」/「分幅_臺北市20MDEM(2026)」涵蓋
台北大安區範圍（25.0365–25.0515, 121.5265–121.5465），
實際 zip 連結指向 TGOS（www.tgos.tw/MDE/VirtualDir_TC/Product/…）。
以 curl 下載 TGOS 連結（含 TGOS 首頁）一律回 HTTP 403 Forbidden
（134 B），研判為 TGOS 對此執行環境 IP/自動化存取的 WAF 阻擋；
未繞過。DTM 加值應用平台（dtm.moi.gov.tw）亦載明 20m 為開放資料
無須申請，但其 API 說明頁（Swagger）相對路徑失效、無法取得規格，
未探測未公開端點。因此本次未取得 DTM 檔案。
後續取得方式（免申請）：以一般瀏覽器開啟
https://data.gov.tw/dataset/178729 點「分幅_臺北市20MDEM(2026)」
下載 zip，或至 dtm.moi.gov.tw 使用 20m 加值服務查詢大安區範圍；
取得後裁切至上述 bbox 並標註「內政部20公尺網格數值地形模型資料，
政府資料開放授權條款-第1版」。

### Mixamo — 維持缺失

需 Adobe 帳號登入，依規則不嘗試，維持缺少清單狀態。

## 壓縮記錄（2026-12-13 第二輪）
- Draco：226 個 Kenney GLB 以 @gltf-transform + draco3dgltf 壓縮，
  12.9 MB → 4.1 MB；`tools/compress-models.mjs` 可重跑（已壓縮自動略過）。
  執行期解碼器在 `public/draco/`，`src/assets.js` 已接 DRACOLoader。
- KTX2：未做。程序化 CanvasTexture（建築 atlas 等）無法離線編碼，
  本環境無 toktx/basisu 工具；Poly Haven/ambientCG 的 JPG 貼圖維持原格式。
  之後若取得 basisu，可把 public/textures 下 JPG 轉 KTX2 並改用 KTX2Loader。
