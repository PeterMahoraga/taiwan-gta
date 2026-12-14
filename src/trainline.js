import { METRO } from './config/metro.js';
import { TRAIN } from './config/train.js';
// MRT lines between the underground stations (no drawing here, so
// tools/test-train.mjs runs it in node).
//
// Per line the platforms are put in order along the line (TRAIN.ends), and
// one centre line is made through them: straight along each platform, a short
// straight stub past each platform end, a smooth curve (cubic Hermite, depth
// eased) to the next platform, and a long straight lead past the first and
// the last platform where trains come from and go to (the map has no more
// stations there). Each line has two tracks, one each side of the centre line,
// as far apart as the island platform needs (trains keep right, so the
// platform is on the train's left). Each track is resampled every metre.
//
// Trains: 6 cars, run at up to vmax, brake to stop with the train centre at
// the platform centre (so its doors meet the platform screen doors, which
// src/metro.js cuts at the same places), open the doors, wait, close and go
// on. A train keeps a gap behind the train ahead. A new train comes out of the
// first lead every headway seconds.

const N = TRAIN.cars, L = N * TRAIN.carLen;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = t => t * t * (3 - 2 * t);

export class TrainLines {
  constructor(data, { prewarm = 400 } = {}){
    this.tracks = []; this.trains = []; this.t = 0; this.nextId = 1;
    const byLine = new Map();
    for(const p of data.platforms){ if(!TRAIN.ends[p.line]) continue; if(!byLine.has(p.line)) byLine.set(p.line, []); byLine.get(p.line).push(p); }
    for(const [line, plats] of byLine){
      if(plats.length < 2) continue;
      const D = TRAIN.ends[line].dir;
      plats.sort((a, b) => (a.c[0] * D[0] + a.c[1] * D[1]) - (b.c[0] * D[0] + b.c[1] * D[1]));
      const centre = this.centreLine(plats);
      for(const dir of [1, -1]) this.tracks.push(this.track(line, dir, plats, centre));
    }
    for(const tr of this.tracks) tr.next = -prewarm + (tr.dir > 0 ? 0 : TRAIN.headway / 2);
    this.t = -prewarm;
    while(this.t < 0) this.update(0.25);
  }

  // ---- geometry -----------------------------------------------------------
  // plat.u turned to point along the line (from the first platform towards the last)
  orient(plats){
    return plats.map((p, i) => {
      const q = plats[i + 1] || plats[i - 1], d = plats[i + 1] ? [q.c[0] - p.c[0], q.c[1] - p.c[1]] : [p.c[0] - q.c[0], p.c[1] - q.c[1]];
      const sg = p.u[0] * d[0] + p.u[1] * d[1] >= 0 ? 1 : -1;
      return { p, u: [p.u[0] * sg, p.u[1] * sg], sg, off: p.w / 2 + METRO.track.bed / 2 };
    });
  }
  // samples [{x,z,y,off}] of the line's centre (y = platform floor level)
  centreLine(plats){
    const O = this.orient(plats), out = [];
    const straight = (a, b, y, off) => { const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5));
      for(let i = out.length ? 1 : 0; i <= n; i++){ const t = i / n; out.push({ x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, y, off }); } };
    const at = (o, k) => [o.p.c[0] + o.u[0] * k, o.p.c[1] + o.u[1] * k];
    const f = O[0];
    straight(at(f, -f.p.len / 2 - TRAIN.lead), at(f, f.p.len / 2 + TRAIN.stub), f.p.y, f.off);
    for(let i = 0; i + 1 < O.length; i++){
      const a = O[i], b = O[i + 1], P0 = at(a, a.p.len / 2 + TRAIN.stub), P1 = at(b, -b.p.len / 2 - TRAIN.stub);
      const k = Math.hypot(P1[0] - P0[0], P1[1] - P0[1]), m0 = [a.u[0] * k, a.u[1] * k], m1 = [b.u[0] * k, b.u[1] * k];
      const n = Math.ceil(k / 0.5);
      for(let j = 1; j <= n; j++){
        const t = j / n, t2 = t * t, t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2, e = smooth(t);
        out.push({ x: h00 * P0[0] + h10 * m0[0] + h01 * P1[0] + h11 * m1[0], z: h00 * P0[1] + h10 * m0[1] + h01 * P1[1] + h11 * m1[1],
          y: a.p.y + (b.p.y - a.p.y) * e, off: a.off + (b.off - a.off) * e });
      }
      const last = i + 2 === O.length;
      straight(P1, at(b, b.p.len / 2 + (last ? TRAIN.lead : TRAIN.stub)), b.p.y, b.off);
    }
    return { pts: out, O };
  }
  // one track: the centre line moved off to the right of the way trains run
  // on it, resampled every metre (x, y = platform floor level, z, right normal)
  track(line, dir, plats, { pts, O }){
    const src = dir > 0 ? pts : [...pts].reverse(), raw = [];
    for(let i = 0; i < src.length; i++){
      const a = src[Math.max(0, i - 1)], b = src[Math.min(src.length - 1, i + 1)];
      let tx = b.x - a.x, tz = b.z - a.z; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      raw.push([src[i].x - tz * src[i].off, src[i].y, src[i].z + tx * src[i].off]);
    }
    // arc length and resample
    const acc = [0]; for(let i = 1; i < raw.length; i++) acc.push(acc[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][2] - raw[i - 1][2]));
    const len = acc[acc.length - 1], n = Math.floor(len) + 1;
    const X = new Float64Array(n + 1), Y = new Float64Array(n + 1), Z = new Float64Array(n + 1);
    for(let i = 0, j = 0; i <= n; i++){
      const s = Math.min(i, len); while(j < acc.length - 2 && acc[j + 1] < s) j++;
      const t = (s - acc[j]) / ((acc[j + 1] - acc[j]) || 1);
      X[i] = raw[j][0] + (raw[j + 1][0] - raw[j][0]) * t; Y[i] = raw[j][1] + (raw[j + 1][1] - raw[j][1]) * t; Z[i] = raw[j][2] + (raw[j + 1][2] - raw[j][2]) * t;
    }
    const tr = { line, dir, len, X, Y, Z, stops: [], next: 0 };
    // stops: the train centre at the platform centre, beside the platform
    const ords = dir > 0 ? O : [...O].reverse();
    for(const o of ords){
      const p = o.p, side = o.sg * dir;                         // which side of the platform (along p's own v)
      const v = [-p.u[1], p.u[0]], off = o.off, q = [p.c[0] + v[0] * off * side, p.c[1] + v[1] * off * side];
      tr.stops.push({ s: this.project(tr, q), station: p.station, line, side, key: `${p.station}|${line}|${side}`, y: p.y, p });
    }
    tr.dest = dir > 0 ? TRAIN.ends[line].plus : TRAIN.ends[line].minus;
    tr.name = (METRO.lines[line]?.name || line);
    return tr;
  }
  project(tr, q){
    let best = 0, bd = Infinity;
    for(let i = 0; i < tr.X.length; i++){ const d = (tr.X[i] - q[0]) ** 2 + (tr.Z[i] - q[1]) ** 2; if(d < bd){ bd = d; best = i; } }
    // refine on the neighbouring segments
    let s = best, e = Infinity;
    for(const i of [best - 1, best]){ if(i < 0 || i + 1 >= tr.X.length) continue;
      const ax = tr.X[i], az = tr.Z[i], bx = tr.X[i + 1] - ax, bz = tr.Z[i + 1] - az, ll = bx * bx + bz * bz;
      const t = clamp(((q[0] - ax) * bx + (q[1] - az) * bz) / ll, 0, 1), dx = ax + bx * t - q[0], dz = az + bz * t - q[1];
      if(dx * dx + dz * dz < e){ e = dx * dx + dz * dz; s = i + t; } }
    return s;
  }
  // point on a track at s (metres), extrapolated past the ends
  at(tr, s){
    const n = tr.X.length - 1;
    if(s < 0){ const k = s; return [tr.X[0] + (tr.X[1] - tr.X[0]) * k, tr.Y[0], tr.Z[0] + (tr.Z[1] - tr.Z[0]) * k]; }
    if(s > n){ const k = s - n; return [tr.X[n] + (tr.X[n] - tr.X[n - 1]) * k, tr.Y[n], tr.Z[n] + (tr.Z[n] - tr.Z[n - 1]) * k]; }
    const i = Math.min(n - 1, Math.floor(s)), t = s - i;
    return [tr.X[i] + (tr.X[i + 1] - tr.X[i]) * t, tr.Y[i] + (tr.Y[i + 1] - tr.Y[i]) * t, tr.Z[i] + (tr.Z[i + 1] - tr.Z[i]) * t];
  }

  // ---- running --------------------------------------------------------------
  spawn(tr){
    const t = { id: this.nextId++, track: tr, s: L / 2, v: TRAIN.vmax, mode: 'run', stop: 0, timer: 0, door: 0, aboard: false };
    this.trains.push(t); return t;
  }
  update(dt){
    this.t += dt;
    for(const tr of this.tracks){
      while(this.t >= tr.next){
        const busy = this.trains.some(t => t.track === tr && t.s - L / 2 < L + TRAIN.gapBehind + 60);
        if(!busy) this.spawn(tr);
        tr.next += TRAIN.headway;
      }
    }
    for(const t of this.trains){
      const ahead = this.trains.filter(o => o.track === t.track && o.s > t.s).sort((a, b) => a.s - b.s)[0];
      this.step(t, dt, ahead ? ahead.s - L - TRAIN.gapBehind : Infinity);
    }
    this.trains = this.trains.filter(t => t.s - L / 2 <= t.track.len + 1);
  }
  // one train, dt seconds; limit = furthest s its centre may reach
  step(t, dt, limit = Infinity){
    const D = TRAIN.dwell, dT = TRAIN.doorTime, closeAt = D - dT - 0.5;
    if(t.mode === 'dwell' || t.mode === 'hold'){
      t.timer += dt;
      // the player is aboard and there is no further station on the map: keep the doors open
      if(t.aboard && t.stop + 1 >= t.track.stops.length && t.timer >= closeAt){ t.timer = closeAt; t.mode = 'hold'; }
      else if(t.mode === 'hold') t.mode = 'dwell';
      t.door = t.timer < closeAt ? clamp((t.timer - 0.8) / dT, 0, 1) : clamp((D - 0.5 - t.timer) / dT, 0, 1);
      if(t.timer >= D){ t.mode = 'run'; t.stop++; t.door = 0; t.v = 0; }
      return;
    }
    const st = t.track.stops[t.stop], sStop = st ? st.s : Infinity;
    const d = Math.min(sStop, limit) - t.s;
    const vt = Math.min(TRAIN.vmax, Math.sqrt(2 * TRAIN.decel * Math.max(0, d)));
    t.v = t.v < vt ? Math.min(vt, t.v + TRAIN.accel * dt) : vt;
    t.s = Math.min(t.s + t.v * dt, sStop, Math.max(t.s, limit));
    if(st && sStop - t.s < 0.02 && t.v < 0.6){ t.s = sStop; t.v = 0; t.mode = 'dwell'; t.timer = 0; }
  }
  // seconds until a train stands at stop i of a track (0 if one is there now),
  // or null if none is coming within 5 minutes
  eta(tr, i){
    let best = null;
    for(const t of this.trains){
      if(t.track !== tr || t.stop > i) continue;
      if(t.stop === i && t.mode !== 'run') return 0;
      const c = { ...t, aboard: false }; let time = 0;
      while(time < 300){ this.step(c, 0.5); time += 0.5; if(c.stop === i && c.mode !== 'run'){ break; } }
      if(c.stop === i && c.mode !== 'run' && (best === null || time < best)) best = time;
    }
    const nextSpawn = tr.next - this.t;
    if(best === null && nextSpawn < 300){
      // a train not yet out of the lead: its run from the lead start
      const c = { s: L / 2, v: TRAIN.vmax, mode: 'run', stop: 0, timer: 0, door: 0, track: tr }; let time = nextSpawn;
      while(time < 300){ this.step(c, 0.5); time += 0.5; if(c.stop === i && c.mode !== 'run') break; }
      if(c.stop === i && c.mode !== 'run') best = time;
    }
    return best;
  }

  // ---- cars and doors -------------------------------------------------------
  // car k (0 = the leading car): centre, unit forward (x,y,z), left (x,z)
  carPose(t, k){
    const sc = t.s + ((N - 1) / 2 - k) * TRAIN.carLen;
    const f = this.at(t.track, sc + TRAIN.bogie), r = this.at(t.track, sc - TRAIN.bogie);
    let fx = f[0] - r[0], fy = f[1] - r[1], fz = f[2] - r[2]; const l = Math.hypot(fx, fy, fz) || 1; fx /= l; fy /= l; fz /= l;
    const h = Math.hypot(fx, fz) || 1;
    return { x: (f[0] + r[0]) / 2, y: (f[1] + r[1]) / 2, z: (f[2] + r[2]) / 2, fx, fy, fz, lx: fz / h, lz: -fx / h, yaw: Math.atan2(fx, fz) };
  }
  // car k's local point (x to the left, y up from the car floor, z forward) in the world
  local(t, k, x, y, z, pose = this.carPose(t, k)){
    return [pose.x + pose.lx * x + pose.fx * z, pose.y + y + pose.fy * z, pose.z + pose.lz * x + pose.fz * z];
  }
  // a point along the whole train (zt from the train centre, forward +)
  // -> car index and car-local z
  carAt(zt){
    const k = clamp(Math.round((N - 1) / 2 - zt / TRAIN.carLen), 0, N - 1);
    return { k, z: zt - ((N - 1) / 2 - k) * TRAIN.carLen };
  }
  // train-frame z of every door (both sides use the same places)
  doorZs(){
    const out = [];
    for(let k = 0; k < N; k++) for(const d of TRAIN.doors) out.push(((N - 1) / 2 - k) * TRAIN.carLen + d);
    return out;
  }
  // the open door nearest to a walker standing on a platform (feet x,y,z)
  nearestOpenDoor(x, y, z){
    let best = null;
    for(const t of this.trains){
      if(t.mode === 'run' || t.door < 0.9) continue;
      const st = t.track.stops[t.stop]; if(!st || Math.abs(y - st.y) > 1.2) continue;
      for(const zt of this.doorZs()){
        const { k, z: zl } = this.carAt(zt), q = this.local(t, k, METRO.track.bed / 2, 0, zl);
        const d = Math.hypot(q[0] - x, q[2] - z);
        if(d < TRAIN.board && (!best || d < best.d)) best = { d, train: t, zt };
      }
    }
    return best;
  }
  // where a walker gets off: on the platform in front of the nearest door
  alightPoint(t, zt){
    let bz = 0, bd = Infinity; for(const d of this.doorZs()) if(Math.abs(d - zt) < bd){ bd = Math.abs(d - zt); bz = d; }
    const { k, z } = this.carAt(bz), pose = this.carPose(t, k), q = this.local(t, k, METRO.track.bed / 2 + 1.1, 0, z, pose);
    return { x: q[0], y: q[1], z: q[2], yaw: Math.atan2(pose.lx, pose.lz), zt: bz };
  }
  // text for the screen while riding
  rideLabel(t){
    const tr = t.track, st = tr.stops[t.stop];
    const head = `${tr.name} 往${tr.dest}`;
    if(t.mode === 'hold') return `${head}｜地圖只到這一站，按 E 下車`;
    if(t.mode === 'dwell') return `${head}｜${st.station}站${t.door > 0.9 ? '，按 E 下車' : ''}`;
    return st ? `${head}｜下一站 ${st.station}` : `${head}｜駛離地圖範圍`;
  }
}
export const TRAIN_LEN = L;
