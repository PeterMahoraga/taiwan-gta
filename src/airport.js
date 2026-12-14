import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { AIRPORT, AIRLINER } from './config/aviation.js';
import { pbrOptions } from './pbr.js';
import { grassTexture, roadTexture, concreteTexture } from './textures.js';
// Taipei Songshan airport (松山機場): runway 10/28 at its published position,
// the rest laid out by the game (see src/config/aviation.js).
//
// Everything is built in the runway frame: s = metres along the runway from
// the RWY 10 threshold toward RWY 28 (about east), t = metres to its right
// (about south). The group sits at the threshold, turned so local x = s and
// local z = t. Paths for the AI airliners are made in the same frame
// (filleted polylines) and the taxiways are drawn along exactly those paths,
// so a taxiing plane never leaves the paving.
const LON0 = 121.53535, LAT0 = 25.04216, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KZ = 110574;
const proj = ({ lat, lon }) => [(lon - LON0) * KX, -(lat - LAT0) * KZ];

// polyline through pts [[s,t],...] with each inner corner rounded to radius r
// (number or array per corner); returns dense points about `step` apart
export function filleted(pts, r, step = 2){
  const out = [pts[0].slice()];
  const R = i => Array.isArray(r) ? r[i - 1] : r;
  let cur = pts[0];
  const line = (a, b) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / step));
    for(let k = 1; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); };
  for(let i = 1; i < pts.length - 1; i++){
    const p = pts[i], a = pts[i - 1], b = pts[i + 1];
    const d0 = norm([p[0] - a[0], p[1] - a[1]]), d1 = norm([b[0] - p[0], b[1] - p[1]]);
    const cross = d0[0] * d1[1] - d0[1] * d1[0], dot = d0[0] * d1[0] + d0[1] * d1[1];
    const th = Math.acos(Math.max(-1, Math.min(1, dot)));
    if(th < 1e-3){ line(cur, p); cur = p; continue; }
    const rr = R(i), L = rr * Math.tan(th / 2);
    const A = [p[0] - d0[0] * L, p[1] - d0[1] * L], B = [p[0] + d1[0] * L, p[1] + d1[1] * L];
    line(cur, A);
    const sg = Math.sign(cross), n = [-d0[1] * sg, d0[0] * sg], c = [A[0] + n[0] * rr, A[1] + n[1] * rr];
    const a0 = Math.atan2(A[1] - c[1], A[0] - c[0]), m = Math.max(2, Math.ceil(th * rr / step));
    for(let k = 1; k <= m; k++){ const an = a0 + sg * th * k / m; out.push([c[0] + Math.cos(an) * rr, c[1] + Math.sin(an) * rr]); }
    cur = B;
  }
  line(cur, pts[pts.length - 1]);
  return out;
}
const norm = v => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };

// flat quads in the local frame with a colour each, merged into one geometry;
// UVs in world metres / uvM so neighbouring pieces share one texture grid
class Flat {
  constructor(frame, y, uvM = 4){ this.f = frame; this.y = y; this.uvM = uvM; this.pos = []; this.col = []; this.uv = []; }
  tri(a, b, c, color){
    const C = new THREE.Color(color);
    for(const p of [a, b, c]){
      this.pos.push(p[0], this.y, p[1]); this.col.push(C.r, C.g, C.b);
      const w = this.f.W(p[0], p[1]); this.uv.push(w[0] / this.uvM, -w[1] / this.uvM);
    }
  }
  // quad a,b,c,d counter-clockwise seen from above (s right, t down the screen)
  quad(a, b, c, d, color){ this.tri(a, c, b, color); this.tri(a, d, c, color); }
  rect(s0, s1, t0, t1, color){ this.quad([s0, t0], [s1, t0], [s1, t1], [s0, t1], color); }
  // ribbon of width w along dense points
  ribbon(pts, w, color){
    for(let i = 0; i < pts.length - 1; i++){
      const a = pts[i], b = pts[i + 1], d = norm([b[0] - a[0], b[1] - a[1]]), n = [-d[1] * w / 2, d[0] * w / 2];
      // extend each piece a little so the joins between straight pieces close
      const e = [d[0] * w * 0.02, d[1] * w * 0.02];
      this.quad([a[0] - n[0] - e[0], a[1] - n[1] - e[1]], [b[0] - n[0] + e[0], b[1] - n[1] + e[1]], [b[0] + n[0] + e[0], b[1] + n[1] + e[1]], [a[0] + n[0] - e[0], a[1] + n[1] - e[1]], color);
    }
  }
  dashes(pts, w, on, off, color){
    let acc = 0; let run = [];
    for(let i = 0; i < pts.length - 1; i++){
      const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      if((acc % (on + off)) < on){ run.push(pts[i], pts[i + 1]); } else if(run.length){ this.ribbon(run, w, color); run = []; }
      acc += L;
    }
    if(run.length) this.ribbon(run, w, color);
  }
  disc(cs, ct, r0, r1, color, seg = 48){
    for(let i = 0; i < seg; i++){
      const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
      const p = (r, a) => [cs + Math.cos(a) * r, ct + Math.sin(a) * r];
      if(r0 <= 0) this.tri([cs, ct], p(r1, a1), p(r1, a0), color);
      else this.quad(p(r0, a0), p(r1, a0), p(r1, a1), p(r0, a1), color);
    }
  }
  geometry(){
    if(!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeVertexNormals();
    return g;
  }
}
const off = k => ({ polygonOffset: true, polygonOffsetFactor: -k, polygonOffsetUnits: -k * 2 });
function textTexture(text, { w = 512, h = 256, font = 'bold 200px sans-serif', color = '#fff', bg = null, stroke = null } = {}){
  if(typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d'); if(bg){ g.fillStyle = bg; g.fillRect(0, 0, w, h); }
  g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
  if(stroke){ g.lineWidth = h * 0.06; g.strokeStyle = stroke; g.strokeText(text, w / 2, h / 2); }
  g.fillStyle = color; g.fillText(text, w / 2, h / 2);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
function curtainWallTexture(){
  if(typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256; const g = cv.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, '#6f93a8'); gr.addColorStop(1, '#3d5868');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#c9ced2'; for(let x = 0; x < 256; x += 32) g.fillRect(x, 0, 3, 256); for(let y = 0; y < 256; y += 64) g.fillRect(0, y, 256, 5);
  g.fillStyle = 'rgba(255,255,255,0.12)'; for(let i = 0; i < 18; i++) g.fillRect(Math.random() * 256, Math.random() * 256, 30, 3);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}

export class Airport {
  constructor(){
    const A = proj(AIRPORT.rwy10), B = proj(AIRPORT.rwy28);
    this.O = A; this.len = Math.hypot(B[0] - A[0], B[1] - A[1]);
    this.u = [(B[0] - A[0]) / this.len, (B[1] - A[1]) / this.len];
    this.v = [-this.u[1], this.u[0]];             // right of the runway direction (about south)
    this.phi = Math.atan2(-this.u[1], this.u[0]);   // group rotation: local x -> u, local z -> v
    this.yaw10 = Math.atan2(this.u[0], this.u[1]); // game yaw facing down RWY 10 (forward = sin,cos)
    this.colliders = [];  // oriented boxes {s, t, hs, ht, y0, y1}
    this.spawns = { heli: [], jet: [] };
    this.routes = this.makeRoutes();
  }
  // runway frame -> world [x, z]
  W(s, t){ return [this.O[0] + s * this.u[0] + t * this.v[0], this.O[1] + s * this.u[1] + t * this.v[1]]; }
  // world -> runway frame [s, t]
  L(x, z){ const dx = x - this.O[0], dz = z - this.O[1]; return [dx * this.u[0] + dz * this.u[1], dx * this.v[0] + dz * this.v[1]]; }
  // game yaw for a heading given in the runway frame
  yaw(ds, dt){ const x = ds * this.u[0] + dt * this.v[0], z = ds * this.u[1] + dt * this.v[1]; return Math.atan2(x, z); }
  near(x, z, pad = 600){ const [s, t] = this.L(x, z), f = AIRPORT.field; return s > f.s0 - pad && s < f.s1 + pad && t > f.t0 - pad && t < f.t1 + pad; }

  // ---- paths of the AI airliners (local s,t), shared with the drawing --------
  makeRoutes(){
    const A = AIRPORT, T = A.taxiOffset, lane = A.laneT, st = A.standT, ex = A.exitS;
    const arrive = A.stands.map(si => filleted([[A.touchdown ?? AIRLINER.touchdown, 0], [ex, 0], [ex, lane], [si, lane], [si, st]], [60, 35, 35]));
    const push = A.stands.map(si => filleted([[si, st], [si, lane], [si + 60, lane]], [32]));
    const taxiOut = A.stands.map(si => filleted([[si + 60, lane], [660, lane], [660, T], [0, T], [0, 0], [150, 0]], [35, 35, 40, 40]));
    return { arrive, push, taxiOut };
  }

  build(){
    const A = AIRPORT, L = this.len, hw = A.width / 2, sh = A.shoulder, T = A.taxiOffset, tw = A.taxiWidth;
    const g = new THREE.Group(); g.position.set(this.O[0], 0, this.O[1]); g.rotation.y = this.phi;
    this.group = g;
    const mats = {
      grass: new THREE.MeshStandardMaterial({ map: grassTexture(), color: 0xd2e6b0, roughness: 1, ...off(1) }),  // mown airfield grass, same green family as the fields around
      taxi: new THREE.MeshStandardMaterial(pbrOptions('asphalt', roadTexture(), { vertexColors: true, roughness: 0.95, ...off(2) })),
      // aprons: poured concrete slabs (one 7.5 m slab per texture repeat), not the paver photo set
      apron: new THREE.MeshStandardMaterial({ map: concreteTexture(), vertexColors: true, roughness: 0.92, ...off(3) }),
      runway: new THREE.MeshStandardMaterial(pbrOptions('asphalt', roadTexture(), { vertexColors: true, roughness: 0.95, ...off(4) })),
      paint: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, ...off(6) }),
      lamp: new THREE.MeshBasicMaterial({ vertexColors: true }),
    };
    const add = (geo, mat, shadow = true) => { if(!geo) return null; const m = new THREE.Mesh(geo, mat); m.receiveShadow = shadow; g.add(m); return m; };
    const y = A.surfaceY;
    // grass field
    const f = A.field, grass = new Flat(this, 0.012, 6); grass.rect(f.s0, f.s1, f.t0, f.t1, 0xffffff); add(grass.geometry(), mats.grass);
    // taxiways: the airliner paths, the full parallel taxiway, extra links
    const taxi = new Flat(this, y, 6), C = 0x9a9a98;
    taxi.ribbon(filleted([[0, T], [L, T]], 0, 20), tw, C);
    taxi.ribbon(this.routes.taxiOut[0], tw, C);
    taxi.ribbon(this.routes.arrive[0], tw, C);
    for(const s of [1300, L]) taxi.ribbon(filleted([[s, 0], [s, T]], 0, 20), tw, C);
    taxi.ribbon(filleted([[A.military.linkS, 0], [A.military.linkS, A.military.t0]], 0, 20), tw, C);   // to the fighter apron
    for(const [s, t] of [[0, 0], [0, T], [660, T], [1300, T], [1300, 0], [L, 0], [L, T], [A.military.linkS, 0]]) taxi.disc(s, t, 0, 26, C, 24);  // wider at the junctions
    add(taxi.geometry(), mats.taxi);
    // aprons: passenger apron, fighter apron, helipad apron
    const apron = new Flat(this, y, 7.5), CA = 0xd8d4cc;
    apron.rect(A.apron.from, A.apron.to, A.apron.t0, A.apron.t1, CA);
    apron.rect(A.military.from, A.military.to, A.military.t1, A.military.t0, 0xc9c6bf);
    apron.rect(A.helipads[0] - 60, A.helipads[A.helipads.length - 1] + 60, A.helipadT - 40, A.helipadT + 40, 0xc9c6bf);
    apron.rect(A.helipads[1] - 12, A.helipads[1] + 12, A.helipadT + 40, -hw - sh, 0xc9c6bf);   // walkway to the runway side
    add(apron.geometry(), mats.apron);
    // runway with shoulders, blast pads past both ends
    const rw = new Flat(this, y, 8);
    rw.rect(0, L, -hw, hw, 0x8c8c8a);
    rw.rect(0, L, -hw - sh, -hw, 0xa6a39c); rw.rect(0, L, hw, hw + sh, 0xa6a39c);
    rw.rect(-60, 0, -hw, hw, 0x9c9a94); rw.rect(L, L + 60, -hw, hw, 0x9c9a94);
    add(rw.geometry(), mats.runway);
    // paint
    const p = new Flat(this, y + 0.004), W = 0xf4f4f0, Y = 0xe8b923;
    p.rect(0, L, -hw + 0.5, -hw + 1.4, W); p.rect(0, L, hw - 1.4, hw - 0.5, W);                   // edge lines
    for(let s = 90; s < L - 90; s += 60) p.rect(s, s + 36, -0.45, 0.45, W);                      // centreline dashes
    for(const [s0, dir] of [[0, 1], [L, -1]]){
      const at = (a, b, t0, t1) => p.rect(Math.min(s0 + dir * a, s0 + dir * b), Math.max(s0 + dir * a, s0 + dir * b), Math.min(t0, t1), Math.max(t0, t1), W);
      for(let i = 0; i < 8; i++) for(const sg of [1, -1]){ const c = sg * (3.8 + i * 3.4); at(6, 36, c - 0.9, c + 0.9); }   // threshold bars
      for(const sg of [1, -1]) at(400, 460, sg * 9, sg * 19);                                           // aiming point
      for(const [d, n] of [[150, 3], [300, 3], [600, 2], [750, 2], [900, 1]]) for(const sg of [1, -1]) for(let k = 0; k < n; k++){ const c = sg * (9 + 1 + k * 3.4); at(d, d + 22.5, c - 0.9, c + 0.9); }
      for(let a = -60; a < -5; a += 12) for(const sg of [1, -1]) at(a, a + 6, sg * 5, sg * 25);  // blast pad chevrons (simple)
    }
    // taxiway centrelines and holding lines
    p.ribbon(filleted([[0, T], [L, T]], 0, 20), 0.3, Y);
    p.ribbon(this.routes.taxiOut[0], 0.3, Y);
    for(const r of this.routes.arrive) p.ribbon(r.slice(r.findIndex(q => q[1] > hw + sh)), 0.3, Y);
    for(const r of this.routes.push) p.ribbon(r, 0.3, Y);
    for(const s of [1300, L]) p.ribbon(filleted([[s, hw + sh], [s, T]], 0, 20), 0.3, Y);
    p.ribbon(filleted([[A.military.linkS, -hw - sh], [A.military.linkS, A.military.t0]], 0, 20), 0.3, Y);
    for(const s of [0, 1300, A.exitS, L]) for(let k = 0; k < 4; k++){ const t = 70 + k * 0.9 - (k > 1 ? 0 : 0); p.rect(s - tw / 2, s + tw / 2, t, t + 0.3, Y); }
    for(let k = 0; k < 4; k++){ const t = -70 - k * 0.9; p.rect(A.military.linkS - tw / 2, A.military.linkS + tw / 2, t, t + 0.3, Y); }
    // stands: stop bar and number box
    A.stands.forEach(si => { p.rect(si - 3, si + 3, A.standT + 21, A.standT + 21.4, Y); });
    // helipads: yellow ring, white H
    for(const hs of A.helipads){
      p.disc(hs, A.helipadT, 9.2, 10, Y); p.rect(hs - 3.2, hs - 2, A.helipadT - 4, A.helipadT + 4, W);
      p.rect(hs + 2, hs + 3.2, A.helipadT - 4, A.helipadT + 4, W); p.rect(hs - 2, hs + 2, A.helipadT - 0.6, A.helipadT + 0.6, W);
      this.spawns.heli.push(hs);
    }
    add(p.geometry(), mats.paint, true);
    // runway numbers and stand numbers (canvas decals)
    const decal = (tex, w, h, s, t, upS, k = 7) => {
      if(!tex) return; const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.7, depthWrite: false, ...off(k) }));
      m.rotation.order = 'YXZ'; m.rotation.set(-Math.PI / 2, upS > 0 ? -Math.PI / 2 : Math.PI / 2, 0); m.position.set(s, y + 0.006, t); m.receiveShadow = true; g.add(m);
    };
    decal(textTexture('10', { w: 512, h: 512, font: 'bold 400px Arial,sans-serif' }), 18, 18, 52, 0, 1);
    decal(textTexture('28', { w: 512, h: 512, font: 'bold 400px Arial,sans-serif' }), 18, 18, L - 52, 0, -1);
    A.stands.forEach((si, i) => decal(textTexture(String(i + 1), { w: 256, h: 256, font: 'bold 200px Arial,sans-serif', color: '#e8b923' }), 4, 4, si, A.standT + 25, -1));

    // ---- lights (always lit, small) ----------------------------------------
    const lamps = [], lamp = (s, t, h, color, size = 0.45) => lamps.push({ s, t, h, color, size });
    for(let s = 0; s <= L; s += 60) for(const sg of [1, -1]) lamp(s, sg * (hw + 1.5), 0.5, 0xfff6dc);
    for(let t = -hw; t <= hw; t += 4){ lamp(-2, t, 0.4, 0x3cff6a); lamp(L + 2, t, 0.4, 0x3cff6a); }
    for(let s = 0; s <= L; s += 50) for(const sg of [1, -1]) lamp(s, T + sg * (tw / 2 + 1), 0.4, 0x3a6cff);
    // approach lights before RWY 10 (a line of bars, a cross bar at 300 m)
    for(let d = 60; d <= 900; d += 30) for(let k = -2; k <= 2; k++) lamp(-d, k * 1.2, Math.min(7, 0.6 + d * 0.008), 0xffffff, 0.5);
    for(let k = -7; k <= 7; k++) lamp(-300, k * 2, 3.0, 0xffffff, 0.5);
    for(let d = 60; d <= 420; d += 30) for(let k = -2; k <= 2; k++) lamp(L + d, k * 1.2, 0.6 + d * 0.006, 0xffffff, 0.5);
    {
      const geos = [], poles = [];
      for(const q of lamps){
        const b = new THREE.BoxGeometry(q.size, q.size * 0.6, q.size); b.translate(q.s, q.h, q.t);
        const c = new THREE.Color(q.color), n = b.attributes.position.count, a = new Float32Array(n * 3);
        for(let i = 0; i < n; i++){ a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
        b.setAttribute('color', new THREE.BufferAttribute(a, 3)); b.deleteAttribute('uv'); b.deleteAttribute('normal');
        geos.push(b);
        if(q.h > 1){ const pl = new THREE.CylinderGeometry(0.08, 0.1, q.h, 5); pl.translate(q.s, q.h / 2, q.t); pl.deleteAttribute('uv'); poles.push(pl); }
      }
      add(mergeGeometries(geos), mats.lamp, false);
      if(poles.length){ const m = add(mergeGeometries(poles), new THREE.MeshStandardMaterial({ color: 0x55585c, roughness: 0.8 }), false); m.castShadow = true; }
    }

    // ---- buildings -----------------------------------------------------------
    const box = (s0, s1, t0, t1, y0, y1, mat, collide = true) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(s1 - s0, y1 - y0, t1 - t0), mat);
      m.position.set((s0 + s1) / 2, (y0 + y1) / 2, (t0 + t1) / 2); m.castShadow = true; m.receiveShadow = true; g.add(m);
      if(collide) this.colliders.push({ s: (s0 + s1) / 2, t: (t0 + t1) / 2, hs: (s1 - s0) / 2, ht: (t1 - t0) / 2, y0, y1 });
      return m;
    };
    const wall = new THREE.MeshStandardMaterial({ color: 0xe6e2d8, roughness: 0.85 });
    const roof = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.6, metalness: 0.1 });
    const darkM = new THREE.MeshStandardMaterial({ color: 0x4d5258, roughness: 0.7, metalness: 0.3 });
    const cw = curtainWallTexture();
    const glass = new THREE.MeshStandardMaterial({ map: cw, color: 0xffffff, roughness: 0.25, metalness: 0.45 });
    if(cw){ cw.repeat.set(12, 1.2); }
    // terminal: glass front toward the apron, white roof with an overhang
    const ts0 = 760, ts1 = 1420, tt0 = 362, tt1 = 410, th = 17;
    const term = box(ts0, ts1, tt0, tt1, 0, th, [wall, wall, roof, wall, wall, wall]);
    term.material = [wall, wall, roof, wall, wall, wall];
    const front = new THREE.Mesh(new THREE.PlaneGeometry(ts1 - ts0 - 4, th - 3), glass);
    front.rotation.y = Math.PI; front.position.set((ts0 + ts1) / 2, (th - 3) / 2 + 0.5, tt0 - 0.05); g.add(front);
    box(ts0 - 6, ts1 + 6, tt0 - 8, tt1 + 4, th, th + 1.2, roof, false);                     // roof slab with overhang
    for(let s = ts0; s <= ts1; s += 30) box(s - 0.4, s + 0.4, tt0 - 7.6, tt0 - 6.8, 0, th, darkM, false);  // columns under the overhang
    // terminal sign above the roof edge, facing the runway
    const sign = textTexture('松山機場  TAIPEI SONGSHAN', { w: 2048, h: 256, font: 'bold 150px "Noto Sans TC","Microsoft JhengHei",sans-serif', color: '#ffffff', bg: '#1f4f9a' });
    if(sign){ const m = new THREE.Mesh(new THREE.PlaneGeometry(96, 12), new THREE.MeshStandardMaterial({ map: sign, roughness: 0.6, emissive: 0xffffff, emissiveMap: sign, emissiveIntensity: 0.25 }));
      m.rotation.y = Math.PI; m.position.set((ts0 + ts1) / 2, th + 7.5, tt0 - 8.2); g.add(m);
      box((ts0 + ts1) / 2 - 48, (ts0 + ts1) / 2 + 48, tt0 - 7.8, tt0 - 7.2, th + 1.2, th + 13.6, darkM, false); }
    // jet bridges (fixed): from the glass front toward each stand's front door
    // (left side of a plane parked nose to the terminal = +s)
    for(const si of A.stands){ box(si + 6.5, si + 9, A.standT + 12, tt0, 3.2, 6.2, wall); box(si + 7, si + 8.5, A.standT + 13, A.standT + 14.5, 0, 3.2, darkM, false); }
    // control tower
    {
      const s = 1560, t = 392;
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 4, 40, 16), wall); shaft.position.set(s, 20, t); shaft.castShadow = true; g.add(shaft);
      const cab = new THREE.Mesh(new THREE.CylinderGeometry(7, 5.5, 6, 12), new THREE.MeshStandardMaterial({ color: 0x223844, roughness: 0.1, metalness: 0.7 })); cab.position.set(s, 43, t); g.add(cab);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(7.6, 7.6, 1.2, 12), roof); cap.position.set(s, 46.6, t); cap.castShadow = true; g.add(cap);
      const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 8, 6), darkM); ant.position.set(s, 51, t); g.add(ant);
      const base = box(s - 14, s + 14, t - 10, t + 12, 0, 8, wall);
      this.colliders.push({ s, t, hs: 4, ht: 4, y0: 0, y1: 47 }, { s, t, hs: 7.5, ht: 7.5, y0: 40, y1: 47.2 });
      void base;
    }
    // fighter hangars: arched roofs, doors toward the apron
    const hangarM = new THREE.MeshStandardMaterial({ color: 0x7d8a7a, roughness: 0.8, metalness: 0.25 });
    const doorM = new THREE.MeshStandardMaterial({ color: 0x3e4648, roughness: 0.7, metalness: 0.4 });
    for(const [i, s] of [[1, 230], [2, 330], [3, 470]].map(q => q)){
      const w = 56, d = 46, h = 9, t0 = A.military.t1 - d, t1 = A.military.t1;
      box(s - w / 2, s + w / 2, t0, t1, 0, h, hangarM);
      const ag = new THREE.CylinderGeometry(w / 2, w / 2, d, 24, 1, false, 0, Math.PI);
      ag.rotateX(Math.PI / 2); ag.rotateZ(Math.PI / 2);   // half round over the hangar, axis along t
      const arch = new THREE.Mesh(ag, hangarM); arch.scale.set(1, 8 / (w / 2), 1);
      arch.position.set(s, h, (t0 + t1) / 2); arch.castShadow = true; g.add(arch);
      this.colliders.push({ s, t: (t0 + t1) / 2, hs: w / 2, ht: d / 2, y0: h, y1: h + 8 });
      const door = new THREE.Mesh(new THREE.PlaneGeometry(w - 8, h - 1), doorM); door.position.set(s, (h - 1) / 2, t1 + 0.05); g.add(door);
      const num = textTexture(String(i), { w: 256, h: 256, font: 'bold 200px Arial,sans-serif', color: '#f4f4f0' });
      if(num){ const m = new THREE.Mesh(new THREE.PlaneGeometry(5, 5), new THREE.MeshStandardMaterial({ map: num, transparent: true })); m.position.set(s, h + 2.5, t1 + 0.4); g.add(m); }
    }
    // fighter parking spot (the flyable jet), facing the link to the runway
    this.spawns.jet.push({ s: A.military.linkS, t: A.military.t0 - 40, ds: 0, dt: 1 });
    // windsock
    {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 8, 6), darkM); pole.position.set(320, 4, -70); g.add(pole);
      const sock = new THREE.Mesh(new THREE.ConeGeometry(0.8, 4.5, 10, 1, true), new THREE.MeshStandardMaterial({ color: 0xf07a20, side: THREE.DoubleSide, roughness: 0.8 }));
      sock.rotation.z = Math.PI / 2 + 0.2; sock.position.set(322.2, 7.5, -70); g.add(sock);
    }
    g.updateMatrixWorld(true);
    return g;
  }

  // fixed Rapier boxes turned with the runway
  addColliders(RAPIER, world){
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.phi);
    for(const c of this.colliders){
      const [x, z] = this.W(c.s, c.t), h = (c.y1 - c.y0) / 2;
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, c.y0 + h, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }));
      world.createCollider(RAPIER.ColliderDesc.cuboid(c.hs, h, c.ht).setFriction(0.9), body);
    }
  }

  // world-space spawn poses for the player's aircraft
  spawnPoses(){
    const A = AIRPORT;
    const heli = A.helipads.map(hs => { const [x, z] = this.W(hs, A.helipadT); return { x, z, yaw: this.yaw(0, 1) }; });
    const jet = this.spawns.jet.map(p => { const [x, z] = this.W(p.s, p.t); return { x, z, yaw: this.yaw(p.ds, p.dt) }; });
    return { heli, jet };
  }

  // shapes for the minimap and the M map (world coordinates)
  mapInfo(){
    const A = AIRPORT, L = this.len, hw = A.width / 2, T = A.taxiOffset;
    const rect = (s0, s1, t0, t1) => [this.W(s0, t0), this.W(s1, t0), this.W(s1, t1), this.W(s0, t1)];
    const W = pts => pts.map(p => this.W(p[0], p[1]));
    return {
      name: A.name, label: this.W(L / 2, -110),
      field: rect(A.field.s0, A.field.s1, A.field.t0, A.field.t1),
      runway: rect(0, L, -hw, hw),
      aprons: [rect(A.apron.from, A.apron.to, A.apron.t0, A.apron.t1), rect(A.military.from, A.military.to, A.military.t1, A.military.t0)],
      taxi: [W(filleted([[0, T], [L, T]], 0, 50)), W(this.routes.taxiOut[0]), W(this.routes.arrive[0]), W([[1300, 0], [1300, T]]), W([[L, 0], [L, T]]), W([[A.military.linkS, 0], [A.military.linkS, A.military.t0]])],
      buildings: [rect(760, 1420, 362, 410), rect(1546, 1574, 382, 404), ...[230, 330, 470].map(s => rect(s - 28, s + 28, A.military.t1 - 46, A.military.t1))],
    };
  }
}

// helipad on open ground in the city (world axes), with its decal
export function buildCityPad(scene, at = AIRPORT.cityPad){
  const g = new THREE.Group(); g.position.set(at.x, 0, at.z);
  // raised a little above the campus ground surfaces so it shows over them
  const pad = new THREE.Mesh(new THREE.CylinderGeometry(11, 11.3, 0.3, 40), new THREE.MeshStandardMaterial({ map: concreteTexture(), color: 0xd0ccc3, roughness: 0.9 }));
  pad.position.y = 0.05; pad.receiveShadow = true; g.add(pad);
  const p = new Flat({ W: (s, t) => [at.x + s, at.z + t] }, 0.205), Y = 0xe8b923, W = 0xf4f4f0;
  p.disc(0, 0, 9.2, 10, Y); p.rect(-3.2, -2, -4, 4, W); p.rect(2, 3.2, -4, 4, W); p.rect(-2, 2, -0.6, 0.6, W);
  const m = new THREE.Mesh(p.geometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, ...off(2) })); m.receiveShadow = true; g.add(m);
  // edge lights
  for(let i = 0; i < 12; i++){ const a = i / 12 * Math.PI * 2; const l = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.25, 0.35), new THREE.MeshBasicMaterial({ color: 0x9cff9a })); l.position.set(Math.cos(a) * 10.6, 0.3, Math.sin(a) * 10.6); g.add(l); }
  scene.add(g);
  return g;
}
