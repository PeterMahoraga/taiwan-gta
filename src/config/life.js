// SA street life (src/life.js + the behaviour/bus-service half in
// src/ambient.js): pedestrian behaviour diversity, bus stops with a real
// stopping service bus, night neon signs and night markets.
// Lengths in metres, times in seconds.
export const LIFE = {
  // pedestrian behaviour mix at spawn (ambient island NPCs). vendor/browse
  // only fill when a night-market stall anchor is near; wait only when a
  // bus stop is near; otherwise the share falls back to phone/walk.
  behavior: {
    shares: { walk: 0.40, phone: 0.17, chat: 0.17, wait: 0.26 },
    // stationary durations [min, max]; wait also ends when its bus dwells,
    // vendor/browse last while the market set is streamed in
    duration: {
      phone: [10, 24], chat: [16, 36], wait: [50, 100],
      vendor: [150, 300], browse: [10, 24],
    },
    walkBetween: [7, 18],    // walking spell before a chance to stop again
    stopChance: 0.6,         // ... and the chance that spell ends in a stop
  },
  bus: {
    // one pooled ambient car is the service bus (the 'bus' slot, kept early
    // in AMBIENT.carTypes so low quality still runs it). It stops at every
    // generated stop it passes; if the player waits at a stop it routes
    // there over the road graph.
    stopSpacing: 230,        // along a major road, per direction
    stopRadius: 430,         // stops generated inside this of the focus
    dwell: 7,                // seconds doors-open at a stop
    dwellPlayer: 10,         // longer when the player boards/alights
    doorTime: 0.8,           // door slide time
    approach: 85,            // braking distance to a stop ahead
    waitersPerStop: 3,       // NPC anchors under one shelter
    quality: {
      high:   { stops: 16, neon: 110, stalls: 28 },
      medium: { stops: 12, neon: 76,  stalls: 22 },
      low:    { stops: 8,  neon: 44,  stalls: 14 },
    },
  },
  neon: {
    radius: 340,             // signs generated inside this of the focus
    step: 26,                // candidate pitch along a commercial street
    // hash density by highway class (share of candidates that get a sign)
    density: { primary: 0.8, secondary: 0.65, tertiary: 0.5, residential: 0.34 },
    palette: [0xff2e88, 0x22d8ff, 0xffb020, 0x3aff7a, 0xb46bff, 0xff4a3a,
      0xffe93a, 0x2e7bff],
  },
  market: {
    radius: 320,             // market set builds inside this of its centre
    stallPitch: 3.4,
    rowLength: 96,           // stall row length along the market street
    crowdBoost: 1.45,        // ambient NPC target multiplier at night
    // Real night markets, coordinates checked 2026-12-15 against the
    // Tourism Administration (交通部觀光署) listings:
    //   士林夜市 25.086887/121.52536 (大東路/大南路/文林路/基河路)
    //   逢甲夜市 24.175736/120.64539 (文華路)
    //   六合夜市 22.632075/120.29915 (六合二路與中山一路口)
    // Only verified sites are listed; more can be added the same way.
    sites: [
      { name: '士林夜市', lat: 25.086887, lon: 121.52536 },
      { name: '逢甲夜市', lat: 24.175736, lon: 120.64539 },
      { name: '六合夜市', lat: 22.632075, lon: 120.29915 },
    ],
  },
  rebuildMove: 90,           // focus movement that rebuilds stops/neon/market
};
