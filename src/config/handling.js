// Vehicle handling table (docs/SA-STYLE-SPEC.md 6.1). One entry per car type.
// Field names follow the spec. The extra engine/tyre fields at the bottom of
// each entry are inputs the physics needs that the SA-style table has no
// column for. Every number here is a tuning value, not a measured one.
//
// Units: mass kg, turnMass kg·m² (yaw inertia), dragCoeff = Cd × frontal
// area in m², centreOfMass m (offset from the chassis box centre, car faces
// +z), maxVelocity km/h, engineAcceleration m/s² (nominal first-gear pull,
// sets the peak torque), brakeDeceleration m/s², steeringLock degrees,
// suspensionForce N/m, suspensionDamping N·s/m, suspensionUpper / Lower m
// (wheel travel up / down from the drawn wheel position).

const base = {
  percentSubmerged: 75,
  tractionMultiplier: 1.0,
  tractionLoss: 0.82,       // grip kept once a tyre is fully sliding
  tractionBias: 0.5,        // 0.5 = same grip front and rear
  numberOfGears: 5,
  engineInertia: 0.12,      // s, how fast the rev needle follows
  driveType: 'F',
  engineType: 'P',
  brakeBias: 0.62,          // share of brake torque on the front axle
  abs: true,
  tcs: true,                // traction control: driven wheels kept at the tyre's peak slip (hill starts, wet roads)
  suspensionBias: 0.5,
  antiDive: 0.3,
  seatOffset: 0.25,
  collisionDamageMult: 1.0,
  flags: [],
  // ---- engine / gearbox / tyre inputs not in the SA column list ----
  idleRpm: 800, peakTorqueRpm: 4000, redlineRpm: 6500,
  // torque curve: [rpm, share of peak torque]
  torqueCurve: [[800, 0.62], [2000, 0.84], [4000, 1.0], [5500, 0.97], [6500, 0.9], [6800, 0]],
  gearRatios: [2.9, 2.0, 1.45, 1.13, 0.92],
  reverseRatio: 3.3,
  maxReverseVelocity: 30,   // km/h
  drivetrainEfficiency: 0.85,
  shiftUpAt: 0.9,           // share of redline
  shiftDownAt: 0.4,
  shiftTime: 0.15,          // s with no drive while shifting
  wheelInertia: 1.4,        // kg·m² per wheel
  antiRollBar: 9000,        // N/m per axle
  rollInfluence: 0.55,      // lateral tyre force is applied this far up toward the centre of mass (arcade stability, like SA)
  steerSmoothing: 0.15,     // s to reach the target steering angle
  steerSpeedScale: 25,      // m/s in steer = lock·(1 − v/(v+25))
  handbrakeRearGrip: 0.35,  // rear lateral grip while the handbrake is on
  airControl: 1.6,          // rad/s² of pitch / roll / yaw when all wheels are off the ground
  // simplified Pacejka (B, C, E); D = μ × normal load
  tyreLong: { B: 12, C: 1.5, E: 0.5 },
  tyreLat: { B: 14, C: 1.6, E: 0.4 },
};

export const HANDLING = {
  sedan: { ...base, name: '國民轎車', mass: 1250, turnMass: 2100, dragCoeff: 0.68,
    centreOfMass: { x: 0, y: -0.36, z: 0.12 }, maxVelocity: 180, engineAcceleration: 4.4,
    brakeDeceleration: 11, steeringLock: 32,
    suspensionForce: 26000, suspensionDamping: 2300, suspensionUpper: 0.12, suspensionLower: -0.15,
    monetaryValue: 620000 },
  taxi: { ...base, name: '計程車', mass: 1380, turnMass: 2400, dragCoeff: 0.7,
    centreOfMass: { x: 0, y: -0.34, z: 0.1 }, maxVelocity: 175, engineAcceleration: 6.2,
    brakeDeceleration: 10.5, steeringLock: 32,
    suspensionForce: 28000, suspensionDamping: 2500, suspensionUpper: 0.12, suspensionLower: -0.15,
    monetaryValue: 780000, flags: ['roofSign'] },
  sports: { ...base, name: '跑車', mass: 1420, turnMass: 2300, dragCoeff: 0.58,
    centreOfMass: { x: 0, y: -0.42, z: -0.05 }, maxVelocity: 250, engineAcceleration: 9.5,
    brakeDeceleration: 12, steeringLock: 30, driveType: 'R', numberOfGears: 6,
    gearRatios: [3.1, 2.1, 1.6, 1.25, 1.0, 0.82], peakTorqueRpm: 5000, redlineRpm: 7200,
    torqueCurve: [[800, 0.55], [2500, 0.8], [5000, 1.0], [6500, 0.92], [7200, 0.82], [7500, 0]],
    tractionMultiplier: 1.08, tractionLoss: 0.78, tractionBias: 0.48, brakeBias: 0.58,
    suspensionForce: 36000, suspensionDamping: 3000, suspensionUpper: 0.09, suspensionLower: -0.1,
    antiRollBar: 14000, monetaryValue: 3800000, flags: ['lowRide'] },
  police: { ...base, name: '警車', mass: 1500, turnMass: 2600, dragCoeff: 0.72,
    centreOfMass: { x: 0, y: -0.36, z: 0.08 }, maxVelocity: 200, engineAcceleration: 7.8,
    brakeDeceleration: 11.5, steeringLock: 32, driveType: 'R',
    suspensionForce: 32000, suspensionDamping: 2800, suspensionUpper: 0.12, suspensionLower: -0.14,
    antiRollBar: 12000, collisionDamageMult: 0.7, monetaryValue: 1500000, flags: ['siren'] },
  van: { ...base, name: '廂型車', mass: 1900, turnMass: 3600, dragCoeff: 1.05,
    centreOfMass: { x: 0, y: -0.2, z: 0.05 }, maxVelocity: 145, engineAcceleration: 5.2,
    brakeDeceleration: 9.5, steeringLock: 34, driveType: 'R', engineType: 'D', numberOfGears: 5,
    peakTorqueRpm: 2500, redlineRpm: 4800,
    torqueCurve: [[800, 0.7], [1800, 0.95], [2500, 1.0], [4000, 0.85], [4800, 0.7], [5000, 0]],
    tractionMultiplier: 0.95, suspensionForce: 42000, suspensionDamping: 3600,
    suspensionUpper: 0.14, suspensionLower: -0.16, antiRollBar: 15000, monetaryValue: 900000 },
  // city bus (12 m): heavy, slow, wide turning circle; the box geometry comes
  // from src/vehicle/carPhysics.js longGeom
  bus: { ...base, name: '公車', mass: 11000, turnMass: 70000, dragCoeff: 5.5,
    centreOfMass: { x: 0, y: -0.75, z: 0 }, maxVelocity: 95, engineAcceleration: 2.8,
    brakeDeceleration: 7.5, steeringLock: 40, driveType: 'R', engineType: 'D', numberOfGears: 5,
    idleRpm: 600, peakTorqueRpm: 1400, redlineRpm: 2600,
    torqueCurve: [[600, 0.75], [1000, 0.92], [1400, 1.0], [2000, 0.9], [2600, 0.75], [2800, 0]],
    gearRatios: [4.2, 2.6, 1.7, 1.25, 1.0], wheelInertia: 18, steerSpeedScale: 14,
    tractionMultiplier: 0.95, suspensionForce: 260000, suspensionDamping: 26000,
    suspensionUpper: 0.12, suspensionLower: -0.14, antiRollBar: 180000, rollInfluence: 0.3,
    collisionDamageMult: 0.5, monetaryValue: 7000000 },
};

// Rolling resistance and grip per surface (spec 6.2).
export const SURFACES = {
  asphalt: { mu: 1.0, crr: 0.015 },
  wetAsphalt: { mu: 0.7, crr: 0.015 },
  paving: { mu: 0.85, crr: 0.02 },   // sidewalks, plazas, courtyards
  grass: { mu: 0.55, crr: 0.05 },
  sand: { mu: 0.4, crr: 0.1 },
};
