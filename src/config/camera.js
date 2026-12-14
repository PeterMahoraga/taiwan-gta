// Driving camera tuning (docs/SA-STYLE-SPEC.md section 9). Distances in m,
// angles in rad, rates per second, car space for eye/look (+z forward,
// +x is the car's left = driver's side in Taiwan).
export const CAMERA = {
  chase: {
    targetHeight: 1.4,
    near: { min: 6, max: 8.5, pitch: 0.26 },
    far: { min: 7.5, max: 10, pitch: 0.3 },
    fullPullSpeed: 30,     // m/s at which the camera is at its longest
    swingRate: 2.2,        // how fast it swings back behind the car
    swingRatePerMs: 0.06,
    dragHold: 1.5,         // s after a mouse drag before it swings back
    minArm: 1.4, wallGap: 0.3,
    roof: { eye: [0, 2.45, -0.9], look: [0, 1.7, 14] },
    first: { eye: [0.36, 1.42, 0.05], look: [0.36, 1.3, 12] },
    cinematic: { ahead: 22, aheadPerMs: 1.0, side: 6, height: 1.7, maxDist: 48 },
  },
};
