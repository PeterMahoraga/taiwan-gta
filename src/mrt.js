import { withFill } from './fill.js';
import * as THREE from 'three';
import { MRT } from './config/mrt.js';
import { TRAIN } from './config/train.js';
import { MrtNetwork } from './mrtline.js';
import { buildCar, buildLeaf, C as CARC, Y as CARY } from './train.js';
import { Passengers, carLayout } from './passengers.js';
import { Geo, frame, lbox, COL, lin, LIFT, HW, IN, stationLayout, buildStation, stationColliders, escalatorTexture, toLocal, doorUs } from './mrtStation.js';
// The island MRT and light rail (data/mrt.json from tools/build-mrt.mjs,
// trains run by src/mrtline.js): drawing the cars with passengers, the
// stations (elevated, ground and underground), the viaducts the island tiles
// leave out (the city block), and riding.
//
// Cars reuse the car of the underground trains (src/train.js buildCar),
// stretched to each line's car length; instanced, so all trains are a few draw
// calls. Stations are built when the camera comes within MRT.stationWithin
// and dropped past 1.5 times that.
//
// Stations are walkable (src/mrtStation.js): from the street exits by
// escalator or stairs to the platform. A walker on the platform steps into a
// standing train through an open door; W/A/S/D walk in the car; walking out of
// an open door, or E while the doors are open, gets off onto the platform.
// E within MRT.boardRadius of a station's street door still works as a shortcut:
// it waits on the platform for the next train and gets on it. In a tunnel a
// tunnel shell is drawn round the train and the outside goes dark.

const STATION_WITHIN = 1700;
// the line as people say it: the system's name only where the line's name lacks it
const lineName = L => L.name.startsWith(L.sys) ? L.name : L.sys + L.name;
// ---- station name boards: one atlas for all stations -----------------------
const CELL_W = 256, CELL_H = 64, COLS = 8;
function nameAtlas(entries){
  if (typeof document === 'undefined') return null;
  const rows = Math.ceil(entries.length / COLS), cv = document.createElement('canvas');
  cv.width = CELL_W * COLS; cv.height = CELL_H * rows;
  const g = cv.getContext('2d');
  entries.forEach((e, i) => {
    const x = (i % COLS) * CELL_W, y = Math.floor(i / COLS) * CELL_H;
    g.fillStyle = '#1d2329'; g.fillRect(x, y, CELL_W, CELL_H);
    g.fillStyle = '#' + e.color.toString(16).padStart(6, '0'); g.fillRect(x, y, 22, CELL_H); g.fillRect(x, y + CELL_H - 6, CELL_W, 6);
    g.fillStyle = '#ffffff'; g.font = 'bold 30px "Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif'; g.textBaseline = 'middle';
    let fs = 30; while (g.measureText(e.name).width > CELL_W - 40 && fs > 14) { fs -= 2; g.font = `bold ${fs}px "Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif`; }
    g.fillText(e.name, x + 32, y + CELL_H / 2 - 4);
  });
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return { tex: t, uv: i => { const x = (i % COLS) / COLS, y = Math.floor(i / COLS), r = cv.height / CELL_H; return [x, 1 - (y + 1) / r, x + 1 / COLS, 1 - y / r]; } };
}

export class Mrt {
  // groundAt(x,z): the game's ground; cityRect(x,z): where the island tiles
  // draw no viaducts; skipStation(line, st, x, z): stations another system covers
  constructor(data, { groundAt, groundReady = () => true, cityRect = () => false, skipStation = () => false } = {}){
    this.net = new MrtNetwork(data, groundAt);
    this.groundAt = groundAt; this.groundReady = groundReady; this.cityRect = cityRect;
    this.group = new THREE.Group(); this.group.name = 'mrt';
    this.ride = null; this.wait = null; this.inTunnel = false;
    // stations, each with its street door
    this.stations = [];
    for (const L of this.net.lines) for (const st of L.stations) {
      const p = L.stationPose(st);
      if (skipStation(L, st, p.x, p.z)) continue;
      this.stations.push({ line: L, st, p, built: null, idx: this.stations.length });
    }
    this.pose = []; this._m = new THREE.Matrix4(); this._n = new THREE.Matrix4();
    this._X = new THREE.Vector3(); this._Y = new THREE.Vector3(); this._Z = new THREE.Vector3();
  }
  addTo(scene){
    const lam = () => withFill(new THREE.MeshLambertMaterial({ vertexColors: true }), MRT.fill);
    this.mats = {
      s: lam(), lit: new THREE.MeshBasicMaterial({ vertexColors: true }),
      glass: new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }),
    };
    const et = escalatorTexture();
    this.mats.esc = withFill(new THREE.MeshLambertMaterial({ vertexColors: true, map: et }), MRT.fill);
    this.mats.escLit = new THREE.MeshBasicMaterial({ vertexColors: true, map: et });
    this.escTex = et;
    const atlas = nameAtlas(this.stations.map(s => ({ name: s.st.name, color: s.line.color })));
    this.atlas = atlas;
    if (atlas) this.mats.sign = new THREE.MeshBasicMaterial({ map: atlas.tex, vertexColors: true });
    this.buildCars(); this.buildTunnelShell(); this.buildCityViaducts();
    scene.add(this.group);
  }
  // ---- cars ------------------------------------------------------------------
  buildCars(){
    const opaque = withFill(new THREE.MeshLambertMaterial({ vertexColors: true }), MRT.fill);
    const stripe = withFill(new THREE.MeshLambertMaterial({ vertexColors: true }), MRT.fill);
    const glass = new THREE.MeshLambertMaterial({ vertexColors: true, color: 0x6f8794, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide });
    this.carSets = [];
    for (const cab of [1, 0, -1]) {
      const B = buildCar(cab), n = cab === 0 ? 900 : 260, set = { cab, list: [], n };
      for (const [k, mat] of [['o', opaque], ['stripe', stripe], ['glass', glass]]) {
        const g = B.geometry(k); if (!g) continue; g.computeVertexNormals();
        const m = new THREE.InstancedMesh(g, mat, n); m.count = 0; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.name = 'mrt-car-' + cab + '-' + k;
        if (k === 'stripe') m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
        set.list.push(m); this.group.add(m);
      }
      this.carSets.push(set);
    }
    const dw = TRAIN.doorWidth / 2, L = buildLeaf(dw, TRAIN.doorHeight, 0.03, CARC.body, CARC.wall, [CARY.win0, CARY.win1, dw / 2 - 0.08]);
    this.leafN = 5000; this.leaves = [];
    for (const [k, mat] of [['o', opaque], ['glass', glass]]) {
      const g = L.geometry(k); g.computeVertexNormals();
      const m = new THREE.InstancedMesh(g, mat, this.leafN); m.count = 0; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.name = 'mrt-door-' + k;
      this.leaves.push(m); this.group.add(m);
    }
    this.pax = new Passengers(6000); this.group.add(this.pax.group); this.paxLayouts = new Map();
  }
  // car frame matrix (floor centre, +z forward); scaled = stretched to the line's car
  carMatrix(L, c, scaled, out){
    const cp = Math.cos(c.pitch), Z = this._Z.set(Math.sin(c.yaw) * cp, Math.sin(c.pitch), Math.cos(c.yaw) * cp);
    const X = this._X.set(Math.cos(c.yaw), 0, -Math.sin(c.yaw)), Y = this._Y.crossVectors(Z, X);
    if (scaled) { const zs = (L.carLen - 0.4) / TRAIN.body, xs = MRT.width / TRAIN.width, ys = L.light ? MRT.lightHeight / MRT.height : 1;
      out.makeBasis(X.multiplyScalar(xs), Y.multiplyScalar(ys), Z.multiplyScalar(zs)); X.divideScalar(xs); Y.divideScalar(ys); Z.divideScalar(zs); }
    else out.makeBasis(X, Y, Z);
    out.setPosition(c.x, c.y + LIFT, c.z);
    return out;
  }
  drawCars(cam){
    const counts = [0, 0, 0], col = new THREE.Color(), m = this._m, n = this._n;
    const lm = this._lm || (this._lm = new THREE.Matrix4()), lp = this._lp || (this._lp = new THREE.Vector3());
    let nl = 0; this.pax.begin();
    const R = this.ride, near2 = MRT.drawWithin * MRT.drawWithin;
    for (const L of this.net.lines) {
      col.setHex(L.color);
      const zs = (L.carLen - 0.4) / TRAIN.body, half = L.cars * L.carLen / 2 + 60;
      for (const tr of L.trains) {
        const [sc] = L.sDir(tr.v), mid = L.at(sc, 0, this._mid || (this._mid = {}));
        const dd = (mid.x - cam.x) ** 2 + (mid.z - cam.z) ** 2, ridden = R && R.tr === tr;
        if (!ridden && dd > (MRT.drawWithin + half) ** 2) continue;
        // in a tunnel: only drawn while riding (the tunnel shell is round the ridden train)
        if (!ridden && mid.tunnel && !((this.inTunnel || this.underCam) && dd < 500 * 500)) continue;
        const poses = L.carPoses(tr, tr._poses || (tr._poses = []));
        const close = dd < 420 * 420;
        for (let k = 0; k < poses.length; k++) {
          const c = poses[k], type = k === 0 ? 0 : k === poses.length - 1 ? 2 : 1, set = this.carSets[type];
          if (counts[type] >= set.n) continue;
          this.carMatrix(L, c, true, m);
          const idx = counts[type]++;
          for (const mesh of set.list) { mesh.setMatrixAt(idx, m); if (mesh.instanceColor) mesh.setColorAt(idx, col); }
          if (!close && !ridden) continue;
          this.carMatrix(L, c, false, n);
          // passengers (light rail cars: half as many)
          const key = tr.id + ':' + k; let lay = this.paxLayouts.get(key);
          if (!lay) { let h = 0; for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
            const f = L.light ? 0.5 : 1; lay = carLayout(h, type === 0 ? 1 : type === 2 ? -1 : 0, zs, Math.round(MRT.passengers.seated * f), Math.round(MRT.passengers.standing * f));
            this.paxLayouts.set(key, lay); }
          this.pax.add(n, lay);
          // door leaves: the platform side (left of the car frame, -x) opens at a station
          if (nl + TRAIN.doors.length * 4 > this.leafN) continue;
          const lw = TRAIN.doorWidth / 2;
          for (const s of [-1, 1]) {
            const f = s < 0 ? tr.doors : 0, x = s * (HW - 0.04);
            for (const dz of TRAIN.doors) for (const e of [-1, 1]) {
              const z = dz * zs + e * (lw / 2 + f * lw * 0.97);
              lp.set(x, 0, z); lm.makeRotationY(s > 0 ? 0 : Math.PI).setPosition(lp); lm.premultiply(n);
              for (const mesh of this.leaves) mesh.setMatrixAt(nl, lm);
              nl++;
            }
          }
        }
      }
    }
    for (let i = 0; i < 3; i++) for (const mesh of this.carSets[i].list) { mesh.count = counts[i]; mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true; }
    for (const mesh of this.leaves) { mesh.count = nl; mesh.instanceMatrix.needsUpdate = true; }
    this.pax.end();
    this.carCount = counts[0] + counts[1] + counts[2];
  }
  _rot(m){ const r = this._r || (this._r = new THREE.Matrix4()); r.extractRotation(m); return r; }
  // ---- viaducts in the city block (the island tiles leave it out) -----------
  buildCityViaducts(){
    const G = new Geo();
    for (const L of this.net.lines) {
      let run = [];
      const flush = () => {
        if (run.length > 1) for (let i = 0; i + 1 < run.length; i++) {
          const a = run[i], b = run[i + 1], F = frame(a[0], a[1], b[0] - a[0], b[1] - a[1]), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          lbox(G, 's', F, -0.05, len + 0.05, -3.9, 3.9, a[2] - 1.5, a[2] + 0.15, COL.concrete);
          for (const v of [-3.9, 3.9]) lbox(G, 's', F, 0, len, v - 0.25, v + 0.25, a[2] + 0.15, a[2] + 1.1, COL.slab, false, { bottom: true });
          for (const v of [-1.95, 1.95]) for (const r of [-0.72, 0.72]) lbox(G, 's', F, 0, len, v + r - 0.05, v + r + 0.05, a[2] + 0.15, a[2] + 0.34, COL.steel, false, { bottom: true });
          if (i % 4 === 0) { const g = this.groundAt(a[0], a[1]); lbox(G, 's', F, -0.8, 0.8, -1.2, 1.2, g - 0.5, a[2] - 1.5, COL.concrete, false, { top: true }); }
        }
        run = [];
      };
      for (let i = 0; i < L.n; i++) {
        const y = L.yb[i], el = !Number.isNaN(y) && y > -900 && y - this.groundAt(L.x[i], L.z[i]) > 2.5;
        if (el && this.cityRect(L.x[i], L.z[i])) run.push([L.x[i], L.z[i], y]); else flush();
      }
      flush();
    }
    for (const m of G.meshes({ s: this.mats.s })) this.group.add(m);
  }
  // ---- stations ----------------------------------------------------------------
  // Station layout, meshes and colliders: src/mrtStation.js. Built within
  // STATION_WITHIN of the camera, dropped past 1.5 times that.
  setPhysics(RAPIER, world){ this.RAPIER = RAPIER; this.world = world; }
  // The layout takes the street heights where the island tiles have them; laid
  // out on the coarse overview before, it is laid out again (not while built)
  // once the tiles round the station are in.
  layout(S){
    if (S.lay && !S.lay.exact && !S.built && this.exactGround(S)) { S.lay = null; S.p.ground = undefined; S.door = null; }
    if (S.p.ground === undefined) S.p.ground = this.groundAt(S.p.x, S.p.z);
    if (!S.lay) { const lay = stationLayout(S, this.groundAt); lay.exact = this.exactGround(S); }
    return S.lay;
  }
  exactGround(S){
    const l = Math.hypot(S.p.dx, S.p.dz) || 1, dx = S.p.dx / l, dz = S.p.dz / l;
    for (const u of [-160, 0, 160]) for (const v of [-25, 25]) if (!this.groundReady(S.p.x + dx * u - dz * v, S.p.z + dz * u + dx * v)) return false;
    return true;
  }
  buildStationMeshes(S){
    const lay = this.layout(S);
    const b = buildStation(S, { uv: this.atlas ? this.atlas.uv(S.idx) : null, color: S.line.color, mats: this.mats });
    const group = new THREE.Group(); group.name = 'mrt-station-' + S.st.name;
    for (const m of b.meshes) group.add(m);
    for (const q of b.psd) { q.group = new THREE.Group(); for (const m of q.meshes) q.group.add(m); group.add(q.group); }
    if (this.world) b.phys = stationColliders(this.RAPIER, this.world, lay, b);
    b.group = group; b.doorUs = doorUs(S.line);
    return b;
  }
  dropStation(S){
    const b = S.built; this.group.remove(b.group); b.group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    if (b.phys) { for (const c of b.phys.list) this.world.removeCollider(c, false); this.world.removeRigidBody(b.phys.body); }
    this.crowdDrop(S); S.built = null;
  }
  // street door of a station (where its entrance meets the street; known without building it)
  doorOf(S){
    if (S.door) return S.door;
    const lay = this.layout(S), e = lay.exits.find(x => x.s === 1) || lay.exits[0], P = e.path;
    const d = lay.F(e.door[0], e.door[1], 0), a = lay.F(...P[P.length - 2]), b = lay.F(...P[P.length - 1]);
    S.door = { x: d[0], y: this.groundAt(d[0], d[2]), z: d[2], yaw: Math.atan2(b[0] - a[0], b[2] - a[2]) };
    return S.door;
  }
  updateStations(cam){
    for (const S of this.stations) {
      const d = Math.hypot(S.p.x - cam.x, S.p.z - cam.z);
      if (!S.built && d < STATION_WITHIN) { S.built = this.buildStationMeshes(S); this.group.add(S.built.group); this.holesDirty = true; }
      else if (S.built && d > STATION_WITHIN * 1.5) { this.dropStation(S); this.holesDirty = true; }
      // built on the overview heights: again once the tiles are in (not while riding into it)
      else if (S.built && !S.lay.exact && !(this.ride && this.ride.S === S) && this.exactGround(S)) {
        this.dropStation(S); S.built = this.buildStationMeshes(S); this.group.add(S.built.group); this.holesDirty = true;
      }
    }
    // built stations near the camera (walker, escalators, screen doors, platforms)
    this.near = this.stations.filter(S => S.built && Math.abs(S.p.x - cam.x) < 420 && Math.abs(S.p.z - cam.z) < 420);
    for (const S of this.near) for (const q of S.built.psd) {
      let open = false;
      for (const tr of S.line.trains) if (tr.at && tr.at.st === S.st && tr.doors > 0.3 && S.line.sDir(tr.v)[1] === q.s) open = true;
      q.group.visible = !open;
    }
  }
  // street holes over the underground entrances of the built stations (src/metro.js punchHoles)
  holes(){ const out = []; for (const S of this.stations) if (S.built) out.push(...S.built.holes); return out; }
  // the walker leaves the street ground out in an entrance kiosk and under the street
  walkerMode(x, y, z){
    for (const S of this.near || []) {
      const lay = S.lay; if (lay.kind !== 'underground') continue;
      const [u, v] = toLocal(lay, x, z), U = lay.under;
      if (u < U.u0 || u > U.u1 || Math.abs(v) > U.w) continue;
      for (const e of lay.exits) {
        const k0 = Math.min(...e.kiosk), k1 = Math.max(...e.kiosk), v0 = Math.min(e.s * e.vs, e.s * (e.vs + lay.W)), v1 = Math.max(e.s * e.vs, e.s * (e.vs + lay.W));
        if (u > k0 - 0.2 && u < k1 + 0.2 && v > v0 - 0.15 && v < v1 + 0.15 && y < e.g + 3.5 && y > lay.top - 2) return true;
      }
      if (y < this.groundAt(x, z) - 1.0 && y > lay.top - 3) return true;
    }
    return false;
  }
  // highest the camera may go at (x,z) inside an underground station (under the
  // kiosk roof, the shaft ceiling, the passage and hall ceilings), or null
  camCap(x, z){
    let cap = null;
    const lower = y => { cap = cap === null ? y : Math.min(cap, y); };
    for (const S of this.near || []) {
      const lay = S.lay; if (lay.kind !== 'underground') continue;
      const [u, v] = toLocal(lay, x, z), H = lay.hall;
      if (u > H.u0 && u < H.u1 && Math.abs(v) < H.w + 0.3) lower(H.y1 - 0.4);
      for (const e of lay.exits) {
        const s = e.s, a = Math.min(s * (e.vs - 1), s * (e.vs + lay.W + 1)), b = Math.max(s * (e.vs - 1), s * (e.vs + lay.W + 1));
        if (v >= Math.min(s * H.w, s * e.vs) - 0.3 && v <= Math.max(s * H.w, s * e.vs) + 0.3 && (u - e.uL) * s >= -0.3 && (u - e.uL) * s <= 4.3) lower(lay.top + 3.0 - 0.4);
        if (v < a || v > b) continue;
        const w = (u - e.uH) * s;                      // 0 at the shaft top, R at its foot
        if (w < -11 || w > e.R + 4.3) continue;
        if (w >= e.R) lower(lay.top + 3.0 - 0.4);
        else if (w > (e.uO - e.uH) * s) lower(e.g + (lay.top - e.g) * Math.max(0, w) / e.R + 3.0 - 0.4);
        else lower(e.g + 3.0 - 1.0);
      }
    }
    return cap;
  }
  // the station whose underground part holds (x,y,z): its name for the screen, or null
  underAt(x, y, z){
    for (const S of this.near || []) {
      const lay = S.lay; if (lay.kind !== 'underground') continue;
      const [u, v] = toLocal(lay, x, z), U = lay.under;
      if (u > U.u0 && u < U.u1 && Math.abs(v) < U.w && y < this.groundAt(x, z) - 0.5 && y > lay.top - 3) return S;
    }
    return null;
  }
  // escalator under a walker's feet: the horizontal carry (world m/s), or null
  escalatorAt(x, y, z){
    for (const S of this.near || []) {
      const lay = S.lay; if (lay.kind === 'ground') continue;
      const [u, v] = toLocal(lay, x, z);
      for (const l of S.built.lanes) {
        if (v < l.v0 || v > l.v1) continue;
        const t = (u - l.ua) / (l.ub - l.ua); if (t < -0.02 || t > 1.02) continue;
        const yr = l.ya + (l.yb - l.ya) * Math.max(0, Math.min(1, t)); if (Math.abs(y - yr) > 0.7) continue;
        const k = Math.sign(l.ub - l.ua) * l.dir * MRT.station.escalator;
        return { x: lay.dx * k, z: lay.dz * k, y: (l.yb - l.ya) / Math.abs(l.ub - l.ua) * l.dir };
      }
    }
    return null;
  }
  // the platform under (x,y,z): { S, s (side), u, v } or null
  platformAt(x, y, z){
    for (const S of this.near || []) {
      const lay = S.lay, [u, v] = toLocal(lay, x, z);
      if (Math.abs(u) < lay.half && Math.abs(v) > lay.vi - 0.05 && Math.abs(v) < lay.vo + 0.35 && Math.abs(y - lay.top) < 0.8) return { S, s: Math.sign(v), u, v };
    }
    return null;
  }
  // the train standing at a station on one side (doors open more than `doors`)
  trainAt(S, s, doors = 0.9){
    for (const tr of S.line.trains) if (tr.at && tr.at.st === S.st && tr.doors > doors && S.line.sDir(tr.v)[1] === s) return tr;
    return null;
  }
  // seconds until the next train stops at a station on one side
  etaSide(S, s){
    const L = S.line; let best = Infinity;
    for (const tr of L.trains) {
      if (tr.at && tr.at.st === S.st && L.sDir(tr.v)[1] === s) return 0;
      for (const sp of L.stops) {
        if (sp.st !== S.st || L.sDir(sp.v)[1] !== s) continue;
        let d = sp.v - tr.v; if (d < 0) d += L.loop;
        best = Math.min(best, d / (L.vmax * 0.75) + (tr.wait || 0) + MRT.dwell * Math.floor(d / 1100));
      }
    }
    return best;
  }
  destOf(L, s){ return (s > 0 ? L.stations[L.stations.length - 1] : L.stations[0]).name; }
  // walking into an open door from the platform gets on
  walkBoard(x, y, z, mx, mz, dt){
    const P = this.platformAt(x, y, z);
    if (!P || this.ride) { this.inT = 0; return false; }
    const tr = this.trainAt(P.S, P.s), lay = P.S.lay;
    const toward = -(mx * -lay.dz + mz * lay.dx) * P.s;     // speed toward the track
    if (!tr || Math.abs(P.v) > lay.vi + 0.9 || toward < 0.8) { this.inT = 0; return false; }
    let near = Infinity; for (const du of P.S.built.doorUs || []) near = Math.min(near, Math.abs(du - P.u));
    if (near > 1.0) { this.inT = 0; return false; }
    this.inT = (this.inT || 0) + dt;
    if (this.inT < 0.15) return false;
    this.inT = 0; this.boardAt(tr, P.S, P.u); return true;
  }
  // E on a platform: on the train standing there; 'none' when no train is in
  platformBoard(x, y, z){
    const P = this.platformAt(x, y, z); if (!P) return null;
    const tr = this.trainAt(P.S, P.s, 0.5); if (!tr) return 'none';
    let best = P.u, bd = Infinity; for (const du of P.S.built.doorUs || []) if (Math.abs(du - P.u) < bd) { bd = Math.abs(du - P.u); best = du; }
    this.boardAt(tr, P.S, best); return 'boarded';
  }
  boardAt(tr, S, u){
    const L = tr.line, dir = L.sDir(tr.v)[1], half = L.cars * L.carLen / 2;
    const k = Math.max(0, Math.min(L.cars - 1, Math.round((half - dir * u) / L.carLen - 0.5)));
    const uc = dir * (half - (k + 0.5) * L.carLen), hz = (L.carLen - 0.4) / 2 - (k === 0 || k === L.cars - 1 ? 3.2 : 0.6);
    this.ride = { line: L, tr, k, x: -(IN - 0.5), z: Math.max(-hz, Math.min(hz, (u - uc) * dir)), yawRel: Math.PI / 2, S, camZ: null };
    this.wait = null; this.wantOut = false; this.outT = 0;
  }
  // ---- tunnel shell round the ridden train -----------------------------------
  buildTunnelShell(){
    const G = new Geo(), F = (u, v, y) => [v, y, u];
    lbox(G, 'lit', F, -4.2, 4.2, -4.6, 4.6, -1.6, 4.8, COL.tunnel, true, { u0: true, u1: true });
    lbox(G, 'lit', F, -4.2, 4.2, -4.6, 4.6, -1.59, -1.58, COL.tunnelFloor, false, { bottom: true });
    for (const v of [-4.5, 4.5]) lbox(G, 'lit', F, -0.5, 0.5, v - 0.06, v + 0.06, 2.6, 2.75, COL.lamp);
    for (const v of [-1.95, 1.95]) for (const r of [-0.72, 0.72]) lbox(G, 'lit', F, -4.2, 4.2, v + r - 0.05, v + r + 0.05, -1.58, -1.4, COL.steel, false, { bottom: true });
    const [m] = G.meshes({ lit: new THREE.MeshBasicMaterial({ vertexColors: true }) });
    this.shell = new THREE.InstancedMesh(m.geometry, m.material, 120); this.shell.count = 0; this.shell.frustumCulled = false; this.shell.name = 'mrt-tunnel';
    this.group.add(this.shell);
  }
  drawTunnelShell(){
    const R = this.ride; let n = 0;
    if (R) {
      const L = R.line, [sc] = L.sDir(R.tr.v), m = this._m, q = {}, halls = L.stations.map(st => st.s);
      const hl = (L.cars * L.carLen + 16) / 2;
      for (let s = Math.floor((sc - 360) / 8.4) * 8.4; s < sc + 360 && n < 120; s += 8.4) {
        if (s < -50 || s > L.length + 50 || halls.some(h => Math.abs(h - s) < hl)) continue;
        L.at(s, 0, q); if (!q.tunnel) continue;
        const yaw = Math.atan2(q.dx, q.dz);
        m.makeRotationY(yaw); m.setPosition(q.x, q.y, q.z); this.shell.setMatrixAt(n++, m);
      }
    }
    this.shell.count = n; this.shell.instanceMatrix.needsUpdate = true;
  }
  // Footprint test for the island tiles' OSM buildings: a building is left out
  // when its centre or any corner lies on a station's footprint (the station
  // with its stair hall, or the entrance kiosks of an underground station),
  // or when its outline covers the middle of that footprint.
  // poly: the building outline in tile coordinates, ox/oz: the tile origin.
  inStation(x, z, poly, ox = 0, oz = 0){
    if (!this._grid) {
      this._grid = new Map();
      for (const S of this.stations) {
        const lay = this.layout(S);
        let r = 120; for (const f of lay.foot) r = Math.max(r, 120 + Math.hypot(Math.max(-f.u0, f.u1), Math.max(-f.v0, f.v1)));
        for (let gx = Math.floor((S.p.x - r) / 400); gx <= Math.floor((S.p.x + r) / 400); gx++)
          for (let gz = Math.floor((S.p.z - r) / 400); gz <= Math.floor((S.p.z + r) / 400); gz++) {
            const k = gx + ',' + gz; if (!this._grid.has(k)) this._grid.set(k, []); this._grid.get(k).push(S);
          }
      }
    }
    const inF = (S, X, Z) => { const [u, v] = toLocal(S.lay, X, Z);
      for (const f of S.lay.foot) if (u > f.u0 && u < f.u1 && v > f.v0 && v < f.v1) return true; return false; };
    const seen = new Set(), gx = Math.floor(x / 400), gz = Math.floor(z / 400);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const S of this._grid.get((gx + i) + ',' + (gz + j)) || []) {
      if (seen.has(S)) continue; seen.add(S);
      if (inF(S, x, z)) return true;
      if (!poly) continue;
      for (const q of poly) if (inF(S, ox + q[0], oz + q[1])) return true;
      // footprint middle inside the outline (a large building over a small entrance)
      for (const f of S.lay.foot) {
        const c = S.lay.F((f.u0 + f.u1) / 2, (f.v0 + f.v1) / 2, 0), px = c[0] - ox, pz = c[2] - oz;
        let inside = false;
        for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
          const [xa, za] = poly[a], [xb, zb] = poly[b];
          if ((za > pz) !== (zb > pz) && px < (xb - xa) * (pz - za) / (zb - za) + xa) inside = !inside;
        }
        if (inside) return true;
      }
    }
    return false;
  }
  // ---- riding ------------------------------------------------------------------
  // the station whose street door is within reach of (x,z), or null
  stationNear(x, z){
    let best = null, bd = MRT.boardRadius;
    for (const S of this.stations) {
      if (Math.abs(S.p.x - x) > 120 || Math.abs(S.p.z - z) > 120) continue;
      const D = this.doorOf(S), d = Math.hypot(D.x - x, D.z - z);
      if (d < bd) { bd = d; best = S; }
    }
    return best;
  }
  startWait(S){ this.wait = { S, t: 0 }; }
  cancelWait(){ this.wait = null; }
  // seconds until the next train stops at the waited station (either way)
  waitEta(){
    const W = this.wait; if (!W) return null;
    const L = W.S.line; let best = Infinity;
    for (const tr of L.trains) {
      if (tr.at && tr.at.st === W.S.st && tr.doors > 0.5) return 0;
      for (let i = 0; i < L.stops.length; i++) {
        const sp = L.stops[i]; if (sp.st !== W.S.st) continue;
        let d = sp.v - tr.v; if (d < 0) d += L.loop;
        best = Math.min(best, d / (L.vmax * 0.75) + (tr.wait || 0) + MRT.dwell * Math.floor(d / 1100));
      }
    }
    return best;
  }
  board(tr, S){
    const k = Math.floor(tr.line.cars / 2);
    this.ride = { line: tr.line, tr, k, x: -0.6, z: 2.7 * ((tr.line.carLen - 0.4) / TRAIN.body), yawRel: Math.PI / 2, S, camZ: null };
    this.wait = null;
  }
  // rider's feet (world) and the car's yaw
  riderPose(){
    const R = this.ride, L = R.line, poses = L.carPoses(R.tr, R.tr._poses || (R.tr._poses = []));
    R.k = Math.min(R.k, poses.length - 1);
    const c = poses[R.k], m = this.carMatrix(L, c, false, this._m), p = new THREE.Vector3(R.x, 0, R.z).applyMatrix4(m);
    return { x: p.x, y: p.y, z: p.z, carYaw: c.yaw, m };
  }
  walk(dt, mx, mz){
    const R = this.ride, rp = this.riderPose(), cy = Math.cos(rp.carYaw), sy = Math.sin(rp.carYaw);
    // world move -> car frame (x = (cos, -sin), z = (sin, cos))
    const lx = mx * cy - mz * sy, lz = mx * sy + mz * cy;
    const L = R.line, half = (L.carLen - 0.4) / 2 - (R.k === 0 || R.k === L.cars - 1 ? 3.2 : 0.6);
    R.x = Math.max(-IN + 0.5, Math.min(IN - 0.5, R.x + lx * dt));
    R.z = Math.max(-half, Math.min(half, R.z + lz * dt));
    // walking out of an open door (door side: -x) gets off
    const zs = (L.carLen - 0.4) / TRAIN.body, atDoor = TRAIN.doors.some(d => Math.abs(R.z - d * zs) < 0.75);
    if (this.canAlight() && atDoor && R.x <= -IN + 0.52 && lx < -0.5) { this.outT = (this.outT || 0) + dt; if (this.outT > 0.25) this.wantOut = true; }
    else this.outT = 0;
    return this.riderPose();
  }
  canAlight(){ const t = this.ride && this.ride.tr; return !!t && !!t.at && t.doors > 0.9; }
  // off at the station the train stands at: onto the platform beside the
  // rider's door when the station is built, else at its street door
  alight(){
    if (!this.canAlight()) return null;
    const R = this.ride, tr = R.tr, S = this.stations.find(s => s.line === R.line && s.st === tr.at.st), rp = this.riderPose();
    this.ride = null; this.wantOut = false; this.outT = 0;
    if (!S) return null;
    if (S.built) {
      const lay = S.lay, s = R.line.sDir(tr.v)[1], [u] = toLocal(lay, rp.x, rp.z), uu = Math.max(-lay.half + 1.5, Math.min(lay.half - 1.5, u));
      const q = lay.F(uu, s * (lay.vi + 1.2), lay.top), o = lay.F(uu, 0, lay.top);
      return { x: q[0], y: lay.top, z: q[2], yaw: Math.atan2(q[0] - o[0], q[2] - o[2]), name: S.st.name, platform: true };
    }
    const D = this.doorOf(S); return { x: D.x, y: D.y, z: D.z, yaw: D.yaw, name: S.st.name };
  }
  label(){
    const R = this.ride;
    if (R) {
      const L = R.line, tr = R.tr, destName = (tr.v < L.H ? L.stations[L.stations.length - 1] : L.stations[0]).name;
      if (tr.at && tr.doors > 0.3) return `${lineName(L)}　${tr.at.st.name} 站　走出車門或按 E 下車` + (tr.at.end ? '（終點站）' : '');
      const nx = L.stops[tr.next]; return `${lineName(L)} 往 ${destName}　下一站 ${nx ? nx.st.name : ''}`;
    }
    if (this.wait) { const e = this.waitEta(), L = this.wait.S.line;
      return `${L.name} ${this.wait.S.st.name} 站候車　` + (e === 0 ? '列車進站' : e === Infinity ? '' : `約 ${Math.max(1, Math.round(e))} 秒`) + '　按 E 離開'; }
    return this.placeLabel || '';
  }
  // camera in the car: orbit the rider's head, kept inside the car
  camera(cam, dt, yaw, pitch, dist){
    const R = this.ride, rp = this.riderPose(), L = R.line;
    const d = Math.min(dist, 3.0), head = new THREE.Vector3(R.x, 1.55, R.z).applyMatrix4(rp.m);
    // world offset -> car frame
    const wx = Math.sin(yaw) * Math.cos(pitch) * d, wz = Math.cos(yaw) * Math.cos(pitch) * d, wy = Math.sin(pitch) * d;
    const cy = Math.cos(rp.carYaw), sy = Math.sin(rp.carYaw);
    let cx = R.x + wx * cy - wz * sy, cz = R.z + wx * sy + wz * cy, ch = 1.55 + wy;
    const half = (L.carLen - 0.4) / 2 - 0.4;
    cx = Math.max(-IN + 0.25, Math.min(IN - 0.25, cx)); cz = Math.max(-half, Math.min(half, cz)); ch = Math.max(0.6, Math.min(TRAIN.ceiling - 0.2, ch));
    const p = new THREE.Vector3(cx, ch, cz).applyMatrix4(rp.m);
    cam.position.copy(p); cam.lookAt(head);
    return [head.x, head.y, head.z];
  }
  // ---- per frame -----------------------------------------------------------------
  // player: the walker's feet (world), for the platform line and the crowd
  update(dt, cam, player = null){
    this.net.update(dt);
    // the waited train arrives: get on
    if (this.wait) for (const tr of this.wait.S.line.trains) if (tr.at && tr.at.st === this.wait.S.st && tr.doors > 0.5 && tr.wait > 3) { this.board(tr, this.wait.S); break; }
    this.updateStations(cam);
    const U = this.underAt(cam.x, cam.y, cam.z); this.underCam = !!U;
    // the line on screen on a platform or under the street
    this.placeLabel = '';
    const P = player && !this.ride ? this.platformAt(player.x, player.y, player.z) : null;
    if (P) {
      const L = P.S.line, e = this.etaSide(P.S, P.s), tr = this.trainAt(P.S, P.s, 0.5);
      this.placeLabel = `${lineName(L)}　${P.S.st.name} 站　往 ${this.destOf(L, P.s)}　` +
        (tr ? '列車停靠中：走進車門或按 E 上車' : e === Infinity ? '' : e < 3 ? '列車進站' : `下班車約 ${Math.max(1, Math.round(e))} 秒`);
    } else if (U) this.placeLabel = `${lineName(U.line)}　${U.st.name} 站`;
    this.onPlatform = !!P;
    if (this.escTex) this.escTex.offset.y = -((this.net.t * MRT.station.escalator / 0.4) % 1);
    this.crowdUpdate(dt, cam);
    this.drawCars(cam);
    if (this.ride) { const q = this.ride.line.at(this.ride.line.sDir(this.ride.tr.v)[0], 0, {}); this.inTunnel = !!q.tunnel; } else this.inTunnel = false;
    this.drawTunnelShell();
  }
  // ---- people on the platforms -------------------------------------------------
  // make(): a walking figure { group, animate(dt, speed, grounded) } (src/character.js)
  setCrowd(make){ this.makePerson = make; this.idle = []; }
  crowdDrop(S){
    if (!S.crowd) return;
    for (const P of S.crowd) { P.c.group.visible = false; this.idle.push(P.c); }
    S.crowd = null;
  }
  crowdUpdate(dt, cam){
    if (!this.makePerson) return;
    const C = MRT.station;
    this.crowdT = (this.crowdT || 0) - dt;
    if (this.crowdT <= 0) {
      this.crowdT = 1;
      const want = (this.near || []).map(S => ({ S, d: Math.hypot(S.p.x - cam.x, S.p.z - cam.z) }))
        .filter(o => o.d < C.crowdWithin).sort((a, b) => a.d - b.d).slice(0, C.crowdStations).map(o => o.S);
      for (const S of this.stations) if (S.crowd && !want.includes(S)) this.crowdDrop(S);
      for (const S of want) if (!S.crowd) this.crowdStart(S);
      this.crowded = want;
    }
    for (const S of this.crowded || []) if (S.crowd && S.built) this.crowdStep(S, dt, cam);
  }
  crowdStart(S){
    const lay = S.lay, C = MRT.station; S.crowd = []; S.crowdOpen = { '-1': false, '1': false };
    for (const s of [-1, 1]) for (let i = 0; i < C.crowd + 2; i++) {
      const c = this.idle.pop() || this.makePerson();
      if (!c.group.parent) this.group.add(c.group);
      const P = { c, S, s, st: 'gone', t: 2 + Math.random() * 12, path: null, i: 0, u: 0, v: 0, y: lay.top, yaw: 0 };
      if (i < C.crowd) this.personWait(P, true);
      S.crowd.push(P);
    }
  }
  // a waiting spot on the platform
  personWait(P, place){
    const lay = P.S.lay, u = (Math.random() * 2 - 1) * (lay.half - 4), v = P.s * (lay.vi + 1.3 + Math.random() * 1.6);
    if (place) { P.u = u; P.v = v; P.y = lay.top; P.st = 'wait'; P.path = null; P.wait = Math.random() * 3; return; }
    P.path.push([u, v, lay.top]); P.then = 'wait';
  }
  crowdStep(S, dt, cam){
    const lay = S.lay, F = lay.F;
    for (const s of [-1, 1]) {
      const tr = this.trainAt(S, s, 0.9), was = S.crowdOpen[s];
      if (tr && !was) {
        // doors open: the waiting walk to a door and get on, a few get off
        const doors = S.built.doorUs;
        for (const P of S.crowd) if (P.s === s && P.st === 'wait') {
          let du = doors[0]; for (const d of doors) if (Math.abs(d - P.u) < Math.abs(du - P.u)) du = d;
          P.st = 'walk'; P.i = 0; P.delay = Math.random() * 2.5;
          P.path = [[du + (Math.random() - 0.5) * 0.6, s * (lay.vi + 0.5), lay.top], [du, s * (lay.vi - 0.2), lay.top]]; P.then = 'gone';
        }
        let k = 1 + Math.floor(Math.random() * 3);
        for (const P of S.crowd) if (k > 0 && P.s === s && P.st === 'gone') {
          const e = lay.exits.find(x => x.s === s), du = doors[Math.floor(Math.random() * doors.length)];
          P.u = du; P.v = s * (lay.vi + 0.2); P.y = lay.top; P.st = 'walk'; P.i = 0; P.delay = 0.6 + Math.random() * 2;
          P.path = [[du, s * (lay.vi + 1.4), lay.top], ...e.path]; P.then = 'gone'; k--;
        }
      }
      S.crowdOpen[s] = !!tr;
    }
    const sp = 1.35;
    for (const P of S.crowd) {
      const c = P.c;
      if (P.st === 'gone') {
        c.group.visible = false;
        if ((P.t -= dt) <= 0) {
          // in from the street, to a spot on the platform
          const e = lay.exits.find(x => x.s === P.s), R = e.path.slice().reverse();
          [P.u, P.v, P.y] = R[0]; P.path = R.slice(1); P.i = 0; P.st = 'walk'; P.delay = 0; this.personWait(P, false);
        } else continue;
      }
      let speed = 0;
      if (P.st === 'walk') {
        if (P.delay > 0) P.delay -= dt;
        else {
          const T = P.path[P.i], du = T[0] - P.u, dv = T[1] - P.v, d = Math.hypot(du, dv), step = sp * dt;
          if (d <= step) {
            P.u = T[0]; P.v = T[1]; P.y = T[2]; P.i++;
            if (P.i >= P.path.length) {
              if (P.then === 'wait') { P.st = 'wait'; P.path = null; }
              else { P.st = 'gone'; P.t = 6 + Math.random() * 16; c.group.visible = false; continue; }
            }
          } else {
            const f = step / d, y0 = P.y; P.u += du * f; P.v += dv * f; P.y = y0 + (T[2] - y0) * f;
            const a = F(0, 0, 0), b = F(du, dv, 0); P.yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
            speed = sp;
          }
        }
      }
      if (P.st === 'wait') { const a = F(0, 0, 0), b = F(0, -P.s, 0); P.yaw = Math.atan2(b[0] - a[0], b[2] - a[2]); }
      const w = F(P.u, P.v, P.y);
      c.group.visible = true; c.group.position.set(w[0], w[1], w[2]); c.group.rotation.y = P.yaw;
      if (Math.abs(w[0] - cam.x) < 140 && Math.abs(w[2] - cam.z) < 140) c.animate(dt, speed, true);
    }
  }
  // stations and lines for the maps
  get lines(){ return this.net.lines; }
}
