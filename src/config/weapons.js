// Weapons, tunable. rate = shots per second, dmg = hit points per hit
// (people 100, cars 100), impulse = N·s pushed into what is hit,
// spread = radians of random aim error, range in metres.
export const WEAPONS = [
  { id: 'fist',   name: '拳頭',   melee: true, rate: 2.4, range: 1.9, dmg: 34, impulse: 70 },
  { id: 'pistol', name: '手槍',   rate: 4.5, mag: 17, reload: 1.3, range: 150, dmg: 34, impulse: 55, spread: 0.003, kick: 0.012 },
  { id: 'smg',    name: '衝鋒槍', auto: true, rate: 11, mag: 30, reload: 1.8, range: 110, dmg: 18, impulse: 32, spread: 0.012, kick: 0.006 },
];
export const COMBAT = {
  aimDist: 3.0,          // camera distance while aiming (on foot)
  aimSide: 0.85,         // over-the-right-shoulder offset, metres
  armReach: 7,           // m in front of the camera the aiming arm points at (closer = gun seen more from the side)
  aimHold: 1.1,          // s the aim pose stays after a shot without the right button
  npcHp: 100, carHp: 100, scooterHp: 60,
  explodeRadius: 7.5, explodeImpulse: 2600,
  wreckTime: 30,         // s a burnt car stays before it is towed (respawned far away)
  propMax: 40,           // knocked-over street props kept as physics bodies at once
  propDensity: { bin: 180, hydrant: 900, box: 160, busPole: 400, lamp: 600, scooter: 220 },
  holeMax: 90,
  enterRange: 3.2,       // m from a car or scooter to get on with E
};

// The fighter's weapons (src/jetWeapons.js). Game numbers, not one real jet's.
export const JET_WEAPONS = {
  cannonRate: 25,         // rounds a second while the left button is held
  cannonDmg: 40,          // per round (a car has 100, an airliner 320)
  cannonImpulse: 900,
  cannonRange: 1800,      // m
  cannonSpread: 0.012,    // radians, random
  missiles: 6,            // on the rails; refilled after reloadTime parked
  reloadTime: 3,          // s standing still on the ground
  missileSpeed: 320, missileAccel: 160,   // m/s, m/s^2
  missileLife: 9,         // s before it blows up on its own
  turnRate: 1.4,          // rad/s the seeker can turn
  lockCone: 22,           // degrees from the nose
  lockRange: 4500,        // m
  proximity: 14,          // m from the target where it goes off
  missileDmg: 400,
  blastRadius: 26,        // m: aircraft inside take damage
  blastScale: 2.2,        // src/combat.js explode() scale on the ground
};
