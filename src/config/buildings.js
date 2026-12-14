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
