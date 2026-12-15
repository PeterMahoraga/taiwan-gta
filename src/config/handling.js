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
  // r15 steering feel (Peter: 「車輛有點難控制方向」): quicker turn-in,
  // much faster self-centring on release, and the lock shrinks harder with
  // speed -- 36° at parking pace, ~13° at 60 km/h, ~9° at 100 km/h
  // (was 32°/20°/16°: twitchy at speed, vague coming back to centre)
  steerSmoothing: 0.09,     // s time constant turning in
  steerReturn: 0.055,       // s time constant back toward centre
  steerSpeedScale: 12,      // m/s in steer = lock·(1 − v/(v+12))
  yawDamp: 0.7,             // 1/s yaw-rate damping at speed (not handbrake)
  handbrakeRearGrip: 0.35,  // rear lateral grip while the handbrake is on
  airControl: 1.6,          // rad/s² of pitch / roll / yaw when all wheels are off the ground
  // simplified Pacejka (B, C, E); D = μ × normal load
  tyreLong: { B: 12, C: 1.5, E: 0.5 },
  tyreLat: { B: 14, C: 1.6, E: 0.4 },
};

export const HANDLING = {
  sedan: { ...base, name: '國民轎車', mass: 1250, turnMass: 2100, dragCoeff: 0.68,
    centreOfMass: { x: 0, y: -0.36, z: 0.12 }, maxVelocity: 180, engineAcceleration: 4.4,
    brakeDeceleration: 11, steeringLock: 38, tractionMultiplier: 1.04,
    suspensionForce: 26000, suspensionDamping: 2300, suspensionUpper: 0.12, suspensionLower: -0.15,
    monetaryValue: 620000 },
  taxi: { ...base, name: '計程車', mass: 1380, turnMass: 2400, dragCoeff: 0.7,
    centreOfMass: { x: 0, y: -0.34, z: 0.1 }, maxVelocity: 175, engineAcceleration: 6.2,
    brakeDeceleration: 10.5, steeringLock: 36,
    suspensionForce: 28000, suspensionDamping: 2500, suspensionUpper: 0.12, suspensionLower: -0.15,
    monetaryValue: 780000, flags: ['roofSign'] },
  sports: { ...base, name: '跑車', mass: 1420, turnMass: 2300, dragCoeff: 0.58,
    centreOfMass: { x: 0, y: -0.42, z: -0.05 }, maxVelocity: 250, engineAcceleration: 9.5,
    brakeDeceleration: 12, steeringLock: 33, steerSpeedScale: 18, driveType: 'R', numberOfGears: 6,
    gearRatios: [3.1, 2.1, 1.6, 1.25, 1.0, 0.82], peakTorqueRpm: 5000, redlineRpm: 7200,
    torqueCurve: [[800, 0.55], [2500, 0.8], [5000, 1.0], [6500, 0.92], [7200, 0.82], [7500, 0]],
    tractionMultiplier: 1.08, tractionLoss: 0.78, tractionBias: 0.48, brakeBias: 0.58,
    suspensionForce: 36000, suspensionDamping: 3000, suspensionUpper: 0.09, suspensionLower: -0.1,
    antiRollBar: 14000, monetaryValue: 3800000, flags: ['lowRide'] },
  police: { ...base, name: '警車', mass: 1500, turnMass: 2600, dragCoeff: 0.72,
    centreOfMass: { x: 0, y: -0.36, z: 0.08 }, maxVelocity: 200, engineAcceleration: 7.8,
    brakeDeceleration: 11.5, steeringLock: 36, driveType: 'R',
    suspensionForce: 32000, suspensionDamping: 2800, suspensionUpper: 0.12, suspensionLower: -0.14,
    antiRollBar: 12000, collisionDamageMult: 0.7, monetaryValue: 1500000, flags: ['siren'] },
  van: { ...base, name: '廂型車', mass: 1900, turnMass: 3600, dragCoeff: 1.05,
    centreOfMass: { x: 0, y: -0.2, z: 0.05 }, maxVelocity: 145, engineAcceleration: 5.2,
    brakeDeceleration: 9.5, steeringLock: 36, driveType: 'R', engineType: 'D', numberOfGears: 5,
    peakTorqueRpm: 2500, redlineRpm: 4800,
    torqueCurve: [[800, 0.7], [1800, 0.95], [2500, 1.0], [4000, 0.85], [4800, 0.7], [5000, 0]],
    tractionMultiplier: 0.95, suspensionForce: 42000, suspensionDamping: 3600,
    suspensionUpper: 0.14, suspensionLower: -0.16, antiRollBar: 15000, monetaryValue: 900000 },
  bus: { ...base, name: '公車', mass: 9500, turnMass: 62000, dragCoeff: 2.6,
    centreOfMass: { x: 0, y: -0.55, z: 0 }, maxVelocity: 105, engineAcceleration: 2.6,
    brakeDeceleration: 7.5, steeringLock: 28, driveType: 'R', engineType: 'D', numberOfGears: 5,
    peakTorqueRpm: 1600, redlineRpm: 2600, idleRpm: 600,
    torqueCurve: [[600, 0.8], [1200, 1.0], [1800, 0.95], [2400, 0.85], [2700, 0]],
    gearRatios: [3.4, 2.2, 1.5, 1.08, 0.82], reverseRatio: 3.6, maxReverseVelocity: 18,
    tractionMultiplier: 0.92, suspensionForce: 150000, suspensionDamping: 14000,
    suspensionUpper: 0.16, suspensionLower: -0.18, antiRollBar: 60000,
    wheelInertia: 6, steerSpeedScale: 12, monetaryValue: 4500000 },
};

// Rideable scooter (src/vehicle/scooterPhysics.js, r15). Angles rad,
// speeds m/s, forces N (brake) or m/s² (accel, scaled by mass there).
export const SCOOTER = {
  density: 150,             // ~143 kg with rider feel (was 90: too light, wheelied)
  wheelZ: 0.72,             // wheelbase 1.44 m
  wheelRadius: 0.32, suspensionRest: 0.3,
  suspensionStiffness: 30, suspensionCompression: 2.4,
  suspensionRelaxation: 3.2, maxSuspensionTravel: 0.26,
  frictionSlipFront: 3.4, frictionSlipRear: 3.2, sideFrictionStiffness: 1.5,
  linearDamping: 0.05, angularDamping: 0.35,
  lockLow: 0.62,            // 35° at walking pace: U-turns in a lane
  lockHigh: 0.035,           // ~3° floor at top speed
  lockSpeed: 5,             // m/s exponential falloff scale             // m/s scale of the lock falloff
  steerRate: 3.4,           // rad/s turn-in
  steerReturnRate: 4.6,     // rad/s back to centre on release
  accel: 5.8,               // m/s² launch, tapering to topSpeed
  topSpeed: 27,             // 97 km/h
  reverseAccel: 2.2, reverseSpeed: 4,
  brakeForce: 11,           // Rapier wheel brake impulse scale
  coastBrake: 6, holdBrake: 14,
  yawDamp: 0.55,            // yaw wobble damping when not steering
  leanMax: 0.62,            // 35° visual lean cap
};

// Rolling resistance and grip per surface (spec 6.2).
export const SURFACES = {
  asphalt: { mu: 1.0, crr: 0.015 },
  wetAsphalt: { mu: 0.7, crr: 0.015 },
  paving: { mu: 0.85, crr: 0.02 },   // sidewalks, plazas, courtyards
  grass: { mu: 0.55, crr: 0.05 },
  sand: { mu: 0.4, crr: 0.1 },
};
