import { MRT } from './config/mrt.js';
// Trains on the island MRT and light rail lines (public/data/mrt.json, built by
// tools/build-mrt.mjs). No drawing here, so tools/test-mrt.mjs runs it in node.
//
// Each line is one centre line with a track either side of it (trains keep
// right). A train runs out on one track from the first station to the last,
// waits there, crosses to the other track and runs back. So each train moves
// on a loop coordinate v in [0, 2H) with H = distance from the first to the
// last station: v < H out (s = s0 + v), v >= H back (s = s1 - (v - H)).
// Stops are points on that loop; trains accelerate to vmax and brake to stop
// with the train centre on the station. All trains of a line run the same
// timetable, so the spacing they start with stays.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class MrtLine {
  constructor(L, groundAt = () => 0){
    this.id = L.id; this.name = L.name; this.sys = L.sys; this.color = L.color; this.light = L.light;
    this.cars = L.cars; this.carLen = L.carLen; this.groundAt = groundAt;
    const p = L.pts, n = p.length / 3;
    this.n = n; this.x = new Float32Array(n); this.z = new Float32Array(n); this.yb = new Float32Array(n); this.s = new Float32Array(n);
    for (let i = 0; i < n; i++) { this.x[i] = p[i * 3]; this.z[i] = p[i * 3 + 1]; this.yb[i] = p[i * 3 + 2] == null ? NaN : p[i * 3 + 2]; if (i) this.s[i] = this.s[i - 1] + Math.hypot(this.x[i] - this.x[i - 1], this.z[i] - this.z[i - 1]); }
    this.length = this.s[n - 1];
    this.stations = L.stations.map(st => ({ ...st, s: clamp(st.s, 0, this.length) }));
    const s0 = this.stations.length ? this.stations[0].s : 0, s1 = this.stations.length > 1 ? this.stations[this.stations.length - 1].s : this.length;
    this.s0 = s0; this.s1 = s1; this.H = Math.max(1, s1 - s0); this.loop = 2 * this.H;
    // stops on the loop: out (ascending), the far end once, back
    const stops = [];
    for (const st of this.stations) { const v = st.s - s0; if (v > 0.5 && v < this.H - 0.5) stops.push({ v, st, end: false }); }
    const back = [];
    for (const st of this.stations) { const v = this.H + (s1 - st.s); if (v > this.H + 0.5 && v < this.loop - 0.5) back.push({ v, st, end: false }); }
    back.sort((a, b) => a.v - b.v);
    this.stops = [...stops, { v: this.H, st: this.stations[this.stations.length - 1], end: true }, ...back, { v: this.loop, st: this.stations[0], end: true }];
    this.vmax = L.light ? MRT.vmaxLight : MRT.vmax;
    const count = Math.max(1, Math.round(this.loop / MRT.spacing));
    this.trains = [];
    for (let k = 0; k < count; k++) {
      const v = (k / count) * this.loop;
      const tr = { id: this.id + ':' + k, line: this, v, speed: 0, wait: 0, doors: 0, next: 0, at: null };
      tr.next = this.stopAfter(v); this.trains.push(tr);
    }
  }
  stopAfter(v){ for (let i = 0; i < this.stops.length; i++) if (this.stops[i].v > v + 0.01) return i; return 0; }
  // along-line distance and direction of loop coordinate v
  sDir(v){ v = ((v % this.loop) + this.loop) % this.loop; return v < this.H ? [this.s0 + v, 1] : [this.s1 - (v - this.H), -1]; }
  // point at along-line distance s, lateral offset off (right of the +s direction), y on the line
  at(s, off = 0, out = {}){
    if (s < 0 || s > this.length) {          // past a terminus: carry on straight (buffer track)
      const e = s < 0 ? 0 : this.length; this.at(e, off, out);
      out.x += out.dx * (s - e); out.z += out.dz * (s - e); return out;
    }
    let lo = 0, hi = this.n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.s[m] <= s) lo = m; else hi = m; }
    const ds = (this.s[hi] - this.s[lo]) || 1, t = (s - this.s[lo]) / ds;
    const dx = (this.x[hi] - this.x[lo]) / ds, dz = (this.z[hi] - this.z[lo]) / ds;
    const x = this.x[lo] + (this.x[hi] - this.x[lo]) * t, z = this.z[lo] + (this.z[hi] - this.z[lo]) * t;
    // right of the direction (dx,dz) with north = -z and yaw = atan2(dx,dz): (-dz, dx)
    out.x = x - dz * off; out.z = z + dx * off;
    let ya = this.yb[lo], yb = this.yb[hi];
    if (ya < -900 || yb < -900) {            // tunnel: depth under the game's ground
      const g = this.groundAt(out.x, out.z), da = ya < -900 ? -1000 - ya : 0, db = yb < -900 ? -1000 - yb : 0;
      out.y = g - (da + (db - da) * t); out.deck = false; out.tunnel = true; out.dx = dx; out.dz = dz; return out;
    }
    out.tunnel = false;
    if (Number.isNaN(ya) || Number.isNaN(yb)) {
      const g = this.groundAt(out.x, out.z);
      out.y = Number.isNaN(ya) && Number.isNaN(yb) ? g : (Number.isNaN(ya) ? g + (yb - g) * t : ya + (g - ya) * t);
      out.deck = !Number.isNaN(ya) || !Number.isNaN(yb);
    } else { out.y = ya + (yb - ya) * t; out.deck = true; }
    out.dx = dx; out.dz = dz;
    return out;
  }
  update(dt){
    for (const tr of this.trains) this.step(tr, dt);
  }
  step(tr, dt){
    if (tr.wait > 0) {
      tr.wait -= dt; tr.speed = 0;
      const total = tr.at && tr.at.end ? MRT.endDwell : MRT.dwell;
      tr.doors = clamp(Math.min(total - tr.wait, tr.wait) / 2, 0, 1);
      if (tr.wait <= 0) { tr.doors = 0; tr.at = null; if (tr.v >= this.loop - 0.01) tr.v -= this.loop; tr.next = this.stopAfter(tr.v); }
      return;
    }
    const stop = this.stops[tr.next], d = stop.v - tr.v;
    const brake = Math.sqrt(Math.max(0, 2 * MRT.decel * d));
    const target = Math.min(this.vmax, brake);
    tr.speed = target > tr.speed ? Math.min(target, tr.speed + MRT.accel * dt) : target;
    tr.v += Math.max(tr.speed, d > 0.5 ? 0.4 : 0) * dt;
    if (tr.v >= stop.v - 0.05) { tr.v = stop.v; tr.speed = 0; tr.at = stop; tr.wait = stop.end ? MRT.endDwell : MRT.dwell; }
  }
  // poses of the cars of a train: [{x,y,z,yaw,pitch}] head first
  carPoses(tr, out = []){
    const [sc, dir] = this.sDir(tr.v), off = MRT.gauge / 2 * dir, half = (this.cars * this.carLen) / 2, b = this.carLen * 0.33;
    const A = {}, B = {};
    for (let k = 0; k < this.cars; k++) {
      const c = sc + dir * (half - (k + 0.5) * this.carLen);
      this.at(c + dir * b, off, A); this.at(c - dir * b, off, B);
      const o = out[k] || (out[k] = {});
      o.x = (A.x + B.x) / 2; o.z = (A.z + B.z) / 2; o.y = (A.y + B.y) / 2;
      o.yaw = Math.atan2(A.x - B.x, A.z - B.z); o.pitch = Math.atan2(A.y - B.y, Math.hypot(A.x - B.x, A.z - B.z));
    }
    out.length = this.cars;
    return out;
  }
  // a station's point on the line (centre) and its kind (elevated / ground / underground)
  stationPose(st){
    const p = this.at(st.s, 0, {}), g = this.groundAt(p.x, p.z);
    return { x: p.x, y: p.y, z: p.z, dx: p.dx, dz: p.dz, ground: g, kind: p.y - g > 3 ? 'elevated' : p.y < g - 2 ? 'underground' : 'ground' };
  }
}

export class MrtNetwork {
  constructor(data, groundAt){
    this.lines = (data && data.lines || []).filter(L => L.stations.length >= 2).map(L => new MrtLine(L, groundAt));
    this.t = 0;
  }
  update(dt){ this.t += dt; for (const L of this.lines) L.update(dt); }
  get trains(){ return this.lines.flatMap(L => L.trains); }
}
