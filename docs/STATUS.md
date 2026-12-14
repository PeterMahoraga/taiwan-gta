# 里程碑狀態（誠實版）

更新：2026-12-13（第二輪補齊）

## M1 — 完成
- Vite + Three.js，`npm run dev` 本機伺服器（不要用 file://）
- Rapier WASM：角色 KinematicCharacterController（坡度 45°、台階 0.4 m）、
  DynamicRayCastVehicleController 四輪射線懸吊
  （headless 測試 `tools/test-physics.mjs`：四輪接地、5 秒油門 24 m/s、角色被牆擋住 PASS）
- SA 式 timecycle（24 小時每 2 小時一組插值）、距離霧、黃昏偏橘、夜晚偏藍
- HUD：金錢、通緝星、武器切換、地標距離、教學橫幅、小地圖、位置欄、F3 除錯
- 舊玩法移植：金錢、通緝、武器、地標距離、WORLD_SCALE=1/20、HUD

## M2 — 北科大周邊約 1 km × 1 km（本輪補齊）
- OSM 真實資料：建築 3,080、道路 2,308、POI 327，72 個 256 m chunk
- **二進位 chunk（TGC1，`src/chunkbin.js`）**：取代 JSON，chunk 總量 1.9 MB → 0.65 MB；
  名稱另存 `public/data/names.json`
- **串流 LOD**：依玩家位置載入/卸載 chunk（不再只載最近 900 棟）；
  近（<430 m）完整細節＋碰撞體、中（<760 m）立面＋屋頂、
  遠（<1250 m）合併 impostor 方塊；半徑隨畫質設定縮放
- **建築模型庫 20 種 × 4 貼圖變化**：單一 texture atlas（2048×2560）＋夜窗 emissive atlas，
  全部建築共用一個材質；依 OSM 類型/樓層/臨街面選型。
  實測分類覆蓋：20/20 種都被選用（最少停車塔 4 棟、捷運設施 5 棟），
  4 種變化 745/770/752/813 棟均衡
- **台灣騎樓**：臨街（距幹道 <46 m）低樓層騎樓型建築自動生成柱＋二樓樓板＋樑
  （同一合併結構），候選 974 棟（近 LOD 實際生成）；鐵窗/冷氣/雨遮在貼圖＋
  3D 冷氣室外機與雨遮、水塔、女兒牆、頂樓加蓋、直立招牌（12 種招牌 atlas）
- 貼圖髒污/水漬/冷氣滴水痕由程序化 canvas 產生（256px tile）
- OSM 疊圖誤差量測：`tools/verify-osm.mjs` + `docs/OSM-VERIFICATION.md`；
  管線誤差 cm 級，投影尺度誤差 1 km 處 x 0.60 m / z 1.80 m；
  忠孝新生站與公開座標差約 10 m（站體尺度內）。**未做 Google 衛星圖疊圖**
  （環境無瀏覽器操作、圖磚授權），正式方法寫在報告末節

## M3 — 車輛損壞 / NPC / 紅綠燈（本輪實作）
- 車輛損壞 `src/damage.js`：碰撞速度差觸發頂點凹陷（實測 dv=7 m/s 凹陷 0.155 m）、
  保險桿/車門掉落成碎片（重力彈跳靜止）、車況 <55% 冒煙、<22% 起火並持續扣血、
  引擎動力衰減、設定選單付費修車、HUD 顯示車況
- NPC 行人 14 人：人行道行走、偶爾穿越馬路、快車接近時閃避
- 車流 14 輛（含公車/計程車）：幹道右側通行、跟車、禮讓玩家、
  **紅綠燈連動**（EW/NS 兩組燈號相位 16s 綠/3s 黃，車流紅燈停等；
  90 秒模擬驗證紅燈停等與相位切換）

## M4 — 夜晚 / 後製 / 效能（本輪實作）
- 夜晚：窗戶亮燈（emissive atlas）、招牌發光、路燈光暈（Points 一次繪製）、
  玩家車頭燈 SpotLight
- 後製：Bloom + 自訂色彩分級 ShaderPass（飽和/暖色/暗角，依時段調整），設定可關
- **Draco 壓縮**：226 個 Kenney GLB 12.9 MB → 4.1 MB
  （`tools/compress-models.mjs`，解碼器在 `public/draco/`，DRACOLoader 已接）
- KTX2：**未做**——程序化 CanvasTexture 無法離線編碼，環境無 toktx/basisu；
  CC0 JPG 貼圖維持 JPG（記錄於 docs/ASSETS.md）
- 畫質低/中/高真的影響：串流半徑（800/1050/1250 m 遠景）、細節密度、
  陰影開關與解析度、車流繪製數量、後製強制關閉（低）、pixelRatio
- draw calls 設計估算（高畫質出生點）：建築 chunk 每塊 2–6 個 mesh（atlas 共用材質）、
  道具 InstancedMesh 約 14、車流 14×3、停放車合併幾何 4/輛、Kenney 車 8 輛、
  地標/主角/玩家車約 70 → 合計約 250–350，目標 <400。
  **實際數值未在 Windows 實機量測**，請用 F3 面板確認

## 驗證（本輪實際執行）
- `npm run build` 成功（JS 2.74 MB / gzip 948 kB，Rapier WASM 內嵌警告已知）
- `node tools/test-physics.mjs` PASS（四輪接地、24.01 m/s、角色擋牆）
- dev server HTTP：`/`、`/src/main.js`、chunk index、`.bin` chunk、names.json、
  Draco wasm、Kenney GLB 全部 200
- 分類/車流/損壞邏輯以 Node 模擬驗證（數值見上）
- **遊戲截圖未取得**：本環境 headless 瀏覽器被政策擋下，未繞過；
  只有 OSM 資料驗證圖。Windows 截圖步驟見 README

## 缺失清單（未取得，不以方塊冒充）
- Quaternius CC0 三包：2026-12-13 22:50 重試，Google Drive 配額仍超限
- 內政部 20 m DTM：官方免費免申請（data.gov.tw 資料集 178729），
  TGOS 直連被 WAF 擋 403；里程碑區平地，取得方式見 docs/ASSETS.md
- Mixamo 骨架動畫：需 Adobe 登入，未取得；程序化 keyframe 動畫替代
- KTX2 貼圖壓縮未做（原因見上）
- M5 台北市全區未開始

## 第三輪：自我實玩等效檢查與打磨（2026-12-13）
- **npm test 驗收套件**（tools/acceptance.mjs）：30 項逐項 PASS/FAIL，含 build、
  Rapier 物理（角色/汽車/機車）、TGC1 二進位 round-trip 與 72 chunk 解碼、
  建築 20/20 分類×4 變化、車流紅燈 90 秒模擬（紅燈停等 8472 frames）、
  損壞凹陷 0.155 m/掉件/修復、OSM 投影誤差模型（1 km 處 x 0.07 m / z 5.58 m）、
  draw call 估算模型（出生點高畫質 ~346 <400）、HUD 規則、水域不淹城
  （500 陸地點水深 0）、角色動畫、車輛盤點。**30 PASS / 0 FAIL**。
- **角色動畫**：13 種程序化 keyframe 狀態（待機/走/跑/衝刺/跳/落地/游泳/
  上下車/騎機車/瞄準/射擊/中彈/倒地）＋220 ms 混合過渡；主角 2662 三角形，
  8 種 NPC 外型（帽/眼鏡/背包/身高/體型差異）2638–2916 三角形。
  Mixamo 仍缺失（需 Adobe 登入），誠實標示於 character.js 與缺失清單。
- **車輛盤點**（docs/VEHICLES.md，實測產生）：8 種 2016–3656 三角形，
  透明車窗、獨立車輪/方向盤、車門、反射車漆一致性由 npm test 驗證。
  新增細節：胎紋、煞車碟、輪拱、側裙、門把、雨刷、格柵、排氣管；
  機車散熱鰭片、車架、鏈條等。
- **機車可騎乘**：出生點紅色運動機車，Rapier 雙輪射線懸吊（headless 驗證
  雙輪接地、5 秒 6.5 m/s），依轉向×速度傾斜，主角 ride 坐姿。
- **鏡頭**：spring arm Rapier raycast、遮擋物（停放車/NPC）淡化 30% 透明、
  開車依速度拉遠＋延遲 lerp、F3 顯示鏡頭違規計數。
- **水域**：OSM 水域多邊形/中心線渲染＋src/water.js 深度查詢（無全域水平面），
  F3 顯示水深與地表類型；自動檢查陸地不淹。
- **HUD 規則抽出** src/hud.js（地標同行格式、通緝星 20% 透明、教學 15 秒/50 m
  淡出、主角兩行），main 與驗收共用同一份邏輯。
- README 新增 Windows 疑難排解（Node 版本、npm install、port 占用、
  PowerShell 執行原則）與截圖/F3 回報格式。
- 未驗證：遊戲截圖、Windows 實機 FPS/draw calls（需 Peter 實機回報後再調校，
  M5 台北全區未開始）。缺失素材同前：Quaternius、內政部 DTM、Mixamo、KTX2。
