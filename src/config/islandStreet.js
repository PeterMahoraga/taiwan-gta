// Island streets outside the hand-built city (src/islandNet.js,
// src/islandTraffic.js, sidewalks and crosswalks in src/island.js, pedestrians
// in src/main.js). Distances in metres.
export const ISLAND_STREET = {
  grid: 24,        // cell of the segment grid that finds junctions
  snap: 4,         // a road ending this close to another road joins it there
  merge: 3,        // junction points this close together are one node
  climb: 2.5,      // a bridge joins a road only at about its own height
  // sidewalks: roads at least minWidth wide whose middle is in town or
  // industrial land cover, not motorways, trunks, links or bridges
  sidewalk: { minWidth: 5, width: 2.6, gap: 0.3, lift: 0.13, color: [1, 1, 1],
    trim: 1.6,          // m kept clear past the crossing road's edge at a junction
    curb: [0.32, 0.31, 0.29] },
  // zebra crossings at junctions of 3+ arms on roads at least minWidth wide
  zebra: { minWidth: 7, depth: 3.2, stripe: 0.5, gap: 0.55, color: [2.4, 2.4, 2.4] },
  // pedestrians walk on sidewalk pieces at least this long
  walkMin: 18,
};
