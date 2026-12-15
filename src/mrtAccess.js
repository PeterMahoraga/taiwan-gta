// Walk-in access geometry for the island MRT / light rail stations, as pure
// functions (no three.js, no document) so tools/test-mrt.mjs can check every
// station in node. src/mrt.js draws and collides what is laid out here.
//
// Station-local coordinates: u along the line (+u = the line's +s direction),
// v across it (right of +u), y up. The two tracks sit at v = +/-gauge/2 and
// the side platforms span v in [vi, vo] and [-vo, -vi].
//
// Elevated and underground stations share one plan, mirrored in y:
//   street entrance pavilion on the +v side
//     -> entrance bank (escalator up, escalator down, stair) along u
//     -> concourse (under the platforms when elevated, over them when
//        underground, so it crosses both tracks clear of the trains)
//     -> one escalator bank per platform, against its outer wall
//     -> platform
// Ground stations (light rail and a few heavy-rail stops) have no concourse:
// a ramp at the +u end of each platform down to an at-grade crossing past
// the platform ends, and the street door beside that crossing.

import { MRT } from './config/mrt.js';

const A = MRT.access;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const ESC_TAN = Math.tan(A.escalatorAngle * Math.PI / 180);

// One bank of escalators (and maybe a stair) running along u from level y0 at
// u0 to level y1 at u1, split into flights of at most flightRise with flat
// landings between. lanes: [{ v0, v1, type: 'esc'|'stair'|'ramp', dir }] with
// dir +1 = travel towards +u (so towards y1), -1 = travel towards -u.
// The incline profile is segs: [{ u0, u1, y0, y1 }] in order.
export function makeBank(u0, v0, v1, y0, y1, lanes, slope = ESC_TAN){
  const rise = Math.abs(y1 - y0), run = rise / slope;
  const nf = Math.max(1, Math.ceil(rise / A.flightRise - 1e-6));
  const segs = []; let u = u0, y = y0;
  for (let i = 0; i < nf; i++){
    const fu = run / nf, fy = y0 + (y1 - y0) * (i + 1) / nf;
    segs.push({ u0: u, u1: u + fu, y0: y, y1: fy }); u += fu; y = fy;
    if (i < nf - 1){ segs.push({ u0: u, u1: u + A.landing, y0: y, y1: y }); u += A.landing; }
  }
  return { u0, u1: u, v0, v1, y0, y1, lanes, segs, length: u - u0, rise };
}
// floor height of a bank at u (clamped to its ends)
export function bankY(bank, u){
  for (const g of bank.segs) if (u <= g.u1 + 1e-9)
    return g.y0 + (g.y1 - g.y0) * clamp((u - g.u0) / Math.max(1e-9, g.u1 - g.u0), 0, 1);
  return bank.y1;
}
// dy/du of a bank at u (0 on a landing)
export function bankSlope(bank, u){
  for (const g of bank.segs) if (u <= g.u1 + 1e-9) return (g.y1 - g.y0) / Math.max(1e-9, g.u1 - g.u0);
  return 0;
}
// velocity (local u/y components) of a rider on an escalator lane at u
export function laneVel(bank, lane, u){
  if (!lane || lane.type !== 'esc') return null;
  const th = Math.atan(bankSlope(bank, u)), s = A.escalatorSpeed * lane.dir;
  return { u: s * Math.cos(th), y: s * Math.sin(th) };
}

const rect = (u0, u1, v0, v1) => ({ u0, u1, v0, v1 });
const inRect = (r, u, v, m = 0) => u >= r.u0 - m && u <= r.u1 + m && v >= r.v0 - m && v <= r.v1 + m;

// The full access layout of one station.
// kind: 'elevated' | 'underground' | 'ground'; len: platform length;
// vi/vo: platform inner/outer |v|; platformTop/groundY: floor heights.
export function layoutStation({ kind, len, vi, vo, platformTop, groundY, light = false }){
  const u0 = -len / 2, u1 = len / 2;
  const L = { kind, len, vi, vo, platformTop, groundY, light, u0, u1,
    platformPlus: rect(u0, u1, vi, vo), platformMinus: rect(u0, u1, -vo, -vi) };
  if (kind === 'ground'){
    const rise = Math.max(0.3, platformTop - groundY), run = rise / A.rampSlope;
    const mkRamp = side => {
      const v0 = side > 0 ? vi : -vo, v1 = side > 0 ? vo : -vi;
      // u increases away from the platform, y falls to the street
      return makeBank(u1, v0, v1, platformTop, groundY,
        [{ v0: v0 + 0.15, v1: v1 - 0.15, type: 'ramp', dir: 1 }], A.rampSlope);
    };
    L.rampPlus = mkRamp(1); L.rampMinus = mkRamp(-1);
    L.crossing = rect(u1 + run, u1 + run + 4.5, -vo - 4, vo + 4);
    L.door = { u: u1 + run + 2.2, v: vo + 6, y: groundY };
    L.concY = null; L.banks = [L.rampPlus, L.rampMinus];
    L.foot = rect(u0 - 3, u1 + run + 6, -vo - 5, vo + 8);
    // sign pillar beside the street door, inside the keep-out footprint
    L.pillar = { u: L.door.u - 2.0, v: vo + 7.1 };
    L.guide = [rect(L.door.u - MRT.sign.guideLen, L.door.u + 0.6, L.door.v - 0.6, L.door.v + 0.6),
               rect(L.door.u - 0.6, L.door.u + 0.6, vo + 0.8, L.door.v)];
    return L;
  }
  // concourse level: below the platforms when elevated (but clear of the
  // street), above them when underground (clear of the train roofs)
  L.concY = kind === 'underground'
    ? platformTop + A.concourseDrop
    : Math.min(Math.max(groundY + A.concourseClear, platformTop - A.concourseDrop), platformTop - 2.4);
  // entrance bank on the +v side, centred on u = 0, street end at -u
  const ev0 = vo + 1.6, ev1 = ev0 + A.entranceBankWidth, evc = (ev0 + ev1) / 2;
  const riseE = Math.abs(L.concY - groundY);
  const lenE = riseE / ESC_TAN + Math.max(0, Math.ceil(riseE / A.flightRise - 1e-6) - 1) * A.landing;
  L.entrance = makeBank(-lenE / 2, ev0, ev1, groundY, L.concY, [
    { v0: ev0 + 0.18, v1: ev0 + 1.22, type: 'esc', dir: 1 },    // towards the concourse
    { v0: ev0 + 1.38, v1: ev0 + 2.42, type: 'esc', dir: -1 },   // towards the street
    { v0: ev0 + 2.58, v1: ev1 - 0.18, type: 'stair', dir: 1 },
  ]);
  L.pavilion = rect(L.entrance.u0 - 3.4, L.entrance.u0 + 0.9, ev0 - 0.45, ev1 + 0.45);
  L.door = { u: L.entrance.u0 - 5.4, v: evc, y: groundY };
  // one bank per platform, against the outer wall so a walkway stays open
  // along the platform edge; staggered along u so the concourse stays clear
  const mkPlat = side => {
    const v0 = side > 0 ? vo - A.platformBankWidth : -vo, v1 = side > 0 ? vo : -vo + A.platformBankWidth;
    const rise = Math.abs(platformTop - L.concY);
    const bl = rise / ESC_TAN + Math.max(0, Math.ceil(rise / A.flightRise - 1e-6) - 1) * A.landing;
    const centre = side > 0 ? -len / 6 : len / 6;
    const lanes = side > 0
      ? [{ v0: v0 + 0.15, v1: v0 + 1.15, type: 'esc', dir: 1 }, { v0: v0 + 1.32, v1: v1 - 0.18, type: 'esc', dir: -1 }]
      : [{ v0: v0 + 0.18, v1: v0 + 1.18, type: 'esc', dir: -1 }, { v0: v0 + 1.35, v1: v1 - 0.15, type: 'esc', dir: 1 }];
    // u0 end is the concourse end, u1 end lands on the platform
    return makeBank(centre - bl / 2, v0, v1, L.concY, platformTop, lanes);
  };
  L.bankPlus = mkPlat(1); L.bankMinus = mkPlat(-1);
  L.banks = [L.entrance, L.bankPlus, L.bankMinus];
  // concourse: the main hall across both tracks, plus the landing strip
  // where the entrance bank arrives on the +v side
  const cu0 = Math.min(u0 + 4, L.bankPlus.u0 - 2.2, L.bankMinus.u0 - 2.2);
  const cu1 = Math.max(u1 - 4, L.entrance.u1 + 3.2, L.bankPlus.u0 + 2, L.bankMinus.u0 + 2);
  L.concourse = rect(cu0, cu1, -vo, vo);
  L.concLanding = rect(L.entrance.u1 - 0.4, L.entrance.u1 + 3.2, vo, ev1 + 0.45);
  // the shaft opening in the street surface (underground only)
  L.hole = kind === 'underground'
    ? { u: (L.entrance.u0 + L.entrance.u1) / 2, v: evc, halfLen: (L.entrance.u1 - L.entrance.u0) / 2 + 0.3,
        halfWid: A.entranceBankWidth / 2 + 0.15, yTop: groundY + 0.25 }
    : null;
  // building-keep-out footprint: the whole station above ground, but only the
  // entrance shaft and pavilion for an underground station (the hall below
  // the street must not clear the buildings over it)
  L.foot = kind === 'underground'
    ? rect(L.door.u - 1.5, Math.max(L.entrance.u1, L.pavilion.u1) + 1.5, vo + 0.6, ev1 + 2.2)
    : rect(Math.min(u0, L.pavilion.u0) - 3, Math.max(u1, L.entrance.u1) + 3, -vo - 4, ev1 + 2.5);
  // sign pillar just outside the pavilion opening, clear of the walking
  // line (door.v) and inside the keep-out footprint so no OSM building
  // can swallow it; the ground guide runs from the street to the opening
  L.pillar = { u: L.pavilion.u0 - 1.7, v: ev1 + 1.55 };
  L.guide = [rect(L.door.u - MRT.sign.guideLen + 5.4, L.pavilion.u0 + 0.6, evc - 0.6, evc + 0.6)];
  return L;
}

// Every sign of one station as pure layout, so the tests can assert the
// wayfinding exists for all 299 stations without a canvas: street pillar
// (station name board on all four faces), ground-level direction signs,
// escalator up/down signs over each lane, concourse and platform signs
// (to platform / to exit / terminus / next-train board positions).
// kind: 'station' | 'toPlatform' | 'toExit' | 'toConcourse' | 'escUp' |
// 'escDown' | 'terminusPlus' | 'terminusMinus' | 'eta'
// face: the way the board's front points, '+u' | '-u' | '+v' | '-v'.
// y is the board's bottom. src/mrt.js draws these (eta boards are live).
export function signagePlan(L){
  const out = [], g0 = L.groundY, top = L.platformTop;
  const add = (kind, u, v, y, face, w = 3.0, h = 0.75) => out.push({ kind, u, v, y, face, w, h });
  const P = L.pillar, by = g0 + MRT.sign.pillarBoardY;
  for (const face of ['+u', '-u', '+v', '-v'])
    add('station', P.u, P.v, by, face, MRT.sign.pillarBoardW, MRT.sign.pillarBoardH);
  const platformSigns = side => {
    const bank = side > 0 ? L.bankPlus : L.bankMinus;
    const pv = side * (L.vi + 1.7);
    const term = side > 0 ? 'terminusPlus' : 'terminusMinus';
    if (bank) {                       // terminus + exit over the escalator landing
      add(term, bank.u1 + 2.4, pv, top + 2.55, '+u', 3.6, 0.85);
      add(term, bank.u1 + 2.4, pv, top + 2.55, '-u', 3.6, 0.85);
      add('toExit', bank.u1 + 2.4, pv, top + 1.68, '+u', 2.6, 0.7);
      add('toExit', bank.u1 + 2.4, pv, top + 1.68, '-u', 2.6, 0.7);
    } else {                          // ground stop: ramp at the +u end
      add(term, 0, pv, top + 2.55, '+u', 3.6, 0.85);
      add(term, 0, pv, top + 2.55, '-u', 3.6, 0.85);
      add('toExit', L.u1 - 2.2, pv, top + 2.2, '-u', 2.6, 0.7);
    }
    for (const u of [-L.len / 4, L.len / 4]) {
      add('eta', u, pv, top + 2.62, '+u', 3.2, 0.8);
      add('eta', u, pv, top + 2.62, '-u', 3.2, 0.8);
    }
  };
  if (L.kind === 'ground'){
    add('toPlatform', L.door.u, L.vo + 2.6, g0 + 2.35, '+v', 3.0, 0.75);
    for (const side of [1, -1]) {
      const ramp = side > 0 ? L.rampPlus : L.rampMinus;
      add('toPlatform', ramp.u1 + 0.9, side * (L.vi + 1.7), g0 + 2.35, '+u', 2.6, 0.7);
      platformSigns(side);
    }
    return out;
  }
  const e = L.entrance, evc = (e.v0 + e.v1) / 2, cy = L.concY;
  const down = L.kind === 'underground';       // entrance bank descends
  // over the pavilion opening, both ways through it
  add('toPlatform', L.pavilion.u0 + 0.7, evc, g0 + 2.5, '-u', 3.2, 0.78);
  add('toExit', L.pavilion.u0 + 0.78, evc, g0 + 2.5, '+u', 3.2, 0.78);
  // escalator direction over each entrance lane, at the street end
  add(down ? 'escDown' : 'escUp', e.u0 - 0.35, (e.lanes[0].v0 + e.lanes[0].v1) / 2, g0 + 1.5, '-u', 1.05, 0.52);
  add(down ? 'escUp' : 'escDown', e.u0 - 0.35, (e.lanes[1].v0 + e.lanes[1].v1) / 2, g0 + 1.5, '-u', 1.05, 0.52);
  // concourse: exit sign facing the hall, platform sign over the hall
  // centre, and a platform + escalator-direction sign at each bank mouth
  add('toExit', e.u1 + 1.6, L.vo + 0.45, cy + 2.35, '-v', 3.2, 0.78);
  add('toPlatform', 0, 0, cy + 2.45, '+v', 3.4, 0.8);
  add('toPlatform', 0, 0, cy + 2.45, '-v', 3.4, 0.8);
  add('toConcourse', e.u1 + 3.0, evc, cy + 2.35, '+u', 3.0, 0.75);
  for (const side of [1, -1]) {
    const bank = side > 0 ? L.bankPlus : L.bankMinus;
    const bc = (bank.v0 + bank.v1) / 2;
    add('toPlatform', bank.u0 - 1.0, bc, cy + 2.3, '-u', 3.0, 0.75);
    // the lane that runs concourse -> platform, and the one back
    const toPlat = bank.lanes.find(l => l.dir === 1), toConc = bank.lanes.find(l => l.dir === -1);
    const platDown = top < cy;
    if (toPlat) add(platDown ? 'escDown' : 'escUp', bank.u0 - 0.35,
      (toPlat.v0 + toPlat.v1) / 2, cy + 1.5, '-u', 1.05, 0.52);
    if (toConc) add(platDown ? 'escUp' : 'escDown', bank.u1 + 0.35,
      (toConc.v0 + toConc.v1) / 2, top + 1.5, '+u', 1.05, 0.52);
    platformSigns(side);
  }
  return out;
}

// Which part of the access route a local point stands in, or null.
// y is the walker's feet. Returns { zone, floorY, side, bank, lane, vel }
// with vel in local { u, y } components (escalator lanes only).
export function accessLocal(L, u, v, y){
  const near = (fy, tol = 1.9) => Math.abs(y - fy) < tol;
  // platforms first (a bank's top landing overlaps the platform rect)
  for (const side of [1, -1]){
    const r = side > 0 ? L.platformPlus : L.platformMinus;
    if (inRect(r, u, v, 0.25) && near(L.platformTop)){
      const bank = side > 0 ? L.bankPlus : L.bankMinus;
      const onBank = bank && u > bank.u0 - 0.3 && u < bank.u1 - 1.2 && v >= bank.v0 && v <= bank.v1;
      if (!onBank) return { zone: 'platform', floorY: L.platformTop, side, bank: null, lane: null, vel: null };
    }
  }
  // banks (escalators, stairs, ramps)
  for (const bank of L.banks || []){
    if (u < bank.u0 - 0.45 || u > bank.u1 + 0.45 || v < bank.v0 - 0.1 || v > bank.v1 + 0.1) continue;
    const fy = bankY(bank, clamp(u, bank.u0, bank.u1));
    if (!near(fy, 2.1)) continue;
    const lane = bank.lanes.find(l => v >= l.v0 - 0.12 && v <= l.v1 + 0.12) || bank.lanes[0];
    const zone = lane.type === 'ramp' ? 'entrance' : 'escalator';
    return { zone, floorY: fy, side: v >= 0 ? 1 : -1, bank, lane, vel: laneVel(bank, lane, clamp(u, bank.u0, bank.u1)) };
  }
  if (L.kind === 'ground'){
    if (inRect(L.crossing, u, v, 0.3) && near(L.groundY))
      return { zone: 'crossing', floorY: L.groundY, side: v >= 0 ? 1 : -1, bank: null, lane: null, vel: null };
    if (Math.hypot(u - L.door.u, v - L.door.v) < 4 && near(L.groundY))
      return { zone: 'entrance', floorY: L.groundY, side: 1, bank: null, lane: null, vel: null };
    return null;
  }
  if ((inRect(L.concourse, u, v, 0.25) || inRect(L.concLanding, u, v, 0.25)) && near(L.concY)){
    // the entrance incline passes beside/over the landing strip: a point on
    // the incline was already claimed by the bank test above
    return { zone: 'concourse', floorY: L.concY, side: v >= 0 ? 1 : -1, bank: null, lane: null, vel: null };
  }
  if (inRect(L.pavilion, u, v, 0.6) && near(L.groundY, 2.4))
    return { zone: 'entrance', floorY: L.groundY, side: 1, bank: null, lane: null, vel: null };
  return null;
}

// The walk-in route as local points [{ u, v, y }]: street door to the middle
// of one platform (side +1 / -1). Used by the tests to walk the colliders,
// and a fair picture of the route a player takes.
export function pathPoints(L, side){
  const plat = { u: 0, v: side * (L.vi + 1.7), y: L.platformTop };
  if (L.kind === 'ground'){
    const ramp = side > 0 ? L.rampPlus : L.rampMinus;
    return [
      { u: L.door.u, v: L.door.v, y: L.groundY },
      { u: L.crossing.u0 + 2.2, v: side * (L.vi + 1.7), y: L.groundY },
      { u: ramp.u1 - 0.4, v: side * (L.vi + 1.7), y: L.groundY },
      { u: (ramp.u0 + ramp.u1) / 2, v: side * (L.vi + 1.7), y: bankY(ramp, (ramp.u0 + ramp.u1) / 2) },
      { u: ramp.u0 - 1.6, v: side * (L.vi + 1.7), y: L.platformTop },
      plat,
    ];
  }
  const e = L.entrance, bank = side > 0 ? L.bankPlus : L.bankMinus;
  const eLane = e.lanes[0], bLane = bank.lanes.find(l => l.dir === 1) || bank.lanes[0];
  const ev = (eLane.v0 + eLane.v1) / 2, bv = (bLane.v0 + bLane.v1) / 2;
  return [
    { u: L.door.u, v: L.door.v, y: L.groundY },
    { u: e.u0 - 2.4, v: L.door.v, y: L.groundY },
    { u: e.u0 + 0.4, v: ev, y: bankY(e, e.u0 + 0.4) },
    { u: (e.u0 + e.u1) / 2, v: ev, y: bankY(e, (e.u0 + e.u1) / 2) },
    { u: e.u1 - 0.4, v: ev, y: bankY(e, e.u1 - 0.4) },
    { u: e.u1 + 2.7, v: ev, y: L.concY },
    { u: e.u1 + 2.7, v: 0.9, y: L.concY },
    { u: bank.u0 - 1.9, v: 0.9, y: L.concY },
    { u: bank.u0 - 1.9, v: bv, y: L.concY },
    { u: bank.u0 + 0.4, v: bv, y: bankY(bank, bank.u0 + 0.4) },
    { u: (bank.u0 + bank.u1) / 2, v: bv, y: bankY(bank, (bank.u0 + bank.u1) / 2) },
    { u: bank.u1 - 0.4, v: bv, y: bankY(bank, bank.u1 - 0.4) },
    { u: bank.u1 + 1.9, v: side * (L.vi + 0.55), y: L.platformTop },
    { u: bank.u1 + 3.6, v: side * (L.vi + 1.7), y: L.platformTop },
  ];
}

// Door centres along u for a train stopped with its centre on the station.
// dir +1: running towards +u, platform on the +v side; dir -1: the reverse.
// zs stretches the car body's door offsets to the line's car length.
export function doorUs(cars, carLen, zs, dir, doorOffsets){
  const half = cars * carLen / 2, out = [];
  for (let k = 0; k < cars; k++){
    const centre = dir * (half - (k + 0.5) * carLen);
    for (const dz of doorOffsets) out.push({ u: centre + dir * dz * zs, car: k, dz });
  }
  return out.sort((a, b) => a.u - b.u);
}

// Can the walker at local (u, v, y) board this stopped train from the
// platform? train: { doors (0..1), dir, doorsAt: doorUs(...) }.
export function boardableLocal(L, u, v, y, train){
  if (!train || train.doors < 0.85) return null;
  const side = train.dir;
  const r = side > 0 ? L.platformPlus : L.platformMinus;
  if (!inRect(r, u, v, 0.4) || Math.abs(y - L.platformTop) > 1.9) return null;
  let best = null, bd = 2.6;
  for (const d of train.doorsAt){ const dd = Math.abs(u - d.u); if (dd < bd){ bd = dd; best = d; } }
  return best ? { side, door: best, dist: bd } : null;
}

// Passenger exchange at one stop, deterministic per seed: how many get off
// and on, and the occupancy afterwards. Terminus: everyone off, a fresh
// load on. Ordinary stops keep most of the load, so the car does not turn
// over completely at every station.
export function exchangePlan(seed, occupancy, terminus, cars, light = false){
  let s = (seed * 2654435761) >>> 0 || 1;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const cap = cars * (light ? 8 : 16);
  const aboard = Math.round(clamp(occupancy, 0, 1) * cap);
  const alight = terminus ? aboard : Math.round(aboard * (0.16 + rnd() * 0.26));
  const board = Math.round(cap * (terminus ? 0.3 + rnd() * 0.25 : 0.14 + rnd() * 0.3) * (1 - occupancy * 0.45));
  const after = clamp((aboard - alight + board) / cap, 0.05, 0.95);
  return { cap, aboard, alight, board, occupancyAfter: after,
    alightAgents: Math.min(alight, cars * 4), boardAgents: Math.min(board, cars * 4) };
}
