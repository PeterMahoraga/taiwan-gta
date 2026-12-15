// Ambient population (src/ambient.js): traffic, pedestrians and kerbside
// parking that follow the player over the whole island road network, outside
// the hand-built Taipei data area (which keeps its own traffic/NPCs).
// Lengths in metres, speeds in m/s.
export const AMBIENT = {
  // pool sizes per quality tier (low = half, like the Taipei traffic)
  quality: {
    high:   { cars: 32, npcs: 24, parked: 12 },
    medium: { cars: 24, npcs: 18, parked: 9 },
    low:    { cars: 16, npcs: 12, parked: 6 },   // exactly half of high
  },
  indexRadius: 620,     // road graph is built from loaded tiles inside this
  rebuildMove: 150,     // focus movement that triggers a graph rebuild
  spawnMin: 28,         // normal (re)spawn distance band from the focus ...
  spawnMinFill: 22,     // ... relaxed when filling after a teleport
  spawnMax: 165,        // tight band: the street in front of the player must
                        // never be the empty part of the map (r14: the old
                        // 45-250 m band + heading veto left the nearest car
                        // 56 m away in a city screenshot)
  recycle: 260,         // beyond this an entity is recycled near the focus
  // visibility guarantee (urban areas): after a fill, and periodically
  // thereafter, the nearest entity of each kind must be inside these radii;
  // the farthest pooled slot is relocated near the focus if not
  nearCar: 40, nearNpc: 35, nearParked: 50,
  wreckTime: 30,        // burnt traffic car stays this long (as src/traffic.js)
  npcDeadTime: 25,      // dead pedestrian stays at least this long
  // pool vehicle mix (types from src/traffic.js MIX; scooters ~27%, a little
  // under the Taipei share, because each scooter visual costs more meshes)
  // 'bus' sits early in the pool: it is the scheduled service bus (r15,
  // src/life.js stops + ambient bus service), so even the low-quality
  // 16-car target includes it
  carTypes: ['scooter', 'sedan', 'taxi', 'scooter2', 'suv', 'bus', 'scooter',
    'van', 'sedan', 'delivery', 'scooter', 'taxi', 'lux', 'pickup', 'scooter2',
    'sedan', 'truck', 'suv', 'scooter', 'flatbed', 'sport', 'taxi', 'garbage',
    'scooter', 'police', 'hatch', 'sedan', 'scooter2', 'hatch', 'taxi',
    'suv', 'scooter'],
  parkedTypes: ['scooter', 'sedan', 'scooter', 'hatch', 'suv',
    'sedan', 'van', 'taxi', 'scooter', 'pickup', 'scooter2', 'sedan'],
  colors: [0xb8bcc0, 0x2a2e34, 0xe8e8e8, 0x7a1f24, 0x2456a8, 0x3a6a4a, 0x8a8f96, 0x5a4a3a],
  // cruise speed by highway class (link ramps are slowed further)
  speed: { motorway: 23, trunk: 19, primary: 15, secondary: 12.5, tertiary: 10.5,
    residential: 8, unclassified: 8, living_street: 5, service: 4.5, other: 7 },
  // spawn weighting by class (times edge length): main streets carry the
  // traffic, alleys (service) almost none
  carWeight: { motorway: 0.55, trunk: 0.8, primary: 1.6, secondary: 1.4,
    tertiary: 1.1, residential: 0.75, unclassified: 0.6, living_street: 0.25,
    service: 0.08, other: 0.3 },
  npcWeight: { primary: 0.7, secondary: 1.0, tertiary: 1.2, residential: 1.4,
    unclassified: 0.8, living_street: 1.0, service: 0.35, pedestrian: 1.3,
    footway: 1.2, cycleway: 0.5, path: 0.5 },
  parkWeight: { primary: 0.5, secondary: 0.9, tertiary: 1.2, residential: 1.6,
    unclassified: 1.1, living_street: 1.2, service: 0.45 },
  // simple signals at major junctions (no signal data in OSM): same phase
  // timing as the Taipei traffic, poles instanced and capped
  signal: { cycle: [16, 3, 16, 3], maxPoles: 56 },
};
