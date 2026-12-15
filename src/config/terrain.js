// Hills around the Taipei basin.
// Primary source: real elevation from Copernicus DEM GLO-30 (tools/fetch-dem.mjs
// writes public/data/terrain/dem.bin; attribution in CREDITS.md).
// PEAKS below is only used (a) by tools/test-terrain.mjs as published summit
// heights to check the DEM against, and (b) as a rough fallback shape when
// dem.bin cannot be loaded. Its positions are approximate.
// r = radius in metres where the fallback bump falls to 1/e.
export const PEAKS = [
  { name: '七星山', lat: 25.1714, lon: 121.5533, h: 1120, r: 4300 },
  { name: '大屯山', lat: 25.1757, lon: 121.5225, h: 1092, r: 4200 },
  { name: '紗帽山', lat: 25.1460, lon: 121.5432, h: 643, r: 2500 },
  { name: '觀音山', lat: 25.1347, lon: 121.4303, h: 616, r: 2400 },
  { name: '九五峰（四獸山）', lat: 25.0283, lon: 121.5889, h: 375, r: 1450 },
  { name: '象山', lat: 25.0273, lon: 121.5764, h: 183, r: 720 },
  { name: '二格山', lat: 24.9706, lon: 121.6200, h: 678, r: 2650 },
];
export const TERRAIN = {
  flatMargin: 600,     // m around the OSM street data kept perfectly flat
  flatBlend: 900,      // m over which hills are allowed to start
  noise: 0.12,         // relative height of the ridge noise
  noiseMax: 60,        // m, cap so big mountains do not get cliffs
  near: { size: 2048, cell: 8, recenter: 256 }, // drawn + physics mesh around the player
  far: { minX: -17000, maxX: 13000, minZ: -19000, maxZ: 12000, cell: 200, scale: 0.1,
    // with the whole island loaded: a square this wide around the player, rebuilt after `recenter` m
    island: { size: 60000, cell: 160 }, recenter: 12000 },
  baseMargin: 10,      // m the city's paving plane (and the hidden terrain under it) reaches past the street data
  hiddenY: -0.5,       // flat terrain is pushed under the city ground
  // real heights from tools/fetch-dem.mjs (Copernicus GLO-30): grid cell,
  // building removal radius (pixels of about 30 m), city floor ramp in metres
  dem: { cell: 40, openRadiusPx: 7, keepAbove: [25, 60], floor0: 15, floor1: 60 },
  // surface detail on the near mesh (Poly Haven grass_ground + mossy_rock, CC0)
  detail: {
    uvScale: 7,          // m per texture repeat
    rockFrom: 0.80, rockTo: 0.62, // normal.y: grass above rockFrom, rock below rockTo
    hue: 0.25,           // 0 = photo brightness only, 1 = full photo colour
    avgG: 0.1220, avgR: 0.1555, // mean linear luminance of the two photos
    normal: 0.9,         // normal map strength
    fade: [450, 1000],   // m: detail fades to plain vertex colour (matches backdrop)
    // painted tree crowns (src/textures.js canopyTexture) where the 3D trees end
    canopy: { from: [520, 800], minH: [8, 20], uvScale: 48, strength: 0.75 },
  },
};

// Ground past the OSM street data (src/city.js buildBase): concrete fades into
// field plots from `start` m outside the data bounds over `blend` m.
// fallow and path are linear RGB (shader literals); color goes through THREE.Color.
export const OUTSKIRTS = {
  start: 250, blend: 400,
  color: 0x587632,
  plot: [60, 35],                 // m, field plot size (x, z)
  fallow: '0.16,0.11,0.06',
  path: '0.19,0.15,0.10', pathW: '0.7',
  landCell: 64,                   // m, cell of the town/field mask from the island land cover
};
