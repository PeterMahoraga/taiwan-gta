// Elevated roads, pedestrian bridges and stairs (src/elevated.js).
// Heights of the decks themselves come from tools/build-streets.mjs
// (layer x 6.5 m for roads, FOOTBRIDGE_H = 5.6 m for overpasses).
export const ELEVATED = {
  road:      { edge: 0.6, girder: 1.4, wallH: 1.05, wallT: 0.25, extend: 1.0, pierEvery: 30, pierMinH: 4, pier: [1.8, 1.4] },
  overpass:  { edge: 0.4, girder: 0.7, wallH: 1.15, wallT: 0.12, extend: 0, pierEvery: 20, pierMinH: 2, pier: [0.7, 0.7] },
  skybridge: { edge: 0.4, girder: 0.8, wallH: 1.15, wallT: 0.15, extend: 0, pierEvery: 20, pierMinH: 2, pier: [0.7, 0.7] },
  low:       { edge: 0.3, girder: 0.3, wallH: 0.9,  wallT: 0.08, extend: 0,   pierEvery: 20, pierMinH: 99, pier: [0.4, 0.4] },
  minColliderH: 0.1,  // m: below this a ramp is still lying on the street, no deck collider or parapet
  joinHeight: 1.0,    // m: stairs: another surface within this height beside a flight or landing = no handrail there
  stepRoad: 0.2,      // m: a road deck edge within this height of the surface beside it is open, no parapet (a car's floor is 0.3 m up)
  stepWalk: 0.35,     // m: the same for pedestrian decks (a walker steps up 0.4 m)
  deckStep: 4,        // m: longest deck segment (so heights can be blended where decks merge)
  mergeHeight: 2.0,   // m: a deck lying on another deck less than this lower/higher takes its height
  mergeStep: 0.8,     // m: largest height change between two deck vertices (4 m apart) while following the other deck
  insideSlack: 0.5,   // m: a deck within this of lying wholly inside another takes its height at any difference up to narrowHeight
  narrowParallel: 0.85, // decks within ~30° of each other whose widths overlap ...
  narrowHeight: 4.5,    // ... at different heights, up to this apart, are narrowed to meet edge to edge
  narrowTaper: 0.15,    // m of width change per m along the deck
  levelGrade: 0.03,     // extra grade (3 %) over which a deck levelled to its neighbour fades back to its own height
  streetClear: 4.6,    // m: a road deck whose underside is lower than this keeps its edge off the streets beside it
  streetGap: 0.3,       // m: ... this far from the street's edge
  minHalfRoad: 1.8, minHalfWalk: 0.8,
  wallStep: 1.0,      // m between parapet / handrail samples
  probe: 0.3,         // m outside the edge where the gap test looks
  stairs: { width: 2.4, minWidth: 1.2, gap: 0.05, rise: 0.165,
    rail: { height: 0.95, bar: 0.06, postEvery: 1.4 } },
};
