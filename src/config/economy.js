// Gameplay economy tuning (src/economy.js): vehicle missions that pay,
// Pay 'n' Spray style wanted-clearing, and street pickups. All money is
// game-scaled NT$ (the player starts with 1250, a full repair is ~400),
// not real taxi fares. No external assets: every visual in economy.js is
// built from boxes/cylinders/sprites in code.

// Same projection as src/main.js (ORIGIN = NTUT gate, metres, +z south).
export const ORIGIN = { lat: 25.04216, lon: 121.53535 };
export const projectLL = (lat, lon) => ({
  x: (lon - ORIGIN.lon) * 111320 * Math.cos(ORIGIN.lat * Math.PI / 180),
  z: -(lat - ORIGIN.lat) * 110574,
});

// Pay 'n' Spray shops. x/z are the raw projected anchor; economy.js snaps
// the anchor to the nearest road (opts.roadPoint) the first time the
// player comes near, so the bay sits on a street, not inside a building.
export const SPRAY_SHOPS = [
  { id: 'spray-taipei', city: '台北', name: '台北噴漆廠', lat: 25.0375, lon: 121.5455 },
  { id: 'spray-taichung', city: '台中', name: '台中噴漆廠', lat: 24.1370, lon: 120.6869 },
  { id: 'spray-kaohsiung', city: '高雄', name: '高雄噴漆廠', lat: 22.6314, lon: 120.3019 },
].map(s => ({ ...s, ...projectLL(s.lat, s.lon) }));

export const ECONOMY = {
  // ---- vehicle missions -------------------------------------------------
  // vehicleType (snapshot) -> mission kind. Taxi auto-starts on entry
  // (SA-style R3 toggle still cancels/restarts); the others start on the
  // mission key so taking an ambulance to drive around stays free.
  missionVehicles: { taxi: 'taxi', ambulance: 'ambulance', fire: 'fire', police: 'vigilante' },
  taxiAutoStart: true,
  pickupDist: [140, 420],     // m: passenger / patient / fire / suspect spawn ring
  destDist: [320, 900],       // m: fare destination / hospital leg
  boardRadius: 7,             // m from the marker to count as arrived
  boardSpeed: 2.2,            // m/s: must (nearly) stop to board / drop off
  exitGrace: 10,              // s out of the vehicle before the mission fails
  // seconds allowed = dist / cruise + buffer, per leg
  timerCruise: 11,            // m/s assumed average city speed
  timerBuffer: 35,            // s of slack on top
  taxi: {
    base: 60, perMetre: 0.35,          // fare before tip/streak
    tipMax: 0.5,                       // +50% for fast + undamaged
    streakBonus: 0.1, streakCap: 5,    // +10% per consecutive fare, cap x1.5
  },
  ambulance: { base: 200, perLevel: 75, perMetre: 0.2 },
  fire: { base: 250, perLevel: 100, extinguishTime: 6, radius: 14 },
  vigilante: { base: 300, perLevel: 125, suspectHp: 100, ramDamage: 34, ramCooldown: 0.8 },
  // ---- Pay 'n' Spray -----------------------------------------------------
  spray: {
    baseCost: 100, perStar: 60,        // cost = base + perStar*wanted (+ repair share)
    repairPerHealth: 2,                // NT$ per missing car-health point (main repair btn: 4)
    radius: 9,                         // m from bay centre, in a car, slow
    maxSpeed: 3,                       // m/s to trigger
    cooldown: 45,                      // s per shop after a spray
    buildDist: 700,                    // m: shop visuals appear inside this range
  },
  // ---- pickups ------------------------------------------------------------
  pickups: {
    // how many of each kind are kept alive in the ring round the player
    counts: { money: 6, health: 2, armor: 1, bribe: 1, weapon: 2 },
    ring: [35, 170],                   // m spawn ring round the player
    recycleDist: 280,                  // m: farther than this, move back into the ring
    radiusFoot: 1.7, radiusVehicle: 2.8,
    respawn: [40, 90],                 // s after being taken
    money: [50, 200],                  // NT$ range
    health: 35, armor: 50,
    weaponAmmo: { pistol: 34, smg: 60 },
  },
};

// ---- pure money maths (shared by economy.js and tools/test-economy.mjs) --
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Taxi fare: distance fare, tip for arriving early with an undamaged car,
// streak bonus for consecutive fares in one shift. damage = car-health
// points lost during the passenger leg; timeFrac = timer fraction left.
export function taxiFare(distM, { streak = 0, damage = 0, timeFrac = 0 } = {}){
  const c = ECONOMY.taxi;
  const base = c.base + c.perMetre * Math.max(0, distM);
  const tip = c.tipMax * clamp(timeFrac, 0, 1) * clamp(1 - damage / 60, 0, 1);
  const streakMul = 1 + c.streakBonus * Math.min(streak, c.streakCap);
  return Math.round(base * (1 + tip) * streakMul);
}
export function missionReward(kind, level, distM = 0){
  const c = ECONOMY[kind] || ECONOMY.ambulance;
  return Math.round(c.base + (c.perLevel || 0) * Math.max(0, level - 1) + (c.perMetre || 0) * Math.max(0, distM));
}
export function sprayCost(wanted, carHealth = 100){
  const c = ECONOMY.spray;
  return Math.round(c.baseCost + c.perStar * clamp(wanted, 0, 5)
    + c.repairPerHealth * clamp(100 - carHealth, 0, 100));
}
export const legTimer = distM => distM / ECONOMY.timerCruise + ECONOMY.timerBuffer;
