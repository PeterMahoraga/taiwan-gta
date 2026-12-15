// Street furniture for the island tiles (src/streetFurniture.js): street
// lamps, street trees, sidewalks/kerbs and zebra crossings that follow the
// player outside the hand-built Taipei data area, which has its own props
// (src/city.js). Lengths in metres.
export const STREET_FURNITURE = {
  // streaming radius / pool caps / rebuild trigger per quality tier.
  // spacingScale stretches lamp/tree spacing on lower tiers as well as
  // shrinking the radius, so low quality really draws fewer triangles.
  // Caps are pool sizes only (instanced, so draw calls do not change):
  // raised in r14 because Taipei alleys (service roads, see below) now
  // generate furniture too and the old 760/650 caps truncated the set
  // well inside the radius in dense districts.
  quality: {
    high:   { radius: 470, lamps: 980, trees: 820, rebuildMove: 110, spacingScale: 1 },
    medium: { radius: 380, lamps: 680, trees: 560, rebuildMove: 100, spacingScale: 1.15 },
    low:    { radius: 290, lamps: 420, trees: 330, rebuildMove: 90,  spacingScale: 1.4 },
  },
  // lamps: spacing along the road; bothSides roads get a paired lamp on
  // each kerb, the rest alternate sides. height = pole height, arm = reach
  // over the carriageway, glow = ground light-pool radius at night.
  // service/living_street/pedestrian are the Taipei 巷弄： most alleys are
  // tagged service in OSM, and without entries here a player standing in
  // one had no lamp within ~55 m (r14 下埤頭 screenshot).
  lamp: {
    trunk:       { spacing: 38, bothSides: true,  height: 9,   arm: 2.3, glow: 7.5 },
    primary:     { spacing: 36, bothSides: true,  height: 9,   arm: 2.3, glow: 7.5 },
    secondary:   { spacing: 40, bothSides: true,  height: 8.2, arm: 2.1, glow: 7 },
    tertiary:    { spacing: 44, bothSides: true,  height: 7.4, arm: 1.9, glow: 6.2 },
    residential: { spacing: 48, bothSides: false, height: 6.8, arm: 1.7, glow: 5.6 },
    unclassified:{ spacing: 48, bothSides: false, height: 6.8, arm: 1.7, glow: 5.6 },
    service:     { spacing: 42, bothSides: false, height: 6.2, arm: 1.5, glow: 5.2 },
    living_street:{ spacing: 42, bothSides: false, height: 6.2, arm: 1.5, glow: 5.2 },
    pedestrian:  { spacing: 40, bothSides: false, height: 6.2, arm: 1.5, glow: 5.2 },
    kerbOffset: 0.78,     // pole centre this far outside the carriageway edge
    buildingMargin: 0.8,  // keep this clear of a building outline
    roadMargin: 0.42,     // keep this clear of every carriageway edge
    // (fallback spots step in to kerb+0.42 m when a building front or a
    // parallel service lane kills the usual kerb+0.78 m spot)
    minGap: 8,            // no two lamps closer than this (parallel roads;
    // a paired lamp across a tertiary road is ~9 m away and must pass)
    headEmissive: 2.6,    // night emissiveIntensity of the lamp head
    glowOpacity: 0.52,    // night opacity of the additive ground pool
  },
  // street trees （行道樹）: staggered against the lamps, on the building
  // side of the sidewalk where there is one.
  tree: {
    spacing: { trunk: 26, primary: 24, secondary: 24, tertiary: 28,
      residential: 36, unclassified: 36, service: 48, living_street: 48,
      pedestrian: 36 },
    // residential/unclassified narrower than this: none. Was 6.5, which
    // silently excluded every 1-lane residential street (width 5.5) and
    // all service alleys (3.6) from ever getting a tree.
    minRoadWidth: 3.4,
    buildingMargin: 1.2,
    roadMargin: 0.55,
    minGap: 9,            // tree to tree
    lampGap: 7,           // tree to lamp pole
    maxSlope: 0.55,       // ground gradient above this: no tree
  },
  // sidewalks: width by class, top this far above the carriageway surface
  // (the island road ribbon sits roadLift over ground). Minor roads get a
  // narrow kerbside band too (urban only, checked in the builder), so an
  // alley is not bare pale ground up to the building fronts.
  sidewalk: {
    width: { trunk: 2.5, primary: 3.2, secondary: 2.8, tertiary: 2.4,
      residential: 1.8, unclassified: 1.8, service: 1.3,
      living_street: 1.5, pedestrian: 1.5 },
    step: 5,              // ribbon segment length (corner gaps stay small)
    stepMinor: 7.5,       // minor roads: longer slabs, fewer triangles
    lift: 0.16,           // top above the road surface
    // LINEAR vertex colours, no map: r15 noon wash-out — 0.34 linear
    // is sRGB ~0.62 albedo, near-white under the 2.85 noon sun + ACES.
    // ~0.18 linear is warm mid-grey pavement (SA hand-painted), matching
    // the island roadEdge walk band it sits on.
    topColor: [0.185, 0.175, 0.155],
    kerbColor: [0.10, 0.095, 0.088],
  },
  // airside clearance: lamps/trees/sidewalks keep this far outside a
  // runway/taxiway edge or an apron/helipad outline, so making airport
  // land cover "urban" (landside roads get furniture) never plants a
  // tree beside the runway. Metres beyond the pavement edge.
  airside: { lamp: 10, tree: 16, sidewalk: 2, crossing: 2 },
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
