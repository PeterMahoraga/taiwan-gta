// Building facade tuning (docs/SA-STYLE-SPEC.md S6). Metres.
export const FACADE = {
  floorH: 3.2,        // one atlas row = one storey
  bayW: 3.6,          // one window bay; an atlas tile is 3 bays wide
  tileFloors: 6,      // rows per atlas tile (bottom row = ground floor / shop)
  tileBays: 3,
  runAngle: 0.35,     // rad; edges turning less than this share one wall run
  minEdge: 0.05,      // points closer than this are merged
  minArea: 1.0,       // m2; smaller footprints are dropped
};
// Apartment blocks the game adds where OSM has no building outlines
// (tools/build-fill.mjs -> data/chunks/fill.json). Metres.
export const FILL = {
  cell: 2,                  // raster cell
  kerbGap: 1.5,             // clear of carriageways and kerbs
  openGap: 1.0,             // clear of parks, campuses, paths
  buildingGap: 1.2,         // clear of OSM buildings
  between: 1.6,             // between two added blocks
  exactGap: 0.6,            // exact check: this far from any outline
  edgeGap: 18,              // clear of the street-data edge
  roadHalf: { motorway: 12, trunk: 11, primary: 10, secondary: 8, tertiary: 6.5, residential: 4.5,
    unclassified: 4, service: 3, living_street: 3, pedestrian: 3, footway: 1.2, path: 1.2, cycleway: 1.2, steps: 1.2, other: 3 },
  // footprints tried, largest first: [along the street, away from it]
  sizes: [[16, 18], [14, 16], [12, 14], [10, 12], [8, 12], [7, 10], [6, 8]],
  levels: [4, 7],           // most: 4-7 storey 公寓
  tall: [9, 14], tallShare: 0.18, tallArea: 180,
};
