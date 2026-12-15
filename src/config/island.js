// The whole island (tools/build-island.mjs writes public/data/island/, src/island.js draws it).
// Lengths in metres.
export const ISLAND = {
  tile: 1024, demCell: 32, lcCell: 16, q: 10,
  lon: [119.25, 122.05], lat: [21.85, 25.35],
  // land kept: Taiwan with its near islands, and Penghu
  keep: [ { lon: [119.9, 122.05], lat: [21.85, 25.35] }, { lon: [119.25, 119.8], lat: [23.1, 23.85] } ],
  seaDepth: -6, openSmall: 2, openTown: 7, townCount: 4,
  // rings around the player: tile ground mesh / roads and buildings / forget the tile
  load: { detail: 1500, mid: 2900, unload: 3600 },
  lod: { buildings: 1500, minor: 900, solid: 800 },
  blend: 1500,          // m inside the Taipei DEM rectangle where its heights blend into the island's
  bridgeFill: 0.45,     // own colour added as light on bridges and viaducts (src/fill.js)
};
// untagged 16 m cells become town where at least `count` building outlines
// start within `window` cells (src/islandData.js townCover)
// or where the streets (not paths) inside a (2·streetWindow+1)² cell window add up
// to streetLength metres or more: 三重、板橋 have their streets in OSM but few outlines
export const ISLAND_TOWN = { window: 2, count: 4, streetWindow: 3, streetLength: 400,
  streetTypes: new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street', 'unclassified', 'service']) };
export const LANDCOVER = ['none','sea','water','forest','scrub','farm','grass','park','town','industrial','sand','rock','airport'];
export const RAIL_KINDS = ['rail','hsr','subway','light','narrow'];
export const AERO_KINDS = ['runway','taxiway','apron','aerodrome','helipad'];
export const LABEL_KINDS = ['city','town','suburb','village','station','airport','peak','island','neighbourhood'];

// how it looks
export const ISLAND_LOOK = {
  lcName: LANDCOVER, aeroKinds: AERO_KINDS,
  landColors: {
    sea: 0x2b5068, water: 0x3d6a80, forest: 0x2f4a26, scrub: 0x4f6a35, farm: 0x7d8f45, grass: 0x6f8f45,
    park: 0x5f8a42, town: 0x5c5954, industrial: 0x55514b, sand: 0xc9b98f, rock: 0x7a756b, airport: 0x8e8c86,
  },
  ocean: { size: 7000, y: -0.6 },  // water plane that follows the camera (the far plane is 3 km)
  hiddenY: -0.5,                   // flat ground under the city's own ground
  groundDrop: 0.3,                 // tile ground sits this much under the near terrain mesh
  waterLift: 0.25,                 // lake and river surface above the DEM (which is the water level)
  flyScale: 1.4,                   // detail radius while flying
  budgetMs: 5,                     // build time per frame
  roadLift: 0.14,                  // road surface above the ground mesh
  roadWidth: { motorway: 15, trunk: 13, primary: 11, secondary: 9, tertiary: 7.5, residential: 5.5, unclassified: 5,
    service: 3.6, living_street: 4.5, pedestrian: 4, footway: 1.8, path: 1.4, cycleway: 2, steps: 1.6, other: 4 },
  roadRank: { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, residential: 1, unclassified: 1 },
  pathColor: 0xd2c7b3,
  // painted lines on island roads within ISLAND.lod.minor (none on paths and bridges):
  // a two-way road gets a yellow centre line (double above dbl m wide, dashed
  // below), a one-way road at least lane m wide a dashed white lane line, a
  // road at least edge m wide white edge lines (colours multiply the asphalt texture)
  marks: { minWidth: 6, edge: 8, dbl: 12, lane: 7, line: 0.2, dash: [4, 6],
    white: [2.4, 2.4, 2.4], yellow: [2.4, 1.9, 0.3] },
  ballast: [0.36, 0.33, 0.30], railSteel: [0.55, 0.56, 0.58],
  runway: [0.52, 0.52, 0.53], taxiway: [0.62, 0.62, 0.63], apron: [0.62, 0.61, 0.58],
  defaultHeight: { house: 7, bungalow: 4.5, garage: 3, roof: 4.5, industrial: 10, warehouse: 10, temple: 9, church: 12,
    school: 13, university: 16, hospital: 20, hotel: 24, commercial: 13, retail: 7, office: 30, apartments: 22,
    residential: 11, dormitory: 16, parking: 10, train_station: 12, transportation: 9, guardhouse: 3, service: 4,
    construction: 6, sports_hall: 12, kindergarten: 7, public: 12, government: 15 },
};

// Blocks added where OSM has town land but no building outlines (much of
// 三重、板橋、新莊 ...): src/islandFill.js lines the streets of those blocks
// with plain 公寓 so a built-up district doesn't read as an empty paved lot.
// They are the game's, not OSM data.
export const ISLAND_FILL = {
  cell: 4,                 // raster cell (m)
  kerb: 3.4,               // clear of road edges (room for the sidewalk, src/config/islandStreet.js)
  pathHalf: 1.5,           // footways, paths, steps
  railHalf: 4.5,
  buildingGap: 1.5,        // clear of OSM buildings
  between: 1.0,            // between two added blocks (a narrow 防火巷)
  exactKerb: 3.0,          // exact check: this far past a road's drawn edge (sidewalk 0.3 + 2.6)
  exactGap: 0.6,           // exact check: this far from any outline
  edge: 8,                 // clear of the tile edge (a neighbour's building may cross it)
  maxDepth: 40,            // only this far from a street (m); deeper inside a block stays open
  sizes: [[24, 16], [20, 16], [16, 18], [14, 16], [12, 14], [10, 12], [8, 12], [7, 10]],
  levels: [4, 7], tall: [10, 15], tallShare: 0.12, tallArea: 200,
};
