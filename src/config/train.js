// MRT trains between the underground stations (src/trainline.js runs them,
// src/train.js draws them). Lengths in metres, times in seconds.
// The numbers are chosen for the game, not taken from Taipei Metro.
export const TRAIN = {
  cars: 6,               // cars per train
  carLen: 22.0,          // car pitch (body 21.6 m + 0.4 m between cars); 6 x 22 = 132 m fits the shortest platform (133.7 m)
  body: 21.6,
  width: 3.1,
  roof: 2.45,            // roof above the car floor (the car floor is level with the platform)
  ceiling: 2.15,
  bogie: 7.6,            // bogie centres this far either side of the car centre (cars follow the curve by them)
  doors: [-8.1, -2.7, 2.7, 8.1],   // door centres along each car, both sides
  doorWidth: 1.3, doorHeight: 1.95,
  psdDoorWidth: 1.6,     // platform screen door opening (wider than the train door)
  vmax: 20,              // m/s (72 km/h)
  accel: 1.0, decel: 1.0, // m/s^2
  dwell: 12,             // doors open at a station
  doorTime: 2.2,         // doors take this long to open or close
  headway: 30,           // a train every 30 s each way (r14)
  gapBehind: 40,         // a train stops this far behind the train ahead
  lead: 600,             // tunnel drawn past the last station at each end of the map (trains come out of it and go into it)
  stub: 20,              // straight tunnel past a platform end before the curve to the next station
  segment: 4,            // tunnel drawn in pieces this long
  walk: 1.5,             // walking speed inside a car
  board: 2.2,            // stand this close to an open door to get on
  // which end of each line lies in which direction on the map
  ends: {
    BL: { dir: [1, 0], plus: '南港展覽館', minus: '頂埔' },
    O:  { dir: [0, -1], plus: '迴龍／蘆洲', minus: '南勢角' },
  },
};
