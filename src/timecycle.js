import * as THREE from 'three';
// SA-style timecycle: one key every 2 hours, interpolated.
// skyTop, skyBottom, sun, ambient, fog, fogNear, fogFar, sunIntensity, hemiIntensity
const K = [
  [0,  0x050914,0x101a30,0x8fb4ff,0x2a3550,0x0d1626, 60, 420, 0.12,0.35],
  [2,  0x040814,0x0d1730,0x8fb4ff,0x27324c,0x0b1424, 55, 400, 0.10,0.32],
  [4,  0x0a1226,0x24304d,0xa8bfff,0x33405c,0x16203a, 60, 450, 0.18,0.40],
  [6,  0x5f7fb8,0xf2b27a,0xffc98a,0x8a7a68,0xd9a678, 90, 650, 1.15,0.65],
  [8,  0x6fa8dc,0xcfe4f2,0xfff0d0,0x9db3c4,0xc4d6e2,120, 850, 2.20,0.85],
  [10, 0x5ea9e6,0xd8ecf7,0xfff6dd,0xa8bfce,0xcfe0ea,140, 950, 2.60,0.95],
  [12, 0x4f9fe0,0xdff2fa,0xffffff,0xb4c8d4,0xd6e6ee,150,1000, 2.85,1.00],
  [14, 0x58a2dc,0xe2eef2,0xfff2d4,0xb0bfae,0xd8e2da,140, 950, 2.55,0.95],
  [16, 0x6d9fd2,0xf0dfba,0xffe3ae,0xb3a58c,0xe4d2ac,120, 850, 2.10,0.85],
  [18, 0x51679e,0xf59a52,0xff9a3d,0x8a6a58,0xe08a52, 80, 620, 1.35,0.62],
  [20, 0x141f3d,0x4a3d5e,0xc9a0ff,0x3d3a55,0x2a2742, 60, 470, 0.28,0.42],
  [22, 0x070d1f,0x182544,0x9db8ff,0x2c3854,0x111b30, 55, 430, 0.14,0.36],
  [24, 0x050914,0x101a30,0x8fb4ff,0x2a3550,0x0d1626, 60, 420, 0.12,0.35],
];
const c = h => new THREE.Color(h);
export function sampleTimecycle(hour){
  const h = ((hour % 24) + 24) % 24;
  let a = K[0], b = K[K.length-1];
  for (let i=0;i<K.length-1;i++){ if (h>=K[i][0] && h<=K[i+1][0]){ a=K[i]; b=K[i+1]; break; } }
  const t = (h-a[0]) / Math.max(0.0001,(b[0]-a[0]));
  const mix = i => c(a[i]).lerp(c(b[i]), t);
  const num = i => a[i] + (b[i]-a[i])*t;
  return { skyTop:mix(1), skyBottom:mix(2), sun:mix(3), ambient:mix(4), fog:mix(5),
           fogNear:num(6), fogFar:num(7), sunIntensity:num(8), hemiIntensity:num(9) };
}
