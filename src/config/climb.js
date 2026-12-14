// Climbing (src/climb.js). Press jump facing a wall, a car or a ledge:
// if its top is within reach the character climbs onto it instead of jumping.
export const CLIMB = {
  feet: 0.95,       // m from the capsule centre down to the feet (main.js keeps the centre 0.95 up)
  radius: 0.34,     // capsule radius
  minH: 0.45,       // m: lower than this is a step (the controller walks up 0.4 m by itself)
  maxH: 2.4,        // m: highest top the hands can reach and pull up to
  reach: 0.8,       // m from the capsule centre to the wall, at most
  inset: 0.4,       // m past the wall face where the feet land on top
  headroom: 1.85,   // m of free space needed above the top
  flatTop: 0.7,     // the top's normal must point up at least this much (cos)
  hug: 0.06,        // m left between the capsule and the wall while climbing
  hang: 1.5,        // m from the top down to the feet while the hands hold the edge
  reachTime: 0.16,  // s: step to the wall and reach up, plus ...
  reachPerM: 0.14,  // ... s per metre jumped up to hang from the edge
  pullTime: 0.3,    // s: pull up until the feet are over the edge, plus ...
  pullPerM: 0.12,   // ... s per metre pulled up
  overTime: 0.28,   // s: from the edge onto the top
  vaultMaxH: 1.3,   // m: a wall up to this high and thin can be vaulted ...
  vaultLand: 1.0,   // ... landing this far past the wall face ...
  vaultDrop: 1.0,   // ... on ground at most this much lower or higher than the start
};
