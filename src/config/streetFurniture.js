// Street furniture for the island tiles (src/streetFurniture.js): street
// lamps, street trees, sidewalks/kerbs and zebra crossings that follow the
// player outside the hand-built Taipei data area, which has its own props
// (src/city.js). Lengths in metres.
export const STREET_FURNITURE = {
  // streaming radius / pool caps / rebuild trigger per quality tier.
  // spacingScale stretches lamp/tree spacing on lower tiers as well as
  // shrinking the radius, so low quality really draws fewer triangles.
  quality: {
    high:   { radius: 470, lamps: 760, trees: 650, rebuildMove: 110, spacingScale: 1 },
    medium: { radius: 380, lamps: 540, trees: 440, rebuildMove: 100, spacingScale: 1.15 },
    low:    { radius: 290, lamps: 330, trees: 250, rebuildMove: 90,  spacingScale: 1.4 },
  },
  // lamps: spacing along the road; bothSides roads get a paired lamp on
  // each kerb, the rest alternate sides. height = pole height, arm = reach
  // over the carriageway, glow = ground light-pool radius at night.
  lamp: {
    trunk:       { spacing: 38, bothSides: true,  height: 9,   arm: 2.3, glow: 7.5 },
    primary:     { spacing: 36, bothSides: true,  height: 9,   arm: 2.3, glow: 7.5 },
    secondary:   { spacing: 40, bothSides: true,  height: 8.2, arm: 2.1, glow: 7 },
    tertiary:    { spacing: 44, bothSides: true,  height: 7.4, arm: 1.9, glow: 6.2 },
    residential: { spacing: 58, bothSides: false, height: 6.8, arm: 1.7, glow: 5.6 },
    unclassified:{ spacing: 58, bothSides: false, height: 6.8, arm: 1.7, glow: 5.6 },
    kerbOffset: 0.78,     // pole centre this far outside the carriageway edge
    buildingMargin: 0.8,  // keep this clear of a building outline
    roadMargin: 0.55,     // keep this clear of every other carriageway edge
    minGap: 8,            // no two lamps closer than this (parallel roads;
    // a paired lamp across a tertiary road is ~9 m away and must pass)
    headEmissive: 2.6,    // night emissiveIntensity of the lamp head
    glowOpacity: 0.52,    // night opacity of the additive ground pool
  },
  // street trees （行道樹）: staggered against the lamps, on the building
  // side of the sidewalk where there is one.
  tree: {
    spacing: { trunk: 26, primary: 24, secondary: 24, tertiary: 26,
      residential: 30, unclassified: 30 },
    minRoadWidth: 6.5,    // residential/unclassified narrower than this: none
    buildingMargin: 1.2,
    roadMargin: 0.55,
    minGap: 9,            // tree to tree
    lampGap: 7,           // tree to lamp pole
    maxSlope: 0.55,       // ground gradient above this: no tree
  },
  // sidewalks on the main roads: width by class, top this far above the
  // carriageway surface (the island road ribbon sits roadLift over ground)
  sidewalk: {
    width: { trunk: 2.5, primary: 3.2, secondary: 2.8, tertiary: 2.4 },
    step: 5,              // ribbon segment length (corner gaps stay small)
    lift: 0.16,           // top above the road surface
    topColor: [0.82, 0.79, 0.72],
    kerbColor: [0.55, 0.53, 0.49],
  },
  // zebra crossings at major junctions (same idea as src/streets.js):
  // band depth along the arm, stripe pitch/width across it, plus a stop
  // line on the approach half.
  crossing: { depth: 3, pitch: 1.0, stripe: 0.5, stopGap: 0.9 },
  colors: {
    pole: 0x4a5058,
    head: 0xfff2cc,
    headEmissive: 0xffd98a,
    glow: [1.0, 0.76, 0.42],       // additive pool centre (rim is black)
    zebra: [0.92, 0.92, 0.9],
    treePit: [0.32, 0.27, 0.21],   // soil square at a tree's base
  },
};
