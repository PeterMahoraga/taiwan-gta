// MRT and light rail lines of the whole island (tools/build-mrt.mjs builds
// public/data/mrt.json from the OSM route relations named here; src/mrtline.js
// runs the trains, src/mrt.js draws them and the stations).
// Colours: the line colours of each system's map. Car counts and lengths are
// round numbers for the game, not operator data.
export const MRT_LINES = [
  { id: 'BL',  name: '板南線',       sys: '臺北捷運', rel: 199038,   color: 0x0070bd, cars: 6, carLen: 23 },
  { id: 'R',   name: '淡水信義線',   sys: '臺北捷運', rel: 5378981,  color: 0xe3002c, cars: 6, carLen: 23 },
  { id: 'R22A',name: '新北投支線',   sys: '臺北捷運', rel: 2665129,  color: 0xfd92a3, cars: 3, carLen: 23 },
  { id: 'G',   name: '松山新店線',   sys: '臺北捷運', rel: 4250357,  color: 0x008659, cars: 6, carLen: 23 },
  { id: 'G03A',name: '小碧潭支線',   sys: '臺北捷運', rel: 4250381,  color: 0xcfdb00, cars: 3, carLen: 23 },
  { id: 'O',   name: '中和新蘆線',   sys: '臺北捷運', rel: 4250355,  color: 0xf8b61c, cars: 6, carLen: 23 },
  { id: 'O-L', name: '中和新蘆線（蘆洲）', sys: '臺北捷運', rel: 4250354, color: 0xf8b61c, cars: 6, carLen: 23 },
  { id: 'BR',  name: '文湖線',       sys: '臺北捷運', rel: 447449,   color: 0xc48c31, cars: 4, carLen: 13.5 },
  { id: 'Y',   name: '環狀線',       sys: '臺北捷運', rel: 3322093,  color: 0xffdb00, cars: 4, carLen: 22 },
  { id: 'A',   name: '機場捷運',     sys: '桃園捷運', rel: 2108764,  color: 0x8246af, cars: 5, carLen: 22 },
  { id: 'LB',  name: '三鶯線',       sys: '新北捷運', rel: 21066080, color: 0x77bcd0, cars: 3, carLen: 18 },
  { id: 'V',   name: '淡海輕軌',     sys: '新北捷運', rel: 9154523,  color: 0xe3b8b0, cars: 2, carLen: 17, light: true },
  { id: 'K',   name: '安坑輕軌',     sys: '新北捷運', rel: 15443525, color: 0xc3b091, cars: 2, carLen: 17, light: true },
  { id: 'TG',  name: '臺中捷運綠線', sys: '臺中捷運', rel: 11330355, color: 0x8ec31f, cars: 2, carLen: 22 },
  { id: 'KR',  name: '高雄捷運紅線', sys: '高雄捷運', rel: 4174828,  color: 0xe20b65, cars: 3, carLen: 23 },
  { id: 'KO',  name: '高雄捷運橘線', sys: '高雄捷運', rel: 4174827,  color: 0xfaa73f, cars: 3, carLen: 23 },
  { id: 'KC',  name: '高雄環狀輕軌', sys: '高雄捷運', rel: 6826886,  color: 0x7cbd52, cars: 2, carLen: 17, light: true },
];

export const MRT = {
  step: 8,               // m between stored path points
  gauge: 3.9,            // m between the two track centres (each direction its own track)
  deck: { clear: 6, ramp: 90 },   // viaduct clearance and end ramps: same rule as tools/build-island.mjs
  tunnel: { depth: 14, ramp: 150 },  // m under the game's ground, reached this far in from a portal
  vmax: 22, vmaxLight: 16,        // m/s
  accel: 1.25, decel: 1.25,
  dwell: 11, endDwell: 20,        // s at a station, s at the end of the line before turning back
  // m of loop between trains. Sized for the wait, not realism: at the
  // lines' average speed (stops included) 380 m is about a 27 s headway
  // each way on the heavy lines, so a player on a platform waits at most
  // ~30 s and sees a train pass either way every ~14 s. Light rail is
  // densified further in src/mrt.js (respawnTrains). Trains are placed
  // time-shifted on one train's loop profile there, so this spacing
  // cannot platoon into bunches with double-length gaps.
  spacing: 380,
  width: 3.0, height: 3.6, lightHeight: 3.3,
  drawWithin: 2600,      // m from the camera: cars drawn
  hideBelow: 3,          // m under the ground: a car is in a tunnel and not drawn (unless ridden)
  passengers: { seated: 10, standing: 6 },   // per car (light rail cars: half)
  fill: 0.35,          // own colour added as light on station and car surfaces (src/mrt.js withFill)
  boardRadius: 32,       // m from a station's street point: E to ride
  station: { platform: 3.5, roof: 4.2, side: 0.6 },
  // walk-in access (src/mrtAccess.js): street entrance -> escalators ->
  // concourse -> escalators -> platform (ground light-rail stops: ramps and
  // an at-grade crossing past the platform end instead)
  access: {
    escalatorAngle: 30,        // degrees, the usual escalator incline
    escalatorSpeed: 0.5,       // m/s along the incline
    flightRise: 4.5,           // m of rise per escalator flight at most
    landing: 1.8,              // m flat landing between flights
    concourseDrop: 5.9,        // m between platform and concourse levels
    concourseClear: 3.2,       // elevated concourse at least this far over the street
    entranceBankWidth: 3.9,    // two escalator lanes and a stair, across
    platformBankWidth: 2.5,    // two escalator lanes against the platform's outer wall
    rampSlope: 1 / 12,         // ground-station platform ramps
    colliderWithin: 300,       // m from the camera: station colliders exist
    colliderDrop: 430,         // ... and are dropped past this
    stepSpacing: 0.42,         // m between animated escalator steps
  },
  // entrance visibility (src/mrtAccess.js signagePlan, drawn in src/mrt.js):
  // a tall sign pillar by every street entrance, readable from 50-80 m
  // down the street, plus a line-colour ground guide into the entrance.
  sign: {
    pillarBoardY: 5.45,        // m over the street: bottom of the pillar boards
    pillarBoardW: 5.2, pillarBoardH: 1.3,
    guideLen: 11,              // m of ground guide strip out from the entrance
    guideY: 0.17,              // decal height: over the 0.15 m sidewalk slabs
  },
};
