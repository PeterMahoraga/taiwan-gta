// Helicopter, fighter jet and airliner flight test (node + Rapier, no browser).
// src/flight.js against a flat ground with a runway-length strip and one
// 60 m tower. Simple autopilots press the same inputs a player would (W/S,
// A/D, Space/Shift, G). Checks take-off, hover, forward flight, turning,
// landing without breaking, the jet's stall, and that hitting the ground or
// the tower wrecks the aircraft. It does NOT show what the screen looks like.
import RAPIER from '@dimforge/rapier3d-compat';
import { Aircraft } from '../src/flight.js';
import { HELI, JET, LINER } from '../src/config/aviation.js';

await RAPIER.init();
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
world.createCollider(RAPIER.ColliderDesc.cuboid(6000, 0.5, 6000).setTranslation(0, -0.5, 0));
world.createCollider(RAPIER.ColliderDesc.cuboid(15, 30, 15).setTranslation(0, 30, 800));   // tower
world.step();
const env = {
  ray(x, y, z, len){ const h = world.castRay(new RAPIER.Ray({ x, y, z }, { x: 0, y: -1, z: 0 }), len, true); return h ? h.timeOfImpact : null; },
  hit(sph){ for (const [x, y, z, r] of sph) if (world.intersectionWithShape({ x, y, z }, { x: 0, y: 0, z: 0, w: 1 }, new RAPIER.Ball(r))) return true; return false; },
};
const DT = 1 / 60;
const run = (a, secs, inp) => { for (let i = 0; i < secs / DT; i++) { a.step(DT, typeof inp === 'function' ? inp(a) : inp, env); if (a.crashed) break; } return a; };
const deg = r => r * 180 / Math.PI;

// ---- helicopter ------------------------------------------------------------
{
  const h = new Aircraft('heli', 0, 1.4, 0, 0); h.engine = true;
  run(h, 10, {});
  check(!h.crashed && h.p.y < 2 && h.contacts >= 3 && h.speed < 0.3, `heli: rotor spins up on the ground and it stays put (${h.p.y.toFixed(2)} m, ${h.speed.toFixed(2)} m/s)`);
  run(h, 8, { up: 1 });
  check(!h.crashed && h.p.y > 25, `heli: Space climbs (8 s -> ${h.p.y.toFixed(1)} m)`);
  const y0 = h.p.y; run(h, 6, {});
  check(Math.abs(h.v.y) < 1.2 && Math.abs(h.p.y - y0) < 8, `heli: no key -> nearly hovers (vertical ${h.v.y.toFixed(2)} m/s)`);
  run(h, 15, { fwd: 1 });
  const vf = Math.hypot(h.v.x, h.v.z);
  check(!h.crashed && vf > 35 && h.p.y > 5, `heli: W flies forward (${(vf * 3.6).toFixed(0)} km/h at ${h.p.y.toFixed(0)} m)`);
  const hd0 = h.heading; run(h, 2, { fwd: 1, turn: 1 });
  let dh = deg(h.heading - hd0); dh = ((dh + 540) % 360) - 180;
  check(dh < -50 && dh > -150 && !h.crashed, `heli: D turns right (${dh.toFixed(0)} deg in 2 s)`);
  // holding S from cruise: it brakes, then backs up, but never fast
  { const b = new Aircraft('heli', 0, 120, 0, 0); b.engine = true; b.rpm = 1; b.air = 1; b.v.set(0, 0, 45);
    let back = 0; for (let i = 0; i < 40 / DT; i++) { b.step(DT, { fwd: -1 }, env); back = Math.max(back, -b.v.dot(THREEV(b))); }
    check(!b.crashed && back < HELI.backMax + 1.5, `heli: holding S from 162 km/h brakes, then backs up no faster than ${(back * 3.6).toFixed(0)} km/h`); }
  // stop, descend, land
  run(h, 20, a => ({ fwd: clamp(-a.v.dot(THREEV(a)) / 12, -1, 1) }));
  const slow = Math.hypot(h.v.x, h.v.z);
  check(slow < 3, `heli: S brakes to a stop in the air (${slow.toFixed(1)} m/s)`);
  let touchVs = null;
  run(h, 120, a => { if (touchVs === null && a.contacts) touchVs = a.v.y; return { up: a.agl > 15 ? -1 : -0.3, fwd: clamp(-a.v.dot(THREEV(a)) / 12, -1, 1) }; });
  check(!h.crashed && h.contacts >= 3, `heli: Shift lets it down and it lands on the skids (crashed: ${h.crashed} ${h.crashReason}, ${touchVs?.toFixed(2)} m/s at touch)`);
  run(h, 3, {});
  check(h.parked, `heli: standing still on the ground after landing (${h.speed.toFixed(2)} m/s)`);
}
function clamp(x, a, b){ return Math.max(a, Math.min(b, x)); }
function THREEV(a){ const { Z } = a.axes(); return Z; }
{
  // into the tower
  const h = new Aircraft('heli', 0, 40, 650, 0); h.engine = true; h.rpm = 1; h.v.set(0, 0, 30);
  run(h, 10, { fwd: 1 });
  check(h.crashed, `heli: flying into the tower wrecks it (${h.crashReason})`);
  // dropped hard
  const d = new Aircraft('heli', 200, 40, 0, 0); d.engine = false; d.rpm = 1;
  run(d, 15, {});
  check(d.crashed, `heli: engine off at 40 m, it drops and breaks on the ground (${d.crashReason})`);
}

// ---- jet -------------------------------------------------------------------
// full throttle, level at 1500 m for 60 s, then a 30 s dive: a game top speed, not Mach 1.4
{ const t = new Aircraft('jet', 0, 1500, 0, 0); t.engine = true; t.throttle = 1; t.gear = 0; t.gearDown = false; t.v.set(0, 0, 150);
  run(t, 60, a => ({ thr: 1, pitch: clamp((a.v.y + (a.p.y - 1500) * 0.05) * 0.3, -1, 1) }));
  const lv = t.speed;
  run(t, 25, a => ({ thr: 1, pitch: clamp((a.v.y + 60) * -0.05 * -1, -1, 1) }));
  check(!t.crashed && lv > 180 && lv < 235, `jet: level top speed ${(lv * 3.6).toFixed(0)} km/h (no supersonic flight over a 2 km city); diving ${(t.speed * 3.6).toFixed(0)} km/h`); }
{
  const j = new Aircraft('jet', 0, 1.95, -2000, 0); j.engine = true;
  run(j, 4, {});
  check(!j.crashed && j.contacts === 3 && j.speed < 0.5, `jet: stands on its 3 wheels with the throttle closed (${j.p.y.toFixed(2)} m)`);
  // take-off roll: full throttle, pull at rotate speed
  let lift = null;
  run(j, 40, a => {
    if (!lift && a.contacts === 0 && a.p.y > 4) lift = a.p.z + 2000;
    if (a.contacts) return { thr: 1, pitch: a.speed > JET.vRotate ? -0.6 : 0 };
    return { thr: 1, pitch: clamp((a.v.y - 25) * 0.08, -1, 1), gear: false };
  });
  check(!j.crashed && lift !== null && lift < 2000, `jet: full throttle and S at ${(JET.vRotate * 3.6).toFixed(0)} km/h lifts off within the runway (${lift?.toFixed(0)} m)`);
  check(j.p.y > 150, `jet: climbs (${j.p.y.toFixed(0)} m after the roll)`);
  run(j, DT, { gear: true }); run(j, 4, a => ({ pitch: clamp(a.v.y * 0.08, -1, 1), thr: 0 }));
  check(j.gear < 0.05, 'jet: G raises the gear');
  // level-ish flight, then a right turn
  const hd0 = j.heading;
  run(j, 6, a => ({ roll: deg(Math.asin(clamp(a.axes().X.y, -1, 1))) < 60 ? 1 : 0, thr: 0.5, pitch: -0.7 }));
  let dh = deg(j.heading - hd0); dh = ((dh + 540) % 360) - 180;
  check(!j.crashed && dh < -30, `jet: D rolls, S pulls round to the right (${dh.toFixed(0)} deg in 6 s)`);
  // level out and slow down, then pull: stall
  run(j, 6, a => ({ roll: clamp(-a.axes().X.y * 3, -1, 1), pitch: clamp(a.v.y / 20, -1, 1), thr: -1 }));
  let maxA = 0, stalled = false;
  run(j, 25, a => { maxA = Math.max(maxA, deg(a.alpha)); stalled ||= a.stalled; return { pitch: -1, roll: clamp(-a.axes().X.y * 3, -1, 1), thr: -1 }; });
  check(stalled && maxA > JET.stall, `jet: slow with the stick held back it stalls (angle of attack up to ${maxA.toFixed(0)} deg, stall at ${JET.stall})`);
}
{
  // landing: approach at 40 m, 80 m/s, gear down; hold a gentle sink, flare, brake
  const j = new Aircraft('jet', 0, 40, -3000, 0); j.engine = true; j.throttle = 0.3; j.v.set(0, -3, 82); j.gearDown = true; j.gear = 1;
  let touch = null, vsTouch = 0;
  run(j, 90, a => {
    if (touch === null && a.contacts > 0) { touch = a.p.z; vsTouch = a.v.y; }
    const sink = a.agl > 12 ? -3.2 : -1.0;
    return { pitch: a.contacts ? 0 : clamp((a.v.y - sink) * 0.25, -1, 1), thr: a.contacts ? (a.speed > 3 ? -1 : 0) : (a.speed < 76 ? 1 : -1), roll: clamp(-a.axes().X.y * 3, -1, 1), brake: a.contacts > 0 };
  });
  check(!j.crashed && touch !== null, `jet: lands on its wheels (touch-down at ${vsTouch.toFixed(2)} m/s vertical; ${j.crashReason})`);
  check(j.speed < 1 && touch !== null && j.p.z - touch < 2600, `jet: brakes to a stop on the runway (${(j.p.z - (touch ?? 0)).toFixed(0)} m after touch-down)`);
}
{
  const j = new Aircraft('jet', 400, 60, 0, 0); j.engine = true; j.throttle = 0.6; j.v.set(0, 0, 100);
  run(j, 10, { pitch: 1 });
  check(j.crashed, `jet: diving into the ground wrecks it (${j.crashReason})`);
  // r15 forgiving: a gentle gear-up arrival scrapes on the belly and
  // stops; it does not explode (steep/banked/fast still wrecks, above)
  const b = new Aircraft('jet', 600, 30, 0, 0); b.engine = true; b.throttle = 0.25; b.v.set(0, -2, 80); b.gearDown = false; b.gear = 0;
  let scraped = false;
  run(b, 60, a => { scraped ||= a.scraping; return scraped ? { pitch: 0, thr: -1 } : { pitch: clamp((a.v.y + 1.5) * 0.25, -1, 1), thr: 0 }; });
  check(!b.crashed && scraped, `jet: gentle gear-up landing scrapes on the belly, no explosion (crashed: ${b.crashed})`);
  check(b.p.y > 0.6 && b.p.y < 2.5 && b.speed < 1.5 && b.parked, `jet: belly landing slides to a stop and the pilot may get out (${b.p.y.toFixed(2)} m, ${b.speed.toFixed(2)} m/s)`);
  const t = new Aircraft('jet', 0, 30, 400, 0); t.engine = true; t.throttle = 0.6; t.v.set(0, 0, 90);
  run(t, 10, a => ({ pitch: clamp((a.v.y) * 0.2, -1, 1) }));
  check(t.crashed, `jet: flying into the tower wrecks it (${t.crashReason})`);
}
// ---- airliner (the one the player can fly) ---------------------------------
{
  const L = new Aircraft('liner', 0, 3.05, -2500, 0); L.engine = true;
  run(L, 5, {});
  check(!L.crashed && L.contacts === 3 && L.speed < 0.5, `liner: stands on its 3 wheels (${L.p.y.toFixed(2)} m)`);
  { const z0 = L.p.z; run(L, 8, { thr: -1 }); const back = z0 - L.p.z;
    check(!L.crashed && back > 10 && back < 30, `liner: Shift at idle backs it away from the gate (${back.toFixed(1)} m in 8 s)`);
    run(L, 4, {}); }
  // the player holds S from rotate speed on: the tail must stay off the runway
  let lift = null, maxPitch = 0;
  run(L, 70, a => {
    maxPitch = Math.max(maxPitch, deg(Math.asin(clamp(a.axes().Z.y, -1, 1))) * (a.contacts ? 1 : 0));
    if (!lift && a.contacts === 0 && a.p.y > 6) lift = a.p.z + 2500;
    if (a.contacts) return { thr: 1, pitch: a.speed > LINER.vRotate ? -1 : 0 };
    return { thr: 1, pitch: clamp((a.v.y - 10) * 0.1, -1, 1), gear: false };
  });
  check(!L.crashed && lift !== null && lift < 2500, `liner: full throttle and S at ${(LINER.vRotate * 3.6).toFixed(0)} km/h lifts off within 2.5 km, Songshan's runway is 2.6 km (${lift?.toFixed(0)} m; ${L.crashReason})`);
  check(!L.crashed && maxPitch < 11, `liner: holding S on the wheels the nose stops at ${maxPitch.toFixed(1)} deg, no tail strike`);
  check(L.p.y > 150, `liner: climbs (${L.p.y.toFixed(0)} m after 70 s)`);
  run(L, DT, { gear: true }); run(L, 10, a => ({ pitch: clamp(a.v.y * 0.1, -1, 1), thr: 0.7 }));
  check(L.gear < 0.05, 'liner: G raises the gear');
  const hd0 = L.heading;
  run(L, 12, a => ({ roll: 1, thr: 0.7, pitch: clamp(a.v.y * 0.1, -1, 1) - 0.3 })); // novice: just hold D
  let dh = deg(L.heading - hd0); dh = ((dh + 540) % 360) - 180;
  check(!L.crashed && dh < -14, `liner: holding D banks (capped) and it turns right (${dh.toFixed(0)} deg in 12 s, bank ${deg(Math.asin(clamp(L.axes().X.y, -1, 1))).toFixed(0)} deg)`);
}
{
  const L = new Aircraft('liner', 0, 45, -3200, 0); L.engine = true; L.throttle = 0.35; L.v.set(0, -3.5, 78); L.gearDown = true; L.gear = 1;
  let touch = null, vsTouch = 0;
  run(L, 120, a => {
    if (touch === null && a.contacts > 0) { touch = a.p.z; vsTouch = a.v.y; }
    const sink = a.agl > 15 ? -3.5 : -1.0;
    return { pitch: a.contacts ? 0 : clamp((a.v.y - sink) * 0.25, -1, 1), thr: a.contacts ? (a.speed > 3 ? -1 : 0) : (a.speed < 76 ? 1 : -1), roll: clamp(-a.axes().X.y * 3, -1, 1), brake: a.contacts > 0 };
  });
  check(!L.crashed && touch !== null, `liner: lands on its wheels (touch-down at ${vsTouch.toFixed(2)} m/s vertical; ${L.crashReason})`);
  check(L.speed < 1 && touch !== null && L.p.z - touch < 2400, `liner: brakes to a stop (${(L.p.z - (touch ?? 0)).toFixed(0)} m after touch-down)`);
}
// ---- r15 novice handling (Peter: 飛機很難開) --------------------------------
// Hands-off level flight, release-to-level, and a full novice circuit for
// jet + liner using only key-style inputs judged from the instruments.
{
  const j = new Aircraft('jet', -800, 500, 0, 0); j.engine = true; j.throttle = 0.55;
  j.gear = 0; j.gearDown = false; j.v.set(0, 0, 110);
  run(j, 20, { thr: 0 });   // no pitch/roll keys at all
  check(!j.crashed && Math.abs(j.p.y - 500) < 45,
    `jet hands-off 20 s: auto-trim holds altitude (${j.p.y.toFixed(0)} m, vy ${j.v.y.toFixed(1)})`);
  // bank with D, then let go: it levels itself
  run(j, 2.5, { roll: 1, thr: 0 });
  const banked = deg(Math.asin(clamp(j.axes().X.y, -1, 1)));
  run(j, 5, { thr: 0 });
  const levelled = deg(Math.asin(clamp(j.axes().X.y, -1, 1)));
  check(banked > 25 && Math.abs(levelled) < 9 && !j.crashed,
    `jet hold D banks ${banked.toFixed(0)}°, releasing A/D levels to ${levelled.toFixed(0)}° by itself`);
}
for (const [kind, y0, vRot, label] of [['jet', 1.95, JET.vRotate, 'jet'], ['liner', 3.05, LINER.vRotate, 'liner']]){
  const a = new Aircraft(kind, kind === 'jet' ? 900 : -900, y0, -2600, 0); a.engine = true;
  let lift = null;
  // novice takeoff: hold Space, pull S past rotate speed, then hands off
  run(a, 45, x => {
    if (!lift && x.contacts === 0 && x.p.y > y0 + 4) lift = x.p.z + 2600;
    if (x.contacts) return { thr: 1, pitch: x.speed > vRot ? -0.7 : 0 };
    return { thr: x.p.y < 260 ? 1 : 0, pitch: x.p.y < 200 ? -0.45 : 0 };
  });
  check(!a.crashed && lift !== null && a.p.y > 180,
    `${label} novice takeoff: lifts off in ${lift?.toFixed(0)} m, climbs to ${a.p.y.toFixed(0)} m`);
  const hd0 = a.heading;
  run(a, kind === 'jet' ? 7 : 14, { roll: 1, thr: 0.2, pitch: -0.25 });  // hold D
  let dh = deg(a.heading - hd0); dh = ((dh + 540) % 360) - 180;
  run(a, 6, { thr: 0 });                                                 // let go
  const bankAfter = deg(Math.asin(clamp(a.axes().X.y, -1, 1)));
  check(!a.crashed && dh < -25 && Math.abs(bankAfter) < 12,
    `${label} novice turn: hold D -> ${dh.toFixed(0)}°, release -> bank ${bankAfter.toFixed(0)}°`);
  // novice landing from a fresh approach, deliberately firm touchdown
  const b = new Aircraft(kind, kind === 'jet' ? 1200 : -1200, 55, -3200, 0);
  b.engine = true; b.throttle = 0.3; b.v.set(0, -4, kind === 'jet' ? 72 : 70);
  b.gearDown = true; b.gear = 1;
  let touchVs = null;
  run(b, 110, x => {
    if (touchVs === null && x.contacts > 0) touchVs = x.v.y;
    const sink = x.agl > 14 ? -4.2 : -2.2;    // firmer than a careful flare
    return { pitch: x.contacts ? 0 : clamp((x.v.y - sink) * 0.22, -1, 1),
      thr: x.contacts ? (x.speed > 3 ? -1 : 0) : (x.speed < (kind === 'jet' ? 66 : 64) ? 1 : -1),
      roll: clamp(-x.axes().X.y * 3, -1, 1), brake: x.contacts > 0 };
  });
  check(!b.crashed && touchVs !== null && b.speed < 1.5,
    `${label} novice landing: firm touchdown ${touchVs?.toFixed(1)} m/s, stops, no wreck`);
}

// ---- r17 ground handling (Peter on Zhongxiao East Rd, fighter at 0 km/h:
// 「我要怎麽退後然後左右轉頭」) ---------------------------------------------
const dhDeg = (a, b) => { let d = deg(a - b); return ((d + 540) % 360) - 180; };
for (const [kind, y0] of [['jet', 1.95], ['liner', 3.05]]) {
  // standstill pivot: A turns the nose left, D right, without moving off
  const a = new Aircraft(kind, kind === 'jet' ? 2000 : -2000, y0, 0, 0); a.engine = true;
  run(a, 2, {});
  const h0 = a.heading, p0 = a.p.clone();
  run(a, 3, { roll: -1 });                       // hold A at a standstill
  const dhA = dhDeg(a.heading, h0);
  check(!a.crashed && dhA > 35 && a.p.distanceTo(p0) < 6,
    `${kind} ground: hold A at standstill pivots nose left ${dhA.toFixed(0)}° in 3 s, moved ${a.p.distanceTo(p0).toFixed(1)} m`);
  const h1 = a.heading;
  run(a, 3, { roll: 1 });                        // hold D
  const dhD = dhDeg(a.heading, h1);
  check(dhD < -35, `${kind} ground: hold D pivots nose right ${dhD.toFixed(0)}° in 3 s`);
  // reverse: hold Shift (thr -1) from a standstill backs up, capped slow
  const z0 = a.p.z, x0 = a.p.x, hd = a.heading;
  let backV = 0;
  run(a, 6, x => { backV = Math.max(backV, -x.v.dot(THREEV(x))); return { thr: -1 }; });
  const movedBack = -((a.p.x - x0) * Math.sin(hd) + (a.p.z - z0) * Math.cos(hd));
  check(!a.crashed && a.pushing && movedBack > 8 && backV < 6,
    `${kind} ground: hold Shift at idle reverses ${movedBack.toFixed(0)} m in 6 s, max ${(backV * 3.6).toFixed(0)} km/h backwards`);
  run(a, 4, { thr: 1 });                         // Space spools up, drives forwards again
  check(a.v.dot(THREEV(a)) > 3, `${kind} ground: Space after reversing drives forwards (${(a.v.dot(THREEV(a)) * 3.6).toFixed(0)} km/h)`);
  // brake: Shift while taxiing forwards stops it (and only then reverses)
  run(a, 12, x => ({ thr: x.v.dot(THREEV(x)) > 0.5 ? -1 : 0 }));
  check(Math.abs(a.v.dot(THREEV(a))) < 1.5, `${kind} ground: Shift brakes the taxi to a stop (${(a.v.dot(THREEV(a)) * 3.6).toFixed(1)} km/h)`);
  // taxi steering while rolling: A/D bend the path
  const b = new Aircraft(kind, kind === 'jet' ? 2400 : -2400, y0, -600, 0); b.engine = true;
  run(b, 10, x => ({ thr: x.speed < 12 ? 1 : -1, roll: x.speed > 6 ? -1 : 0 }));
  check(!b.crashed && dhDeg(b.heading, 0) > 25 && b.speed > 5,
    `${kind} taxi: rolling with A held turns the nose ${dhDeg(b.heading, 0).toFixed(0)}° at ${(b.speed * 3.6).toFixed(0)} km/h`);
}
// rudder in the air: Q/E yaw the nose without banking much
{
  const j = new Aircraft('jet', 0, 600, 0, 0); j.engine = true; j.throttle = 0.5;
  j.gear = 0; j.gearDown = false; j.v.set(0, 0, 100);
  run(j, 3, {});
  const h0 = j.heading;
  run(j, 4, { yaw: 1 });                          // hold E (rudder right)
  const dh = dhDeg(j.heading, h0), bank = Math.abs(deg(Math.asin(clamp(j.axes().X.y, -1, 1))));
  check(!j.crashed && dh < -12 && bank < 25,
    `jet air: E rudder yaws nose right ${dh.toFixed(0)}° in 4 s, bank only ${bank.toFixed(0)}°`);
}
// helicopter on its skids: A/D pivot, S creeps backwards, W forwards
{
  const h = new Aircraft('heli', 3000, 1.4, 0, 0); h.engine = true;
  run(h, 8, {});                                  // rotor up, still on the ground
  const h0 = h.heading;
  run(h, 3, { turn: -1 });
  check(!h.crashed && dhDeg(h.heading, h0) > 30 && h.contacts >= 3,
    `heli ground: hold A pivots nose left ${dhDeg(h.heading, h0).toFixed(0)}° on the skids`);
  const p0 = h.p.clone(), hd = h.heading;
  run(h, 5, { fwd: -1 });
  const back = -((h.p.x - p0.x) * Math.sin(hd) + (h.p.z - p0.z) * Math.cos(hd));
  check(!h.crashed && back > 4 && h.contacts >= 3,
    `heli ground: hold S creeps backwards ${back.toFixed(0)} m on the skids`);
  run(h, 6, { fwd: 1 });
  check(!h.crashed && h.v.dot(THREEV(h)) > 1.5,
    `heli ground: hold W creeps forwards (${(h.v.dot(THREEV(h)) * 3.6).toFixed(0)} km/h)`);
}
console.log(fail ? `${fail} FAILED` : 'ALL PASS');
process.exit(fail ? 1 : 0);
