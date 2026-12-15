// POI facilities tuning (src/poiInteriors.js): enterable convenience
// stores, restaurants, pharmacies, banks and gas stations, entrance
// facades / lobby annexes on real hospital / school / temple / station
// buildings, and generic airport terminals. Lengths in metres, money in
// game NT$ (see config/economy.js).
//
// Restaurant / pharmacy / bank (r15): the shipped data has none of these
// POIs — tools/fetch-osm.mjs only queried convenience/school/university/
// station/subway_entrance, island tiles carry no POIs, and re-fetching
// would produce binary chunk changes that cannot be pushed. So these
// three kinds are sited procedurally at runtime on the same hash-cell
// roadside scheme as out-of-Taipei convenience stores (Taipei included,
// spacing keeps them clear of the real convenience stores). fetch-osm /
// build-chunks / chunkbin now know the kinds, so after a future re-fetch
// real OSM restaurant/pharmacy/bank POIs in the chunks are preferred and
// the procedural cells only fill the gaps. Brand names are fictional.
//
// Where the anchors come from (checked 2026-12-15 against public/data):
// - Taipei convenience stores use the OSM POIs already shipped in the city
//   chunks (src/chunkbin.js POI_KINDS; 88 'convenience' in the 72 chunks).
//   city.js never read chunk.pois, so until now they drew nothing.
// - Island tiles carry no POIs at all, but their buildings keep OSM types
//   (hospital / school / temple / train_station ...) and their labels keep
//   368 station names, so facades attach to real footprints island-wide.
// - Airport labels are nearly absent (only 關山飛行場 in map.bin), but the
//   aero layer has runways/aprons and Taoyuan has 第一航廈/第二航廈 station
//   labels, so terminal anchors below are those label / apron-edge points;
//   poiInteriors searches around each anchor for a free landside strip
//   between the apron and the road instead of trusting the point blindly.
//   松山機場 is built by src/airport.js and deliberately not listed here.
// - r15 small airfields （臺南/嘉義/臺東/花蓮/澎湖）: anchors derived the
//   same way from the aero layer (apron/runway/taxiway bboxes in each
//   entry's source) plus the landside road/building strip beside the
//   apron, then verified by the placement search in tools/test-poi.mjs
//   (footprint clear, not inside an apron outline, airside doors reach
//   apron cover, entrance near a road). 嘉義 has no apron polygon at
//   all, only runway + taxiways, so its airside faces the stand taxiways.
// - 金門/馬祖 are NOT placed: they are outside the shipped island data.
//   config/island.js ISLAND.keep only covers Taiwan + Penghu, the tile
//   index starts at x -231424 / z -34816, and the projected 金門
//   (-320352, 67910) / 馬祖南竿 (-159084, -123604) points have no tile
//   (sea). Placing them needs a rebuild of public/data/island with a
//   wider keep box, not an anchor here.

export const POI = {
  // streaming rings around the player (hysteresis: build inside `build`,
  // drop past `drop`), caps keep draw calls bounded wherever the player is
  stream: {
    scanEvery: 0.6,        // s between placement scans (or 45 m moved)
    convenience: { build: 560, drop: 760, cap: 6, spacing: 110 },
    restaurant:  { build: 560, drop: 760, cap: 3, spacing: 95 },
    pharmacy:    { build: 560, drop: 760, cap: 2, spacing: 140 },
    bank:        { build: 620, drop: 840, cap: 2, spacing: 120 },
    gas:         { build: 900, drop: 1200, cap: 3, spacing: 520 },
    facade:      { build: 520, drop: 720, cap: 7, spacing: 130, perKind: 3 },
    terminal:    { build: 1250, drop: 1700 },
  },
  // procedural siting outside the Taipei chunk rect (inside it the real
  // OSM convenience POIs are used instead): one candidate per grid cell,
  // hash decides whether the cell has one, then it snaps beside a road
  cells: {
    convenience: { size: 460, chance: 0.8 },
    restaurant:  { size: 380, chance: 0.85 },
    pharmacy:    { size: 460, chance: 0.85 },
    bank:        { size: 520, chance: 0.9 },
    gas:         { size: 800, chance: 0.75 },
  },
  store: { w: 12.5, d: 9.5, h: 3.7, doorW: 2.0 },
  shop: {
    restaurant: { w: 13, d: 10, h: 3.9, doorW: 2.2 },
    pharmacy:   { w: 11, d: 9, h: 3.7, doorW: 2.0 },
    bank:       { w: 14, d: 10.5, h: 4.4, doorW: 2.4 },
  },
  gas:   { lotW: 30, lotD: 22, canopyW: 20, canopyD: 12, canopyH: 5.4 },
  terminal: { w: 66, d: 27, h: 9.5 },
  // lobby annex depths tried in order; 0 = facade treatment only
  // (canopy + sign + steps + lit doorway) where the street is too tight
  facadeDepths: [9.5, 7.5, 5.5, 0],
  prices: {
    snack: 30, snackHealth: 15,     // convenience counter: food + drink
    meal: 90, mealHealth: 45,       // restaurant counter: a proper meal
    medicine: 60, medicineHealth: 35, // pharmacy counter: medicine / medkit
    bankStep: 500,                  // bank counter deposit / ATM withdrawal per F
    heal: 80,                       // hospital lobby counter
    fuel: 300,                      // gas station pump (flat, game scale)
    repairPerHealth: 3,             // gas station repair, per missing point
    fuelPrice95: '31.2', dieselPrice: '28.6',   // totem board (display)
  },
  brands: {
    convenience: ['全家福便利商店', '統一超商', '萊爾富便利商店', 'OK便利商店'],
    // fictional brands for the r15 shops (no real chain trademarks)
    restaurant: ['阿嬤灶腳餐廳', '港都小館', '山海食堂', '巷口大排檔'],
    pharmacy: ['康安藥局', '安康藥局', '春暉藥局', '仁心藥局'],
    bank: ['寶島商業銀行', '海島銀行', '港都銀行', '中央山脈銀行'],
    gas: ['中油加油站', '台塑加油站', '全國加油站'],
  },
};

// OSM building type -> facade kind. 'transportation' is mostly station /
// terminal sheds; it only becomes a station facade near a station label.
export const FACADE_TYPES = {
  hospital: 'hospital',
  school: 'school', university: 'school', kindergarten: 'school',
  temple: 'temple', church: 'temple',
  train_station: 'station',
};
export const FACADE_LABEL = {
  hospital: '醫院', school: '學校', temple: '廟宇', station: '車站',
};

// Generic terminal placements. x/z = verified anchor (see header), yaw =
// preferred entrance facing (local +z, toward the landside road) used as
// the first search direction; the module may shift/turn it to fit the
// free strip it finds. scale shrinks the module for smaller airfields.
export const AIRPORT_TERMINALS = [
  { id: 'tpe-t1', name: '桃園國際機場', sub: '第一航廈 Terminal 1',
    x: -29988, z: -4167, yaw: 0, scale: 1,
    source: 'island tile station label 第一航廈（在航廈 footprint 內）；周邊 A/B 停機坪與航站南路，模組在錨點周邊搜尋空地' },
  { id: 'tpe-t2', name: '桃園國際機場', sub: '第二航廈 Terminal 2',
    x: -30430, z: -3792, yaw: 0, scale: 1,
    source: 'island tile station label 第二航廈（在航廈 footprint 內）；周邊 C/D 停機坪與航站南路，模組在錨點周邊搜尋空地' },
  { id: 'rmq', name: '臺中國際機場', sub: '清泉崗航廈 Terminal',
    x: -90993, z: 86052, yaw: Math.PI / 2, scale: 0.78,
    source: '清泉崗東側民航停機坪邊緣（aero apron centroid -91243,86052 以東約 250 m 的空地）；入口朝東側道路' },
  { id: 'khh', name: '高雄國際機場', sub: '小港航廈 Terminal',
    x: -119875, z: 273100, yaw: 0, scale: 0.85,
    source: '小港停機坪（機位 3-8 / 貨機停機坪）南側空地，commercial 航廈 footprint 以西；入口朝南側道路' },
  // r15 small airfields: scale shrinks the 66x27 m module to domestic
  // terminal size; anchors are the landside strip beside the apron
  { id: 'tnn', name: '臺南機場', sub: '航廈 Terminal',
    x: -133540, z: 231050, yaw: Math.PI / 2, scale: 0.55,
    source: 'aero 民用停機坪 bbox -133740..-133588, 230781..231429 東側、service 道路 x≈-133497 以西空地；入口朝東側道路、空側朝西停機坪' },
  { id: 'cyi', name: '嘉義機場', sub: '航廈 Terminal',
    x: -114720, z: 174480, yaw: Math.PI / 2, scale: 0.45,
    source: '無 apron polygon：跑道 x≈-115456、東側平行滑行道 x≈-115022 與機位滑行道（z 174430..174584）以東，航廈建築群 x -114854..-114760, z 174154..174313 以南，residential 道路 x≈-114688 以西空地' },
  { id: 'ttt', name: '臺東機場', sub: '豐年航廈 Terminal',
    x: -43480, z: 252920, yaw: 0, scale: 0.55,
    source: 'aero 東側停機坪 bbox -43434..-43106, 252477..252854 與西停機坪南側、館前路等南側道路以北空地；入口朝南、空側朝北停機坪' },
  { id: 'hun', name: '花蓮機場', sub: '航廈 Terminal',
    x: 8560, z: 113230, yaw: Math.PI / 2, scale: 0.5,
    source: 'aero 東側停機坪 bbox 8315..8687, 112447..113088 南緣以南空地，華西路 service 道路以西；入口朝東、空側朝西停機坪南緣' },
  { id: 'mzg', name: '澎湖機場', sub: '航廈 Terminal',
    x: -192050, z: 163620, yaw: Math.PI / 2, scale: 0.6,
    source: 'aero 民用停機坪 bbox -192396..-192174, 163550..163970 東側、航廈 footprint -192266..-192150, 163708..163915 以北，東側 service 道路以西空地；入口朝東、空側朝西停機坪（軍用停機坪在西南，未用）' },
];

// deterministic 0..1 hash of two integers (cell siting must be stable
// across scans and sessions, like the rest of the procedural world)
export function poiHash(a, b){
  let x = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}
