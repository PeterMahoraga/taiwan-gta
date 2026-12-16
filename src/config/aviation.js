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
  // passenger terminal: a hollow, walk-in hall (src/airport.js buildTerminal).
  // South face (t1) is the street side with the entrances, north face (t0)
  // opens on the apron; the three entrance/gate pairs line up so a walker can
  // go straight from the plaza through check-in and security to the stands.
  terminal: {
    s0: 760, s1: 1420, t0: 362, t1: 410, h: 17,
    southDoors: [900, 1090, 1280],   // s of the street entrances
    northDoors: [900, 1090, 1280],   // s of the apron (gate) doors
    doorW: 10, gateW: 8, doorH: 4.6, // opening widths / height, m
    ceilingY: 9.2,                   // interior ceiling (the roof stays at h)
    plazaT1: 458,                    // south plaza + taxi/parking strip ends here
  },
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
  hp: 320,                // cannon rounds do 40, a missile 400
  wreckTime: 90,          // s a wreck burns before it is cleared
};

export const HELI = {
  mass: 2600,
  thrustMax: 1.75,        // x weight at full collective and full rotor speed
  spinUp: 4.5,              // s to full rotor speed
  climb: 9, sink: 6,      // m/s climb / descent asked by Space / Shift
  collectiveK: 0.09,      // collective per m/s of climb-rate error
  groundEffect: 0.12, groundEffectH: 11,   // extra lift near the ground, fades out by this height
  pitchMax: 22, rollMax: 18, yawRate: 0.75, attitudeK: 3.2,
  backMax: 10,            // m/s: fastest it will fly backwards on S
  cdA: [4.5, 9, 6],       // drag area: side, vertical, forward (m^2)
  rotorR: 5.4,
  skids: [[1.15, -1.32, 1.45], [-1.15, -1.32, 1.45], [1.15, -1.32, -1.25], [-1.15, -1.32, -1.25]],
  hull: [[0, 0, 1.4, 1.0], [0, 0.1, -0.2, 1.05], [0, 0.5, -3.4, 0.5], [0, 0.6, -5.6, 0.45], [0, 1.4, -6.3, 0.6]],
  crashSpeed: 9,          // m/s into the ground or a wall that wrecks it (r15: forgiving)
};

export const JET = {
  mass: 12000,
  thrust: 118000,         // N at full throttle
  wing: 55,             // wing area m^2 (r15: was 38, rotate speed was 266 km/h)
  clAlpha: 5.2, cl0: 0.35, // lift slope per radian + flap lift (r15)
  stall: 16,              // degrees: lift falls off past this
  cd0: 0.016, k: 0.08, gearCd: 0.018, brakeCd: 0.06,
  vCrit: 160, waveK: 3.8e-5, // extra drag past 160 m/s: level top speed about 210 m/s (760 km/h)
  alphaMax: 19,           // most angle of attack the stick asks for (r15: was 21, deep stall)
  maxBank: 1.25,        // rad: holding A/D banks to here and holds (r15)
  pitchRate: 0.85, rollRate: 2.0, yawRate: 0.5, // r15: was 1.25/3.4, far too twitchy
  gear: [[0, -1.95, 4.6], [1.45, -1.95, -0.9], [-1.45, -1.95, -0.9]],  // nose, right main, left main (wheel bottom)
  gearDown: 2.2,          // s to raise or lower the gear
  hull: [[0, 0, 6.5, 0.7], [0, 0, 3, 1.1], [0, 0, -1, 1.2], [0, 0.2, -5, 1.0], [3.6, -0.1, -1.5, 0.5], [-3.6, -0.1, -1.5, 0.5], [0, 2.2, -6.2, 0.5]],
  crashSpeed: 8.5,       // r15: forgiving touchdown (was 6)
  pushBack: 4.5,         // r17: m/s backwards holding Shift at idle on the ground (reverse taxi)
  vRotate: 52,          // r15: 187 km/h (was 74 m/s = 266 km/h)
};

// The airliner the player can fly (kind 'liner', the AI airliners' model).
// Game numbers in the range of a twin-engine narrow-body, not any one type:
// cl0 is the extra lift of the flaps at take-off and landing.
export const LINER = {
  mass: 62000,
  thrust: 240000,         // N, both engines at full throttle
  wing: 155,
  clAlpha: 5.0, cl0: 1.0,
  stall: 15,
  cd0: 0.02, k: 0.04, gearCd: 0.012, brakeCd: 0.04,
  vCrit: 240, waveK: 2e-5,
  alphaMax: 11,
  maxBank: 0.62,        // rad: airliner bank cap holding A/D (r15)
  pitchRate: 0.45, rollRate: 0.95, yawRate: 0.25,
  groundPitchRate: 0.16,  // rad/s nose up/down on the wheels (about 7 degrees a second)
  groundPitchMax: 9.5,    // degrees: the nose goes no higher while the wheels are on the ground
  // wheel bottoms from the physics centre (the fuselage axis, 3.05 m up): nose, right main, left main
  gear: [[0, -3.05, 15.2], [3.6, -3.05, -0.5], [-3.6, -3.05, -0.5]],   // mains just behind the centre of mass
  gearDown: 8,
  pushBack: 3,            // m/s backwards with Shift at idle on the ground
  // fuselage, rear fuselage, tail, wing tips, engines: the tail touches the
  // runway past about 11 degrees nose up on the wheels
  hull: [[0, 0, 17, 1.8], [0, 0, 8, 2], [0, 0, 0, 2], [0, 0.4, -6, 1.7], [0, 1.0, -13, 1.1], [0, 1.8, -19, 0.7],
    [16.5, 0.1, -6.8, 0.6], [-16.5, 0.1, -6.8, 0.6], [5.8, -1.9, 3.4, 0.9], [-5.8, -1.9, 3.4, 0.9]],
  crashSpeed: 7.5,       // r15: forgiving touchdown (was 5)
  vRotate: 62,          // r15: 223 km/h (was 80 m/s = 288 km/h)
};

// Ching Chuan Kang air base (清泉崗, RCMQ), Taichung. Positions in game metres
// (x east, z south of NTUT), taken from the OpenStreetMap aeroway ways in the
// island tiles (public/data/island/, built by tools/build-island.mjs):
//   runway 18/36, 61 m wide, from (-92355, 84104) to (-92135, 87752);
//   apron 「C 停機坪」 with the lead-in taxilanes of stands 312 to 316
//   (stand end -> taxiway C end, both listed below);
//   apron 「直昇機停機坪」, centre about (-94115, 86784).
// The fighters stand on those stands, 9 m in from the stand end, nose toward
// taxiway C. Heights come from the island ground when the area has loaded.
export const CCK = {
  name: '清泉崗基地',
  runway: { a: { x: -92355, z: 84104 }, b: { x: -92135, z: 87752 }, width: 61 },
  standIn: 9,             // m from the stand end along the lead-in line
  stands: [
    { id: 312, end: [-93339, 86828], taxi: [-93378, 86902] },
    { id: 313, end: [-93376, 86817], taxi: [-93416, 86891] },
    { id: 314, end: [-93414, 86806], taxi: [-93454, 86879] },
    { id: 315, end: [-93454, 86793], taxi: [-93493, 86867] },
    { id: 316, end: [-93491, 86782], taxi: [-93530, 86856] },
  ],
  heli: { x: -94115, z: 86784, yaw: 2.0 },
  // rough box around the runway, aprons and shelters; the HUD names the base inside it
  area: { x0: -94500, x1: -91950, z0: 83950, z1: 87950 },
  spawnNear: 700,         // m: the parked aircraft are set on the ground once the player is this close
};
// the parked fighters at CCK: {x, z, yaw} (yaw: the nose points along +(sin, cos))
export function cckJetPoses(){
  return CCK.stands.map(s => {
    const dx = s.taxi[0] - s.end[0], dz = s.taxi[1] - s.end[1], L = Math.hypot(dx, dz);
    return { x: s.end[0] + dx / L * CCK.standIn, z: s.end[1] + dz / L * CCK.standIn, yaw: Math.atan2(dx, dz), id: s.id };
  });
}
