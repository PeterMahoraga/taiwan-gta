// Underground metro stations (tools/build-metro.mjs builds public/data/metro.json,
// src/metro.js draws it). Lengths in metres.
export const METRO = {
  searchRadius: 320,     // platforms and exits this close to a station node belong to it
  levelStep: 6.5,        // m between underground levels: B1 floor at -6.5, B2 at -13 ...
  stairAngle: 30,        // degrees
  flightRise: 3.4,       // m of rise per flight at most; a flat landing between flights
  landing: 1.8,          // m
  concourse: { width: 18, minLen: 60, margin: 30, height: 4.0, link: 12,
    gateGap: 5, gatePitch: 1.15 },      // fare gates this far past the platform stair, one every 1.15 m
  platform: { minWidth: 8, maxWidth: 14, height: 4.6, stairWidth: 4.0, column: 12 },
  psd: { height: 2.4, panel: 2.0 },  // platform screen doors
  // track bed beside each platform edge: width, rail top below the platform,
  // tunnel length drawn past each platform end, tunnel roof above the platform
  track: { bed: 4.4, depth: 1.05, tunnel: 80, tunnelTop: 3.0 },
  exit: { apron: 3.0,      // m kept free of street props in front of a kiosk entry
          headroom: 3.0,   // m from the steps up to the sloped ceiling where an exit stair runs under the street
          slab: 0.3,       // street slab over that ceiling
          stairWidth: 2.8, wall: 0.2, pad: 2.0, landing: 3.0, passage: 5.0, searchRadius: 30, height: 2.8 },
  showWithin: 420,      // draw a station only when the player is this close (m)
  // Taipei Metro line names and colours (line colours as on the system map)
  lines: {
    BL: { name: '板南線', en: 'Bannan Line', color: 0x0070bd, ends: ['頂埔', '南港展覽館'] },
    O:  { name: '中和新蘆線', en: 'Zhonghe-Xinlu Line', color: 0xf8b61c, ends: ['南勢角', '迴龍／蘆洲'] },
  },
  // OSM has one underground platform without a name: the station's line
  unnamedPlatformLine: { '忠孝復興': 'BL' },
};
