// node tools/test-mrt.mjs : the island MRT network (src/mrtline.js) runs its
// trains, every station's walk-in access route (src/mrtAccess.js) is
// geometrically continuous, a walker capsule can really walk three of them
// (underground / elevated / ground) on the station colliders, boarding from
// the platform works, passengers exchange at stops, and the NTUT metro
// escalators report the right velocity (src/metro.js escalatorAt).
import { readFileSync } from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
import { MrtNetwork } from '../src/mrtline.js';
import { MRT } from '../src/config/mrt.js';
import { TRAIN } from '../src/config/train.js';
import { layoutStation, accessLocal, pathPoints, bankY, doorUs, boardableLocal, exchangePlan, signagePlan } from '../src/mrtAccess.js';
import { Mrt } from '../src/mrt.js';
import { Metro, stairProfile } from '../src/metro.js';
const data = JSON.parse(readFileSync('public/data/mrt.json', 'utf8'));
const net = new MrtNetwork(data, () => 0);
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };
ok(net.lines.length >= 15, 'lines ' + net.lines.length);
const nst = net.lines.reduce((a, L) => a + L.stations.length, 0);
ok(nst >= 280, 'stations ' + nst);
ok(net.trains.length >= 60, 'trains ' + net.trains.length);
// every train calls at stations in both directions within an hour
const visits = new Map(); const ends = new Map();
for (let t = 0; t < 3600; t += 0.25) {
  net.update(0.25);
  for (const tr of net.trains) {
    if (tr.at && tr.wait > (tr.at.end ? MRT.endDwell : MRT.dwell) - 0.3) visits.set(tr.id, (visits.get(tr.id) || 0) + 1);
    if (tr.at && tr.at.end) ends.set(tr.id, true);
  }
}
const lazy = net.trains.filter(tr => !(visits.get(tr.id) > 3));
ok(lazy.length === 0, 'every train stops at stations in an hour' + (lazy.length ? ': not ' + lazy.map(t => t.id).join(',') : ''));
ok(net.trains.every(tr => ends.get(tr.id)), 'every train reaches a terminus and turns back');
// speeds within limits, cars stay on the line
let maxV = 0, bad = 0;
for (const L of net.lines) for (const tr of L.trains) { maxV = Math.max(maxV, tr.speed); const c = L.carPoses(tr); for (let k = 1; k < c.length; k++) { const d = Math.hypot(c[k].x - c[k - 1].x, c[k].z - c[k - 1].z); if (d > L.carLen * 1.3 || d < L.carLen * 0.6) bad++; } }
ok(maxV <= MRT.vmax + 1e-6, 'top speed ' + maxV.toFixed(1) + ' m/s');
ok(bad === 0, 'car spacing along curves (' + bad + ' off)');
// a station of each kind on the Taipei lines
const kinds = new Set(); const R = net.lines.find(L => L.id === 'BR'); for (const st of R.stations) kinds.add(R.stationPose(st).kind);
ok(kinds.has('elevated'), 'Wenhu line has elevated stations: ' + [...kinds].join(','));
const BL = net.lines.find(L => L.id === 'BL'); const ug = BL.stations.filter(st => BL.stationPose(st).kind === 'underground').length;
ok(ug >= 15, 'Bannan line stations underground: ' + ug + '/' + BL.stations.length);
// ---- walk-in access geometry for every station of every line ---------------
// ground height is synthesised by kind (the test network has groundAt = 0,
// which would put mountain stations hundreds of metres over the street)
{
  const vi = MRT.gauge / 2 + TRAIN.width / 2 + 0.06, vo = vi + MRT.station.platform;
  const seen = { underground: 0, elevated: 0, ground: 0 }, bad = [];
  for (const L of net.lines) for (const st of L.stations) {
    const p = L.stationPose(st), top = p.y + 1.2;
    const groundY = p.kind === 'underground' ? p.y + 14 : p.kind === 'elevated' ? p.y - 8 : p.y;
    const lay = layoutStation({ kind: p.kind, len: L.cars * L.carLen + 8, vi, vo, platformTop: top, groundY, light: L.light });
    seen[p.kind]++;
    for (const side of [1, -1]) {
      const pts = pathPoints(lay, side), dir = Math.sign(top - groundY) || 1;
      let good = Math.abs(pts[pts.length - 1].y - top) < 1e-6 &&
        Math.abs(pts[pts.length - 1].v) > vi && Math.abs(pts[pts.length - 1].v) < vo;
      for (let i = 0; i + 1 < pts.length && good; i++) {
        const dy = (pts[i + 1].y - pts[i].y) * dir;
        const dh = Math.hypot(pts[i + 1].u - pts[i].u, pts[i + 1].v - pts[i].v);
        if (dy < -1e-6) good = false;                       // height monotonic towards the platform
        if (dh > 0.01 && Math.abs(pts[i + 1].y - pts[i].y) / dh > Math.tan(35 * Math.PI / 180)) good = false;
      }
      if (!good) bad.push(`${L.id} ${st.name} ${p.kind} side ${side}`);
    }
    // escalator incline is the standard 30 degrees, never a slide
    for (const bank of lay.banks) for (const seg of bank.segs) {
      const slope = Math.abs(seg.y1 - seg.y0) / Math.max(1e-9, seg.u1 - seg.u0);
      if (slope > 0.01 && (slope < 0.5 || slope > 0.65) && p.kind !== 'ground') bad.push(`${L.id} ${st.name} slope ${slope.toFixed(2)}`);
    }
  }
  ok(seen.underground > 80 && seen.elevated > 80 && seen.ground > 30,
    `access layouts by kind: underground ${seen.underground}, elevated ${seen.elevated}, ground ${seen.ground}`);
  ok(bad.length === 0, 'every station route entrance->escalator->concourse->platform is monotonic, slope sane, ends on the platform' +
    (bad.length ? ': ' + bad.slice(0, 6).join('; ') : ''));
}
// ---- entrance visibility and wayfinding signage for every station --------
// a tall four-face sign pillar at the street entrance, a ground guide, and
// direction / terminus / next-train signs along entrance -> concourse ->
// platform (src/mrtAccess.js signagePlan)
{
  const vi = MRT.gauge / 2 + TRAIN.width / 2 + 0.06, vo = vi + MRT.station.platform;
  const bad = [];
  for (const L of net.lines) for (const st of L.stations) {
    const p = L.stationPose(st), top = p.y + 1.2;
    const groundY = p.kind === 'underground' ? p.y + 14 : p.kind === 'elevated' ? p.y - 8 : p.y;
    const lay = layoutStation({ kind: p.kind, len: L.cars * L.carLen + 8, vi, vo, platformTop: top, groundY, light: L.light });
    const plan = signagePlan(lay), kinds = new Set(plan.map(s => s.kind));
    const pillar = plan.filter(s => s.kind === 'station');
    const need = ['station', 'toPlatform', 'toExit', 'terminusPlus', 'terminusMinus', 'eta'];
    if (p.kind !== 'ground') need.push('escUp', 'escDown', 'toConcourse');
    if (!need.every(k => kinds.has(k))) bad.push(`${L.id} ${st.name} missing ${need.filter(k => !kinds.has(k))}`);
    if (pillar.length !== 4 || new Set(pillar.map(s => s.face)).size !== 4) bad.push(`${L.id} ${st.name} pillar faces ${pillar.length}`);
    if (!pillar.every(s => s.y - groundY >= 5 && s.w >= 5)) bad.push(`${L.id} ${st.name} pillar board too low/small`);
    // pillar inside the building keep-out footprint, clear of the door line
    const P = lay.pillar;
    if (!(P.u > lay.foot.u0 && P.u < lay.foot.u1 && P.v > lay.foot.v0 && P.v < lay.foot.v1))
      bad.push(`${L.id} ${st.name} pillar outside footprint`);
    if (!lay.guide.length || !lay.guide.every(r => r.u1 - r.u0 >= 1 && r.v1 - r.v0 >= 1))
      bad.push(`${L.id} ${st.name} ground guide`);
  }
  ok(bad.length === 0, 'every station has a 4-face sign pillar (boards >=5 m up, >=5 m wide, inside the keep-out), ground guide, and to-platform/to-exit/terminus/next-train signs' +
    (bad.length ? ': ' + bad.slice(0, 6).join('; ') : ''));
  ok(MRT.sign.pillarBoardY + MRT.sign.pillarBoardH >= 6.5, `pillar board top ${(MRT.sign.pillarBoardY + MRT.sign.pillarBoardH).toFixed(2)} m over the street`);
}
// ---- headway: the wait on a platform stays under ~30 s ---------------------
// config spacing/dwell sized for it, trains time-shifted in src/mrt.js so
// they cannot platoon; measured on the simulated arrivals, not the config
{
  ok(MRT.spacing <= 400 && MRT.dwell <= 12, `config spacing ${MRT.spacing} m, dwell ${MRT.dwell} s`);
  const mrt = new Mrt(data, { groundAt: () => 0 });
  ok(mrt.lines.every(L => L.headway <= 30), 'every line headway <= 30 s: max ' +
    Math.max(...mrt.lines.map(L => L.headway)).toFixed(1) + ' s, trains ' + mrt.net.trains.length);
  const watch = {};
  for (const [id, name] of [['BR', '松山機場'], ['BR', '中山國中'], ['BL', '台北車站'], ['KC', '哈瑪星']]) {
    const L = mrt.lines.find(l => l.id === id), st = L.stations.find(s => s.name === name);
    watch[id + name] = { L, st, last: {}, gaps: [], gapsAny: [], lastAny: -1 };
  }
  const S = mrt.stations.find(s => s.st.name === '中山國中');
  let etaMax = 0;
  for (let t = 0; t < 1200; t += 0.5) {
    mrt.net.update(0.5);
    for (const tr of mrt.net.trains) {
      const key = tr.at ? tr.at.st.name + '|' + tr.at.v : null;
      if (key && key !== tr._k) {
        tr._k = key;
        for (const w of Object.values(watch)) if (w.L === tr.line && tr.at.st === w.st && t > 200) {
          const dir = tr.v < w.L.H ? 1 : -1;
          if (w.last[dir] !== undefined) w.gaps.push(t - w.last[dir]);
          w.last[dir] = t;
          if (w.lastAny >= 0) w.gapsAny.push(t - w.lastAny);
          w.lastAny = t;
        }
      } else if (!key) tr._k = null;
    }
    if (t > 200 && Math.round(t * 2) % 2 === 0) etaMax = Math.max(etaMax, mrt.etaAt(S));
  }
  for (const [k, w] of Object.entries(watch))
    ok(Math.max(...w.gaps) <= 34 && Math.max(...w.gapsAny) <= 32,
      `${k} simulated wait: same-direction max gap ${Math.max(...w.gaps).toFixed(0)} s, either direction ${Math.max(...w.gapsAny).toFixed(0)} s`);
  ok(etaMax <= 20, `中山國中 next-train board/HUD eta never over ${etaMax.toFixed(0)} s`);
  // built stations really emit the signage geometry
  mrt.addTo({ add() {} });
  for (const name of ['松山機場', '中山國中']) {
    const st2 = mrt.stations.find(s => s.st.name === name);
    mrt.buildStation(st2);
    ok(st2.signCount >= 35, `${name} (${st2.p.kind}) built signage boards: ${st2.signCount}`);
  }
}
// escalator velocity direction, both kinds
{
  const vi = MRT.gauge / 2 + TRAIN.width / 2 + 0.06, vo = vi + MRT.station.platform;
  const ug = layoutStation({ kind: 'underground', len: 146, vi, vo, platformTop: -12.8, groundY: 0 });
  const el = layoutStation({ kind: 'elevated', len: 62, vi, vo, platformTop: 9.2, groundY: 0 });
  const velAt = (lay, bank, lane) => {
    const u = bank.u0 + (bank.u1 - bank.u0) * 0.22, v = (lane.v0 + lane.v1) / 2;
    const a = accessLocal(lay, u, v, bankY(bank, u));
    return a && a.vel;
  };
  const eDown = velAt(ug, ug.entrance, ug.entrance.lanes[0]);   // street -> concourse, descending
  const eUp = velAt(ug, ug.entrance, ug.entrance.lanes[1]);     // concourse -> street, ascending
  const pDown = velAt(ug, ug.bankPlus, ug.bankPlus.lanes[0]);   // concourse -> platform, descending
  const elUp = velAt(el, el.entrance, el.entrance.lanes[0]);    // street -> concourse, ascending
  ok(eDown && eDown.u > 0 && eDown.y < 0 && eUp && eUp.u < 0 && eUp.y > 0 &&
     pDown && pDown.u > 0 && pDown.y < 0 && elUp && elUp.u > 0 && elUp.y > 0,
     `escalator velocities point along their lanes (ug in ${eDown?.u.toFixed(2)}/${eDown?.y.toFixed(2)}, out ${eUp?.u.toFixed(2)}/${eUp?.y.toFixed(2)}, platform ${pDown?.u.toFixed(2)}/${pDown?.y.toFixed(2)}, elevated ${elUp?.u.toFixed(2)}/${elUp?.y.toFixed(2)})`);
  const stair = accessLocal(ug, (ug.entrance.u0 + ug.entrance.u1) / 2,
    (ug.entrance.lanes[2].v0 + ug.entrance.lanes[2].v1) / 2, bankY(ug.entrance, (ug.entrance.u0 + ug.entrance.u1) / 2));
  ok(stair && stair.zone === 'escalator' && stair.vel === null, 'stair lane beside the escalators has no velocity');
}
// boarding from the platform, pure logic
{
  const vi = MRT.gauge / 2 + TRAIN.width / 2 + 0.06, vo = vi + MRT.station.platform;
  const lay = layoutStation({ kind: 'elevated', len: 146, vi, vo, platformTop: 9.2, groundY: 0 });
  const doorsAt = doorUs(6, 23, (23 - 0.4) / TRAIN.body, 1, TRAIN.doors);
  const d = doorsAt[5];
  const at = (u, v, doors) => boardableLocal(lay, u, v, 9.2, { doors, dir: 1, doorsAt });
  ok(!!at(d.u, vi + 1.5, 1) && !at(d.u, vi + 1.5, 0.4) && !at(d.u, -(vi + 1.5), 1) && !at(doorsAt[0].u - 4.5, vi + 1.5, 1),
    'boardable only in front of an open door on the train\'s platform side');
}
// passenger exchange plans
{
  const mid = exchangePlan(12345, 0.7, false, 6), term = exchangePlan(12345, 0.7, true, 6);
  const again = exchangePlan(12345, 0.7, false, 6);
  ok(mid.alight > 0 && mid.alight < mid.aboard && mid.board > 0 && Math.abs(mid.occupancyAfter - 0.7) > 0.01,
    `ordinary stop exchanges part of the load (off ${mid.alight}/${mid.aboard}, on ${mid.board}, occupancy 0.70 -> ${mid.occupancyAfter.toFixed(2)})`);
  ok(term.alight === term.aboard && term.board > 0, `terminus: everyone off (${term.alight}), fresh load on (${term.board})`);
  ok(JSON.stringify(mid) === JSON.stringify(again), 'exchange plan is deterministic per seed');
}
// NTUT metro escalators (src/metro.js)
{
  const metro = new Metro(JSON.parse(readFileSync('public/data/metro.json', 'utf8')));
  const probe = (stair, t) => {
    const s = stair.len * 0.22, prof = stairProfile(stair);
    let y = stair.yBot;
    for (const g of prof.segs) if (s <= g.s1) { y = g.y0 + (g.y1 - g.y0) * (s - g.s0) / (g.s1 - g.s0); break; }
    const v = [-stair.dir[1], stair.dir[0]];
    return metro.escalatorAt(stair.top[0] + stair.dir[0] * s + v[0] * t, y,
      stair.top[1] + stair.dir[1] * s + v[1] * t);
  };
  const ps = metro.stairs.find(s => s.kind === 'platform'), es = metro.stairs.find(s => s.kind === 'exit');
  const down = probe(ps, -ps.w / 2 + 0.5), up = probe(ps, -ps.w / 2 + 1.5), exitUp = probe(es, -es.w / 2 + 0.5);
  const stairLane = probe(ps, ps.w / 2 - 0.5);
  ok(down && down.vel.y < 0 && up && up.vel.y > 0 && exitUp && exitUp.vel.y > 0 && !stairLane,
    `metro escalatorAt: platform down vy ${down?.vel.y.toFixed(2)}, up vy ${up?.vel.y.toFixed(2)}, exit up vy ${exitUp?.vel.y.toFixed(2)}, stair lane null`);
}

// ---- walk the real colliders: one station of each kind ----------------------
await RAPIER.init();
const FEET = 0.95;
async function walkStation(lineId, kind, groundY, pick) {
  const lineData = data.lines.find(l => l.id === lineId);
  const mrt = new Mrt({ lines: [lineData] }, { groundAt: () => groundY });
  mrt.addTo({ add() {} });
  const cands = mrt.stations.filter(s => s.p.kind === kind && (!pick || pick(s)));
  const S = cands[Math.min(2, cands.length - 1)] || mrt.stations[0];
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const ground = world.createCollider(RAPIER.ColliderDesc.cuboid(600, 0.5, 600)
    .setTranslation(S.p.x, groundY - 0.5, S.p.z));
  mrt.addColliders(RAPIER, world);
  mrt.update(0, { x: S.p.x, y: groundY + 2, z: S.p.z });
  world.step();
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, FEET, 0));
  const col = world.createCollider(RAPIER.Capsule ? RAPIER.ColliderDesc.capsule(0.55, 0.34) : RAPIER.ColliderDesc.capsule(0.55, 0.34), body);
  const ctrl = world.createCharacterController(0.02);
  ctrl.setSlideEnabled(true); ctrl.setMaxSlopeClimbAngle(45 * Math.PI / 180); ctrl.setMinSlopeSlideAngle(50 * Math.PI / 180);
  ctrl.enableAutostep(0.4, 0.25, true); ctrl.enableSnapToGround(0.45);
  const L = mrt.layoutOf(S);
  const results = [];
  for (const side of [1, -1]) {
    const pts = pathPoints(L, side).map(q => S.frame(q.u, q.v, q.y));
    body.setTranslation({ x: pts[0][0], y: pts[0][1] + FEET, z: pts[0][2] }, true);
    body.setNextKinematicTranslation({ x: pts[0][0], y: pts[0][1] + FEET, z: pts[0][2] });
    world.step();
    let vy = 0, low = Infinity, stuck = null;
    for (const [tx, , tz] of pts.slice(1)) {
      const p0 = body.translation();
      const maxF = Math.ceil((Math.hypot(tx - p0.x, tz - p0.z) / 2.2 + 6) * 60);
      let arrived = false;
      for (let f = 0; f < maxF; f++) {
        const p = body.translation(), dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
        if (d < 0.35) { arrived = true; break; }
        const feet = p.y - FEET, acc = mrt.accessAt(p.x, feet, p.z);
        const excl = !!(acc && acc.walkerExcludeGround);
        vy = Math.max(vy - 9.81 / 60, -20); if (ctrl.computedGrounded() && vy < 0) vy = -1.2;
        const sp = 2.4, ev = acc && acc.escalatorVel;
        const desired = { x: dx / d * sp / 60 + (ev ? ev.x / 60 : 0),
          y: vy / 60 + (ev ? ev.y / 60 : 0), z: dz / d * sp / 60 + (ev ? ev.z / 60 : 0) };
        ctrl.computeColliderMovement(col, desired, undefined, undefined,
          excl ? c => c.handle !== ground.handle : undefined);
        const mv = ctrl.computedMovement();
        const ny = excl ? p.y + mv.y : Math.max(groundY + FEET, p.y + mv.y);
        body.setNextKinematicTranslation({ x: p.x + mv.x, y: ny, z: p.z + mv.z });
        world.step();
        low = Math.min(low, body.translation().y - FEET);
      }
      if (!arrived) { const q = body.translation(); stuck = `stuck at (${q.x.toFixed(1)}, ${(q.y - FEET).toFixed(1)}, ${q.z.toFixed(1)}) heading to (${tx.toFixed(1)}, ${tz.toFixed(1)})`; break; }
    }
    const q = body.translation();
    const arrivedOk = !stuck && Math.abs(q.y - FEET - L.platformTop) < 0.4;
    // and back out to the street along the same route (against the
    // escalator lanes the route used, so no one-way collider traps)
    let backOk = false, backStuck = null;
    if (arrivedOk) {
      backOk = true;
      // leave by the escalator lanes that run towards the street
      const exitPts = pathPoints(L, side).map(q => {
        let v = q.v;
        for (const bank of L.banks || []) {
          const lane = bank.lanes.find(l => l.dir === -1);
          if (lane && q.u >= bank.u0 && q.u <= bank.u1 && q.v >= bank.v0 && q.v <= bank.v1) v = (lane.v0 + lane.v1) / 2;
        }
        return S.frame(q.u, v, q.y);
      });
      for (const [tx, , tz] of [...exitPts].reverse().slice(1)) {
        const p0 = body.translation();
        const maxF = Math.ceil((Math.hypot(tx - p0.x, tz - p0.z) / 2.2 + 6) * 60);
        let arrived = false;
        for (let f = 0; f < maxF; f++) {
          const p = body.translation(), dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
          if (d < 0.35) { arrived = true; break; }
          const acc = mrt.accessAt(p.x, p.y - FEET, p.z);
          const excl = !!(acc && acc.walkerExcludeGround);
          vy = Math.max(vy - 9.81 / 60, -20); if (ctrl.computedGrounded() && vy < 0) vy = -1.2;
          const ev = acc && acc.escalatorVel;
          ctrl.computeColliderMovement(col, { x: dx / d * 2.4 / 60 + (ev ? ev.x / 60 : 0),
            y: vy / 60 + (ev ? ev.y / 60 : 0), z: dz / d * 2.4 / 60 + (ev ? ev.z / 60 : 0) },
            undefined, undefined, excl ? c => c.handle !== ground.handle : undefined);
          const mv = ctrl.computedMovement();
          body.setNextKinematicTranslation({ x: p.x + mv.x, y: excl ? p.y + mv.y : Math.max(groundY + FEET, p.y + mv.y), z: p.z + mv.z });
          world.step();
        }
        if (!arrived) { backOk = false; const qq = body.translation(); backStuck = `back stuck at (${qq.x.toFixed(1)}, ${(qq.y - FEET).toFixed(1)}, ${qq.z.toFixed(1)})`; break; }
      }
      backOk = backOk && Math.abs(body.translation().y - FEET - groundY) < 0.45;
    }
    results.push({ side, ok: arrivedOk && backOk, low, feet: q.y - FEET, stuck: stuck || backStuck });
  }
  return { mrt, S, L, results, world };
}
for (const [lineId, kind, groundY, pick] of [['BL', 'underground', 14], ['BR', 'elevated', 0], ['KC', 'ground', 0],
    ['BR', 'underground', 14, s => s.st.name === '松山機場'], ['BR', 'elevated', 0, s => s.st.name === '中山國中']]) {
  const { S, L, results } = await walkStation(lineId, kind, groundY, pick);
  for (const r of results)
    ok(r.ok && r.low > Math.min(groundY, L.platformTop) - 0.7,
      `walk ${kind} ${lineId} ${S.st.name} street -> ${r.side > 0 ? '+v' : '-v'} platform: feet ${r.feet.toFixed(2)} m (platform ${L.platformTop.toFixed(2)}), lowest ${r.low.toFixed(2)} m${r.stuck ? ', ' + r.stuck : ''}`);
}
// boarding / alighting through the Mrt API at a dwelling train
{
  const { mrt, S, L } = await walkStation('BR', 'elevated', 0);
  const line = S.line, tr = line.trains[0];
  const stop = line.stops.find(sp => sp.st === S.st && sp.v < line.H);
  tr.v = stop.v; tr.at = stop; tr.wait = 15; tr.doors = 1; tr.speed = 0;
  const zs = (line.carLen - 0.4) / TRAIN.body;
  const door = doorUs(line.cars, line.carLen, zs, 1, TRAIN.doors)[5];
  const w = S.frame(door.u, L.vi + 0.55, L.platformTop);   // edge walkway, clear of the escalator shaft
  const b = mrt.boardableAt(w[0], w[1], w[2]);
  ok(!!b && b.tr === tr, 'boardableAt finds the dwelling train from the platform: ' + (b && b.label));
  const info = mrt.platformInfoAt(w[0], w[1], w[2]);
  ok(!!info && !!info.dwelling, 'platformInfoAt reports the dwelling train: ' + (info && info.label));
  const boarded = mrt.boardFromPlatform(w[0], w[1], w[2]);
  ok(!!boarded && !!mrt.ride && mrt.ride.tr === tr, 'boardFromPlatform puts the rider in the car');
  const off = mrt.alightToPlatform();
  const acc = off && mrt.accessAt(off.x, off.y, off.z);
  ok(!!off && acc && acc.zone === 'platform' && Math.abs(off.y - L.platformTop) < 0.01,
    `alightToPlatform lands back on the platform (${off && off.name}, y ${off && off.y.toFixed(2)})`);
  const near = mrt.stationInfoNear(mrt.doorOf(S).x, mrt.doorOf(S).z);
  ok(!!near && near.etaSec === 0, 'stationInfoNear at the entrance reports the dwelling train: ' + (near && near.label));
}
// underground shaft holes + building footprint
{
  const mrt = new Mrt({ lines: [data.lines.find(l => l.id === 'BL')] }, { groundAt: () => 14 });
  const holes = mrt.holes();
  ok(holes.length === mrt.stations.length && holes.every(h => h.halfLen > 3 && h.halfWid > 1.5),
    `underground entrance shaft holes exported for every station (${holes.length})`);
  const S = mrt.stations[3], d = mrt.doorOf(S);
  ok(mrt.inStation(d.x, d.z) && !mrt.inStation(d.x + 400, d.z + 400),
    'inStation footprint covers the entrance, not the street 400 m away');
  const near = mrt.holesNear(S.p.x, S.p.z, 5, 100000);
  ok(near.length === 5 && near[0].d < near[4].d, 'holesNear returns the closest shafts first');
}
// every line builds at least one station of each kind it has, and a
// dwelling train really exchanges passengers over time
{
  const mrt = new Mrt(data, { groundAt: () => 0 });
  mrt.addTo({ add() {} });
  let built = 0, tris = 0, meshes = 0;
  for (const L of mrt.lines) {
    const kindsDone = new Set();
    for (const S of mrt.stations.filter(s => s.line === L)) {
      if (kindsDone.has(S.p.kind)) continue;
      kindsDone.add(S.p.kind);
      const g = mrt.buildStation(S); built++;
      g.traverse(o => { if (o.geometry) { meshes++; tris += (o.geometry.index ? o.geometry.index.count : 0) / 3; } });
    }
  }
  ok(built >= 25, `station geometry builds for every line/kind (${built} stations, ${(tris / built / 1000).toFixed(1)}k tris and ${(meshes / built).toFixed(1)} meshes each)`);
  const S = mrt.stations.find(s => s.line.id === 'BR' && s.p.kind === 'elevated');
  let sawExchange = false, serials = 0;
  for (let t = 0; t < 240; t += 0.5) {
    mrt.update(0.5, { x: S.p.x, y: S.layoutOf ? 10 : 10, z: S.p.z });
    if (mrt.exchanges.size) sawExchange = true;
    serials = Math.max(serials, ...S.line.trains.map(tr => tr._paxSerial || 0));
  }
  ok(sawExchange && serials > 0, `passenger exchanges run at stops near the camera (serial reached ${serials})`);
  ok(mrt.steps.count > 0, `animated escalator steps instanced near the camera (${mrt.steps.count})`);
}
// metro escalator steps build and animate
{
  const metro = new Metro(JSON.parse(readFileSync('public/data/metro.json', 'utf8')));
  metro.build(); metro.addTo({ add() {} });
  metro.update(metro.stations[0].c[0], metro.stations[0].c[1]);
  ok(metro.escSteps.count > 200, `metro escalator steps instanced (${metro.escSteps.count})`);
}
console.log(fail ? 'SOME FAILED' : 'ALL PASS'); process.exit(fail ? 1 : 0);
