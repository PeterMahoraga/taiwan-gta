// Trees (src/trees.js). Sizes in metres. Colours are sRGB hex.
export const TREES = {
  bark: 0x5c4532,
  // instance greens, picked at random per tree
  leafColors: [0x3d6a2a, 0x46722f, 0x335b25, 0x4f7834, 0x2e5223, 0x52702f, 0x3a5f2c],
  // trees on OSM parks (grass) and school grounds (campus), src/city.js
  ground: { parkCell: 11, parkCover: 0.7, campusCell: 15, campusCover: 0.45, clear: 4 },
  street: { seed: 7, trunkR: 0.2, trunkH: 2.6, trunkSides: 7, crownR: 2.1, lumps: 4, detail: 1 },
  hill:   { seed: 11, trunkR: 0.3, trunkH: 2.4, trunkSides: 5, crownR: 3.4, lumps: 3, detail: 1 },
  // the same tree for the far ring: one lump of 20 triangles, no trunk
  hillFar: { seed: 11, trunkR: 0, trunkH: 2.4, trunkSides: 0, crownR: 4.2, lumps: 1, detail: 0 },
  forest: {
    cell: 8.5,         // one candidate tree per cell (m)
    cover: 0.9,        // share of cells that get a tree
    nearRadius: 260,   // m around the terrain mesh centre: full trees
    radius: 850,       // m: low-poly trees out to here, plain canopy colour beyond
    minH: [10, 26],    // m above city level: no trees below the first, full cover above the second (ground below ~10 m is still town grey)
    maxSlope: 1.3,     // no trees on cliffs steeper than about 52 degrees
    scale: [0.8, 1.5],
    // radius x this per graphics quality (main.js applyQuality)
    quality: { low: 0.5, medium: 0.75, high: 1 },
  },
};
