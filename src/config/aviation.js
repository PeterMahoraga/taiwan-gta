// Airport, airliners, helicopter and fighter jet. Lengths in metres, speeds
// in m/s, masses in kg, angles in degrees unless the name says rad.
//
// Runway: Taipei Songshan (RCSS) runway 10/28, threshold positions, length,
// width and heading as published on pilotnav.com (RCSS page, read 2026-12-14):
//   RWY 10 threshold 25.07005 N 121.539622 E, RWY 28 threshold 25.069136 N
//   121.565425 E, 8,547 ft x 197 ft (2,605 m x 60 m), asphalt.
// Everything else at the airport (taxiways, apron, terminal, tower, hangars,
// helipads) is laid out by the game, not taken from the real airport plan.
export const AIRPORT = {
  name: '松山機場',
  rwy10: { lat: 25.07005, lon: 121.539622 },
  rwy28: { lat: 25.069136, lon: 121.565425 },
  width: 60,
  shoulder: 7.5,          // paved shoulder each side
  surfaceY: 0.03,         // paving height above the ground plane
  // s = metres along the runway from the RWY 10 threshold (east), t = metres
  // to its right (south). Parallel taxiway on the south side, apron and
  // terminal south of it; the fighter apron and helipads on the north side.
  taxiOffset: 190,        // taxiway centreline, t
  taxiWidth: 23,
  apron: { from: 700, to: 1900, t0: 200, t1: 355 },
  stands: [840, 960, 1080, 1200, 1320],   // s of the airliner stands (nose toward the terminal)
  standT: 323, laneT: 250,                 // parked centre / apron taxilane, t
  exitS: 1880,            // the arrivals leave the runway here
  military: { from: 150, to: 600, t0: -150, t1: -290, linkS: 375 },
  helipads: [2150, 2250, 2350], helipadT: -130,
  field: { s0: -520, s1: 3130, t0: -430, t1: 470 },   // grass field drawn around it
  // a helipad on the NTUT campus open ground near the start (checked clear of
  // buildings and roads in the OSM data, about 200 m east of the gate)
  cityPad: { x: 212, z: -40 },
};

export const AIRLINER = {
  count: 4,               // airliners in the cycle at once (flying, taxiing or parked)
  glide: 3,               // approach slope, degrees
  approachFrom: 14000,    // m before the threshold where an arriving plane appears
  touchdown: 380,         // m past the threshold
  vApproach: 72, vTaxi: 9, vExit: 16, vRotate: 78, climb: 0.09,
  decel: 2.0, accel: 2.1,
  park: [70, 150],        // s at a stand before leaving
  despawn: 16000,         // m from the airport where a departing plane is removed
};

export const HELI = {
  mass: 2600,
  thrustMax: 1.75,        // x weight at full collective and full rotor speed
  spinUp: 7,              // s to full rotor speed
  climb: 9, sink: 6,      // m/s climb / descent asked by Space / Shift
  collectiveK: 0.09,      // collective per m/s of climb-rate error
  groundEffect: 0.12, groundEffectH: 11,   // extra lift near the ground, fades out by this height
  pitchMax: 24, rollMax: 18, yawRate: 0.85, attitudeK: 3.2,
  backMax: 10,            // m/s: fastest it will fly backwards on S
  cdA: [4.5, 9, 6],       // drag area: side, vertical, forward (m^2)
  rotorR: 5.4,
  skids: [[1.15, -1.32, 1.45], [-1.15, -1.32, 1.45], [1.15, -1.32, -1.25], [-1.15, -1.32, -1.25]],
  hull: [[0, 0, 1.4, 1.0], [0, 0.1, -0.2, 1.05], [0, 0.5, -3.4, 0.5], [0, 0.6, -5.6, 0.45], [0, 1.4, -6.3, 0.6]],
  crashSpeed: 7,          // m/s into the ground or a wall that wrecks it
};

export const JET = {
  mass: 12000,
  thrust: 118000,         // N at full throttle
  wing: 38,             // wing area m^2
  clAlpha: 4.6,           // lift slope per radian
  stall: 15,              // degrees: lift falls off past this
  cd0: 0.022, k: 0.11, gearCd: 0.018, brakeCd: 0.06,
  vCrit: 160, waveK: 3.8e-5, // extra drag past 160 m/s: level top speed about 210 m/s (760 km/h)
  alphaMax: 21,           // most angle of attack the stick asks for
  pitchRate: 1.25, rollRate: 3.4, yawRate: 0.35,
  gear: [[0, -1.95, 4.6], [1.45, -1.95, -0.9], [-1.45, -1.95, -0.9]],  // nose, right main, left main (wheel bottom)
  gearDown: 2.2,          // s to raise or lower the gear
  hull: [[0, 0, 6.5, 0.7], [0, 0, 3, 1.1], [0, 0, -1, 1.2], [0, 0.2, -5, 1.0], [3.6, -0.1, -1.5, 0.5], [-3.6, -0.1, -1.5, 0.5], [0, 2.2, -6.2, 0.5]],
  crashSpeed: 6,
  vRotate: 74,
};
