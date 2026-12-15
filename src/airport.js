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
  const lines = String(text).split('\n'), lh = h / lines.length;
  lines.forEach((ln, i) => {
    const yy = lh * (i + 0.5);
    if(stroke){ g.lineWidth = h * 0.06; g.strokeStyle = stroke; g.strokeText(ln, w / 2, yy); }
    g.fillStyle = color; g.fillText(ln, w / 2, yy);
  });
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

// flight-information board texture: dark panel, yellow header, white rows
function boardTexture(){
  if(typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 512;
  const g = cv.getContext('2d');
  g.fillStyle = '#10151c'; g.fillRect(0, 0, 1024, 512);
  g.fillStyle = '#e8b923'; g.font = 'bold 54px "Noto Sans TC","Microsoft JhengHei",sans-serif';
  g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText('航班資訊  FLIGHT INFORMATION', 36, 48);
  g.fillStyle = '#8fa3b8'; g.font = 'bold 36px sans-serif';
  g.fillText('航班 FLIGHT', 36, 118); g.fillText('目的地 TO', 300, 118);
  g.fillText('時間 TIME', 620, 118); g.fillText('狀態 STATUS', 790, 118);
  const rows = [['BR 872', '東京羽田', '10:30', '登機中'], ['CI 220', '首爾金浦', '11:05', '準時'],
    ['AE 391', '高雄', '11:20', '準時'], ['B7 881', '金門', '11:45', '準時'],
    ['BR 190', '上海虹橋', '12:10', '登機門 2'], ['AE 367', '澎湖', '12:35', '準時']];
  g.font = '42px "Noto Sans TC","Microsoft JhengHei",sans-serif';
  rows.forEach((r, i) => {
    const yy = 172 + i * 56;
    g.fillStyle = i % 2 ? '#141b24' : '#10151c'; g.fillRect(0, yy - 27, 1024, 54);
    g.fillStyle = '#f2f5f8'; g.fillText(r[0], 36, yy); g.fillText(r[1], 300, yy); g.fillText(r[2], 620, yy);
    g.fillStyle = r[3] === '登機中' ? '#3cff6a' : '#ffd75e'; g.fillText(r[3], 790, yy);
  });
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
// A readable sign plane (canvas text, emissive so it reads at night and
// indoors). The mesh always exists and carries userData.sign = text, even
// headless where there is no canvas, so tests can check the signage.
// Default facing is +z; rotate the returned mesh for other faces.
export function signMesh(text, w, h, { bg = '#1f4f9a', color = '#ffffff', board = false } = {}){
  let tex = null;
  if(board) tex = boardTexture();
  else {
    const lines = String(text).split('\n');
    const units = Math.max(...lines.map(ln => [...ln].reduce((a, ch) => a + (/[　-鿿＀-￯]/.test(ch) ? 1 : ch === ' ' ? 0.35 : 0.58), 0)));
    const cw = 1024, chh = Math.max(96, Math.round(1024 * h / w));
    const px = Math.floor(Math.min((chh / lines.length) * 0.72, cw * 0.94 / Math.max(units, 1)));
    tex = textTexture(text, { w: cw, h: chh, font: `bold ${px}px "Noto Sans TC","Microsoft JhengHei",sans-serif`, color, bg });
  }
  const mat = tex
    ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.5 })
    : new THREE.MeshStandardMaterial({ color: new THREE.Color(bg), roughness: 0.55, emissive: new THREE.Color(bg), emissiveIntensity: 0.4 });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.userData.sign = text;
  return m;
}
// Many coloured boxes/cylinders/spheres merged into one mesh (vertex colours),
// so the whole terminal interior is a handful of draw calls.
class Batch {
  constructor(){ this.geos = []; }
  add(geo, color){
    if(color !== undefined){
      const c = new THREE.Color(color), n = geo.attributes.position.count, a = new Float32Array(n * 3);
      for(let i = 0; i < n; i++){ a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
    }
    this.geos.push(geo); return this;
  }
  box(s0, s1, t0, t1, y0, y1, color){
    const g = new THREE.BoxGeometry(Math.max(s1 - s0, 0.01), Math.max(y1 - y0, 0.01), Math.max(t1 - t0, 0.01));
    g.translate((s0 + s1) / 2, (y0 + y1) / 2, (t0 + t1) / 2);
    return this.add(g, color);
  }
  cyl(s, t, r, y0, y1, color, seg = 10){
    const g = new THREE.CylinderGeometry(r, r, y1 - y0, seg);
    g.translate(s, (y0 + y1) / 2, t);
    return this.add(g, color);
  }
  ball(s, t, y, r, color, squash = 0.85){
    const g = new THREE.SphereGeometry(r, 10, 8);
    g.scale(1, squash, 1); g.translate(s, y, t);
    return this.add(g, color);
  }
  // flat plane facing +t (rotY 0), -t (PI) or +-s (+-PI/2), centred at s,t,y
  plane(s, t, y, w, h, rotY = 0){
    const g = new THREE.PlaneGeometry(w, h);
    g.rotateY(rotY); g.translate(s, y, t);
    return this.add(g);
  }
  build(mat, shadow = true){
    if(!this.geos.length) return null;
    const m = new THREE.Mesh(mergeGeometries(this.geos), mat);
    m.castShadow = shadow; m.receiveShadow = true;
    this.geos = [];
    return m;
  }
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
    // terminal: hollow and walk-in (street entrances south, gates to the
    // apron north, check-in / security / seating inside, plaza outside)
    this.buildTerminal(g, { box, wall, roof, darkM, glass });
    // jet bridges (fixed): from the glass front toward each stand's front door
    // (left side of a plane parked nose to the terminal = +s)
    for(const si of A.stands){ box(si + 6.5, si + 9, A.standT + 12, A.terminal.t0, 3.2, 6.2, wall); box(si + 7, si + 8.5, A.standT + 13, A.standT + 14.5, 0, 3.2, darkM, false); }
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

  // The passenger terminal as a hollow, walk-in hall. South (t1) is the
  // street side: three signed entrances under canopies, a plaza with taxi /
  // parking markings, trees, lamps and sign pylons. Inside: check-in
  // counters, security arches, flight boards, gate seating. North (t0)
  // doors open on the apron by the stands, so the player can walk from the
  // street to the parked airliners. Walls are segments with real door gaps;
  // colliders match the segments, never the openings. Almost everything is
  // merged into a few vertex-coloured batches; signs are individual planes.
  buildTerminal(g, { box, roof, darkM, glass }){
    const T = AIRPORT.terminal, { s0, s1, t0, t1, h } = T, cy = T.ceilingY;
    const ext = new Batch(), inn = new Batch(), glow = new Batch(), glassB = new Batch(), glassS = new Batch(), clearB = new Batch();
    const col = (a, b, c, d, y0, y1, label) => this.colliders.push({ s: (a + b) / 2, t: (c + d) / 2, hs: (b - a) / 2, ht: (d - c) / 2, y0, y1, label });
    const sign = (text, w, hh, s, t, y, rotY = 0, opts = {}) => {
      const m = signMesh(text, w, hh, opts);
      m.position.set(s, y, t); m.rotation.y = rotY; m.name = 'sign:' + text.split('\n')[0];
      g.add(m); return m;
    };
    const hang = (text, w, hh, s, t, y, opts = {}) => {   // double-sided hanging sign + rods
      sign(text, w, hh, s, t + 0.07, y, 0, opts);
      sign(opts.back || text, w, hh, s, t - 0.07, y, Math.PI, opts);
      inn.box(s - w / 2 + 1, s - w / 2 + 1.15, t - 0.07, t + 0.07, y + hh / 2, cy, 0x55585c);
      inn.box(s + w / 2 - 1.15, s + w / 2 - 1, t - 0.07, t + 0.07, y + hh / 2, cy, 0x55585c);
    };
    const WALL = 0xe6e2d8, LINING = 0xf2ecdf, DARK = 0x4d5258, BLUE = 0x1f4f9a;
    // wall intervals left between door openings
    const segs = (doors, halfW) => {
      const out = []; let cur = s0;
      for(const d of [...doors].sort((a, b) => a - b)){ if(d - halfW > cur) out.push([cur, d - halfW]); cur = Math.max(cur, d + halfW); }
      if(cur < s1) out.push([cur, s1]);
      return out;
    };
    // ---- shell: south wall (street), north wall (apron), end walls --------
    for(const [a, b] of segs(T.southDoors, T.doorW / 2)){
      ext.box(a, b, t1 - 0.6, t1, 0, h, WALL); col(a, b, t1 - 0.6, t1, 0, h, 'terminal-south-wall');
      inn.box(a, b, t1 - 0.7, t1 - 0.6, 0, cy, LINING);
      glassB.plane((a + b) / 2, t1 + 0.04, 9, b - a - 1, 8, 0);            // glass band y5..13
    }
    for(const [a, b] of segs(T.northDoors, T.gateW / 2)){
      ext.box(a, b, t0, t0 + 0.6, 0, h, WALL); col(a, b, t0, t0 + 0.6, 0, h, 'terminal-north-wall');
      inn.box(a, b, t0 + 0.6, t0 + 0.7, 0, cy, LINING);
      glassB.plane((a + b) / 2, t0 - 0.04, 8.95, b - a - 1, 8.1, Math.PI); // glass band y4.9..13
    }
    for(const [a, b] of [[s0, s0 + 0.6], [s1 - 0.6, s1]]){
      ext.box(a, b, t0, t1, 0, h, WALL); col(a, b, t0, t1, 0, h, 'terminal-end-wall');
      inn.box(a === s0 ? b : a - 0.1, a === s0 ? b + 0.1 : a, t0 + 0.6, t1 - 0.6, 0, cy, LINING);
    }
    glassB.plane(s0 - 0.04, (t0 + t1) / 2, 9, t1 - t0 - 4, 8, -Math.PI / 2);
    glassB.plane(s1 + 0.04, (t0 + t1) / 2, 9, t1 - t0 - 4, 8, Math.PI / 2);
    // lintels over every opening (collider only above head height)
    for(const d of T.southDoors){
      ext.box(d - T.doorW / 2, d + T.doorW / 2, t1 - 0.6, t1, T.doorH, h, WALL);
      col(d - T.doorW / 2, d + T.doorW / 2, t1 - 0.6, t1, T.doorH, h, 'terminal-lintel');
      glassS.plane(d, t1 + 0.04, 10.8, T.doorW, 4.4, 0);
    }
    for(const d of T.northDoors){
      ext.box(d - T.gateW / 2, d + T.gateW / 2, t0, t0 + 0.6, T.doorH, h, WALL);
      col(d - T.gateW / 2, d + T.gateW / 2, t0, t0 + 0.6, T.doorH, h, 'terminal-lintel');
      glassS.plane(d, t0 - 0.04, 10.8, T.gateW, 4.4, Math.PI);
    }
    // mullions over the glass bands
    for(let s = s0 + 6; s < s1; s += 6){
      if(!T.southDoors.some(d => Math.abs(s - d) < 13)) ext.box(s - 0.09, s + 0.09, t1, t1 + 0.12, 5, 13, DARK);
      if(!T.northDoors.some(d => Math.abs(s - d) < 10)) ext.box(s - 0.09, s + 0.09, t0 - 0.12, t0, 4.9, 13, DARK);
    }
    // roof slab with overhang (collider so nobody falls into the hall) and
    // the interior ceiling below it
    box(s0 - 6, s1 + 6, t0 - 8, t1 + 4, h, h + 1.2, roof, false);
    col(s0 - 6, s1 + 6, t0 - 8, t1 + 4, h, h + 1.2, 'terminal-roof');
    inn.box(s0, s1, t0, t1, cy, cy + 0.3, 0xf6f1e6);
    col(s0, s1, t0, t1, cy, cy + 0.3, 'terminal-ceiling');
    for(let s = s0; s <= s1; s += 30) ext.box(s - 0.4, s + 0.4, t0 - 7.6, t0 - 6.8, 0, h, DARK);   // columns under the north overhang
    // roof-edge signs both ways: the street side is the one players arrive at
    for(const [rotY, t, dt] of [[Math.PI, t0 - 8.2, -1], [0, t1 + 4.05, 1]]){
      sign('松山機場  TAIPEI SONGSHAN', 96, 12, (s0 + s1) / 2, t, h + 7.5, rotY);
      ext.box((s0 + s1) / 2 - 48, (s0 + s1) / 2 + 48, Math.min(t, t - dt * 0.6), Math.max(t, t - dt * 0.6), h + 1.2, h + 13.6, DARK);
    }
    // ---- doors: frames, slid-open glass, signs, canopies -------------------
    const doorUnit = (d, tWall, halfW, clearHalf, outDir) => {
      const tIn = tWall - outDir * 0.3;                       // glass line inside the wall
      for(const sg of [1, -1]){
        ext.box(d + sg * halfW - 0.16, d + sg * halfW + 0.16, Math.min(tWall, tWall - outDir * 0.6), Math.max(tWall, tWall - outDir * 0.6), 0, T.doorH, DARK);
        clearB.plane(d + sg * (clearHalf + (halfW - clearHalf) / 2), tIn, T.doorH / 2, halfW - clearHalf, T.doorH, outDir > 0 ? 0 : Math.PI);
        clearB.plane(d + sg * (clearHalf + 0.7), tIn - outDir * 0.45, T.doorH / 2, 2.2, T.doorH - 0.2, outDir > 0 ? 0 : Math.PI);  // slid-open panel
        col(Math.min(d + sg * clearHalf, d + sg * halfW), Math.max(d + sg * clearHalf, d + sg * halfW),
          Math.min(tWall, tWall - outDir * 0.9), Math.max(tWall, tWall - outDir * 0.9), 0, T.doorH, 'terminal-door-glass');
      }
      ext.box(d - halfW, d + halfW, Math.min(tWall, tWall - outDir * 0.6), Math.max(tWall, tWall - outDir * 0.6), T.doorH - 0.28, T.doorH, DARK);
      glow.box(d - 0.5, d + 0.5, tWall + outDir * 0.02, tWall + outDir * 0.1, T.doorH - 0.22, T.doorH - 0.08, 0x3cff6a);  // door sensor light
      ext.box(d - halfW, d + halfW, Math.min(tWall + outDir * 1.2, tWall - outDir * 1.2), Math.max(tWall + outDir * 1.2, tWall - outDir * 1.2), 0, 0.06, 0x8f8a7e);  // threshold
    };
    for(const d of T.southDoors){
      doorUnit(d, t1, T.doorW / 2, 3, 1);
      sign('松山機場航廈 入口', 26, 3.6, d, t1 + 0.16, 6.9, 0);
      sign('出口 EXIT · 計程車 / 停車', 16, 1.9, d, t1 - 0.78, 5.6, Math.PI, { bg: '#14532d' });
      // canopy （雨遮） with a blue edge band, downlights and posts
      ext.box(d - 9.5, d + 9.5, t1, t1 + 8.5, 4.85, 5.15, 0xf2f2ee);
      ext.box(d - 9.5, d + 9.5, t1 + 8.15, t1 + 8.5, 4.5, 5.15, BLUE);
      glow.box(d - 9.5, d + 9.5, t1 + 8.5, t1 + 8.58, 4.72, 4.92, 0xffd75e);
      for(const sg of [1, -1]){
        ext.cyl(d + sg * 8.8, t1 + 7.8, 0.18, 0, 4.85, DARK);
        col(d + sg * 8.8 - 0.2, d + sg * 8.8 + 0.2, t1 + 7.6, t1 + 8.0, 0, 4.85, 'canopy-post');
        for(let k = 0; k < 3; k++) glow.box(d + sg * (2.5 + k * 3) - 0.5, d + sg * (2.5 + k * 3) + 0.5, t1 + 3.6, t1 + 4.4, 4.72, 4.85, 0xfff3d6);
      }
      // blade sign readable along the street
      sign('入口 ENTRANCE', 6, 1.5, d + 7.2, t1 + 4.2, 3.7, Math.PI / 2);
      sign('入口 ENTRANCE', 6, 1.5, d + 7.05, t1 + 4.2, 3.7, -Math.PI / 2);
      ext.box(d + 7.05, d + 7.2, t1 + 1.2, t1 + 4.2, 4.35, 4.5, DARK);
    }
    T.northDoors.forEach((d, i) => {
      doorUnit(d, t0, T.gateW / 2, 2.5, -1);
      sign('登機門 GATES', 18, 2.7, d, t0 - 0.16, 6.5, Math.PI);
      sign(`登機門 ${i + 1} → 停機坪`, 17, 2.2, d, t0 + 0.78, 5.6, 0, { bg: '#14532d' });
      ext.box(d - 7, d + 7, t0 - 6, t0, 4.85, 5.1, 0xf2f2ee);              // apron-side canopy
      ext.box(d - 7, d + 7, t0 - 6, t0 - 5.65, 4.5, 5.1, BLUE);
      for(const sg of [1, -1]){
        ext.cyl(d + sg * 6.4, t0 - 5.4, 0.18, 0, 4.85, DARK);
        col(d + sg * 6.4 - 0.2, d + sg * 6.4 + 0.2, t0 - 5.6, t0 - 5.2, 0, 4.85, 'canopy-post');
      }
      // gate podium inside, beside the door
      inn.box(d + 7, d + 11.5, t0 + 2.2, t0 + 3.5, 0.12, 1.15, BLUE);
      inn.box(d + 6.9, d + 11.6, t0 + 2.1, t0 + 3.6, 1.15, 1.24, 0xf6f1e6);
      col(d + 7, d + 11.5, t0 + 2.2, t0 + 3.5, 0, 1.24, 'gate-podium');
      sign(`登機門 ${i + 1}`, 4.4, 1.1, d + 9.25, t0 + 3.58, 1.75, 0);
    });
    // ---- interior -----------------------------------------------------------
    inn.box(s0 + 0.6, s1 - 0.6, t0 + 0.6, t1 - 0.6, 0, 0.12, 0xd9d2c4);    // hall floor
    col(s0 + 0.6, s1 - 0.6, t0 + 0.6, t1 - 0.6, -0.1, 0.12, 'terminal-floor');
    const guide = new Flat(this, 0.135);
    for(const d of T.southDoors){
      guide.rect(d - 1.5, d + 1.5, t0 + 2, t1 - 1.5, 0x2a6db0);           // blue wayfinding path, door to gate
      guide.rect(d - 1.85, d - 1.5, t0 + 2, t1 - 1.5, 0xe8b923);
      guide.rect(d + 1.5, d + 1.85, t0 + 2, t1 - 1.5, 0xe8b923);
      guide.rect(d - 3.4, d + 3.4, t1 - 3.2, t1 - 0.7, 0x3c4148);         // entrance mat
    }
    guide.rect(s0 + 8, s1 - 8, t0 + 4.5, t0 + 10.5, 0x33455e);            // gate seating carpet
    guide.rect(s0 + 8, s1 - 8, 397.6, 400.6, 0xbfb49c);                   // check-in queue zone
    const guideMesh = new THREE.Mesh(guide.geometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide, ...off(3) }));
    guideMesh.receiveShadow = true; guideMesh.name = 'terminal-guide'; g.add(guideMesh);
    // columns, ceiling beams and light panels
    for(const tRow of [374, 402]) for(let s = s0 + 25; s < s1 - 10; s += 30){
      if(T.southDoors.some(d => Math.abs(s - d) < 8)) continue;
      inn.box(s - 0.45, s + 0.45, tRow - 0.45, tRow + 0.45, 0.12, cy, 0xf6f1e6);
      inn.box(s - 0.5, s + 0.5, tRow - 0.5, tRow + 0.5, 7.7, 8.3, BLUE);
      col(s - 0.45, s + 0.45, tRow - 0.45, tRow + 0.45, 0, cy, 'terminal-column');
    }
    for(let s = s0 + 30; s < s1; s += 60) inn.box(s - 0.6, s + 0.6, t0 + 0.7, t1 - 0.7, cy - 0.65, cy, 0xe3dccb);
    for(let s = s0 + 20; s < s1 - 5; s += 20) for(const tRow of [370, 386, 402])
      glow.box(s - 3.5, s + 3.5, tRow - 0.7, tRow + 0.7, cy - 0.2, cy - 0.04, 0xfff3d6);
    // check-in counters: a row facing the entrances, gaps on the door paths
    const counterCols = [0x1f4f9a, 0x0e7a6d, 0x8a3324, 0x2a6db0];
    let ci = 0;
    for(let s = s0 + 36; s + 6.4 < s1 - 30; s += 8){
      const c = s + 3.2;
      if(T.southDoors.some(d => Math.abs(c - d) < 9.5)) continue;
      const cc = counterCols[ci++ % counterCols.length];
      inn.box(s, s + 6.4, 395.4, 397.0, 0.12, 1.12, cc);
      inn.box(s - 0.15, s + 6.55, 395.25, 397.15, 1.12, 1.22, 0xf6f1e6);
      glow.box(s + 0.3, s + 6.1, 397.0, 397.07, 0.82, 0.94, 0x9fd8ff);
      inn.box(c - 1.7, c + 1.7, 394.85, 395.12, 1.7, 2.78, DARK);         // screen panel behind the counter
      glow.box(c - 1.52, c + 1.52, 395.12, 395.19, 1.86, 2.62, 0xbfe3ff);
      inn.box(c - 0.09, c + 0.09, 394.95, 395.05, 1.22, 1.7, DARK);
      col(s, s + 6.4, 395.4, 397.0, 0, 1.22, 'check-in-counter');
    }
    for(const s of [845, 995, 1185, 1335]) hang('值機櫃檯 CHECK-IN', 20, 2.2, s, 398.8, 4.3);
    // queue barriers in front of the counters
    for(let s = s0 + 40; s < s1 - 40; s += 8){
      if(T.southDoors.some(d => Math.abs(s + 4 - d) < 7)) continue;
      inn.cyl(s, 399.4, 0.09, 0.12, 0.95, DARK, 8);
      inn.box(s, s + 8, 399.32, 399.48, 0.72, 0.92, BLUE);
    }
    // security arches on and beside the door paths (walk through the middle)
    for(const d of T.southDoors) for(const offS of [-16, 0, 16]){
      const c = d + offS;
      for(const sg of [1, -1]){
        inn.box(c + sg * 2.1 - 0.18, c + sg * 2.1 + 0.18, 383.65, 384.35, 0.12, 2.7, 0x9aa0a6);
        col(c + sg * 2.1 - 0.18, c + sg * 2.1 + 0.18, 383.65, 384.35, 0, 2.7, 'security-post');
      }
      inn.box(c - 2.28, c + 2.28, 383.65, 384.35, 2.7, 3.05, 0x9aa0a6);
      glow.box(c - 2.28, c + 2.28, 384.35, 384.42, 2.78, 2.97, 0x3cff6a);
      inn.box(c + 2.7, c + 5.6, 383.4, 384.6, 0.12, 0.9, DARK);           // X-ray belt beside the arch
      glow.box(c + 2.85, c + 5.45, 383.55, 384.45, 0.9, 0.97, 0x6b7280);
      col(c + 2.7, c + 5.6, 383.4, 384.6, 0, 0.97, 'security-belt');
    }
    for(const d of T.southDoors) hang('安檢 SECURITY', 16, 2, d, 386.2, 3.9, { bg: '#8a3324' });
    for(const d of T.southDoors) hang('登機門 GATES ↑ 停機坪', 21, 2.2, d, 378.5, 4.2, { bg: '#14532d', back: '出口 EXIT ↑ 值機大廳' });
    // flight-information boards between the door paths
    for(const s of [995, 1185]){
      inn.box(s - 6.2, s + 6.2, 389.9, 390.1, 2.35, 8.05, 0x14181f);
      sign('航班資訊 FLIGHT INFORMATION', 12, 5.6, s, 390.18, 5.2, 0, { board: true });
      sign('航班資訊 FLIGHT INFORMATION', 12, 5.6, s, 389.82, 5.2, Math.PI, { board: true });
      inn.box(s - 5, s - 4.85, 389.93, 390.07, 8.05, cy, DARK);
      inn.box(s + 4.85, s + 5, 389.93, 390.07, 8.05, cy, DARK);
    }
    // gate seating facing the apron windows
    for(let s = s0 + 30; s + 18 < s1 - 20; s += 24){
      if(T.northDoors.some(d => s < d + 9 && s + 18 > d - 9)) continue;
      inn.box(s, s + 18, t0 + 5.6, t0 + 6.6, 0.42, 0.6, 0x2a4a6b);
      inn.box(s, s + 18, t0 + 6.35, t0 + 6.6, 0.6, 1.05, 0x2a4a6b);
      for(let k = 0; k <= 6; k++) inn.box(s + k * 3 - 0.06, s + k * 3 + 0.06, t0 + 5.6, t0 + 6.6, 0.12, 0.42, DARK);
      col(s, s + 18, t0 + 5.6, t0 + 6.6, 0, 1.05, 'gate-seating');
    }
    // planters, art panels, shops and service signs for a lived-in hall
    for(const [a, b] of segs(T.southDoors, 12)){
      const mid = (a + b) / 2;
      if(b - a > 60){
        inn.box(mid - 14, mid + 14, t1 - 3.6, t1 - 1.8, 0.12, 0.72, 0x6b5a44);
        col(mid - 14, mid + 14, t1 - 3.6, t1 - 1.8, 0, 0.72, 'planter');
        for(let s = mid - 12; s <= mid + 12; s += 4) inn.ball(s, t1 - 2.7, 1.25, 1.15, 0x3f6b2f);
        inn.box(mid - 16, mid + 16, t1 - 0.78, t1 - 0.68, 3.1, 6.1, 0x2a6db0);   // wall art panel
        sign('洗手間 WC', 9, 1.7, mid + 26, t1 - 0.78, 3.6, Math.PI, { bg: '#334155' });
      }
    }
    inn.box(s0 + 0.7, s0 + 3.4, 378, 398, 0.12, 1.1, 0x8a6d3b);            // duty-free counter, west end
    col(s0 + 0.7, s0 + 3.4, 378, 398, 0, 1.1, 'shop-counter');
    sign('免稅商店 DUTY FREE', 18, 2.2, s0 + 0.82, 388, 4.4, Math.PI / 2, { bg: '#6d28d9' });
    inn.box(s1 - 3.4, s1 - 0.7, 378, 398, 0.12, 1.1, 0x5b4636);            // cafe counter, east end
    col(s1 - 3.4, s1 - 0.7, 378, 398, 0, 1.1, 'shop-counter');
    sign('咖啡 CAFÉ', 14, 2.2, s1 - 0.82, 388, 4.4, -Math.PI / 2, { bg: '#7c4a21' });
    inn.box(1034, 1048, 401.2, 402.6, 0.12, 1.12, 0x0e7a6d);               // information desk
    col(1034, 1048, 401.2, 402.6, 0, 1.12, 'info-desk');
    sign('服務台 INFORMATION', 13, 1.8, 1041, 402.68, 2.1, 0, { bg: '#0e7a6d' });
    // ---- south plaza: paving, taxi / parking strip, guidance ----------------
    const plaza = new Flat(this, 0.055, 7.5);
    plaza.rect(s0 - 25, s1 + 25, t1, 436, 0xd6cfbe);
    plaza.rect(s0 - 25, s1 + 25, 436, T.plazaT1, 0x5a5b5f);
    const plazaMesh = new THREE.Mesh(plaza.geometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, ...off(2) }));
    plazaMesh.receiveShadow = true; plazaMesh.name = 'terminal-plaza'; g.add(plazaMesh);
    const paint = new Flat(this, 0.07), PW = 0xf4f4f0, PY = 0xe8b923;
    paint.rect(s0 - 25, s1 + 25, 436.4, 436.8, PW); paint.rect(s0 - 25, s1 + 25, T.plazaT1 - 0.8, T.plazaT1 - 0.4, PW);
    for(let s = s0 - 20; s < s1 + 20; s += 12) paint.rect(s, s + 6, 446.8, 447.2, PY);          // road centre dashes
    for(const d of T.southDoors) for(let t = 437.5; t < T.plazaT1 - 1.5; t += 3) paint.rect(d - 3.2, d + 3.2, t, t + 1.4, PW);  // zebra crossing
    for(let s = 940; s < 1060; s += 6) paint.rect(s, s + 0.25, 448, 457.5, PY);                  // taxi stalls
    paint.rect(940, 1060, 448, 448.25, PY);
    for(let s = 1170; s < 1420; s += 5.5){ if(T.southDoors.some(d => Math.abs(s - d) < 6)) continue; paint.rect(s, s + 0.22, 448, 457.5, PW); }  // parking stalls
    paint.rect(1170, 1420, 448, 448.22, PW);
    const paintMesh = new THREE.Mesh(paint.geometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide, ...off(4) }));
    paintMesh.receiveShadow = true; paintMesh.name = 'terminal-plaza-paint'; g.add(paintMesh);
    const arrows = new Flat(this, 0.075);                                                          // blue arrows: road -> each entrance
    for(const d of T.southDoors){
      arrows.rect(d - 0.7, d + 0.7, t1 + 6, 435, 0x1f6fd0);
      arrows.tri([d - 2.6, t1 + 6], [d + 2.6, t1 + 6], [d, t1 + 1.6], 0x1f6fd0);
      for(let t = t1 + 4; t < 435; t += 4) for(const sg of [1, -1]) glow.box(d + sg * 2.3 - 0.14, d + sg * 2.3 + 0.14, t, t + 0.5, 0.06, 0.16, 0xffd75e);
    }
    const arrowMesh = new THREE.Mesh(arrows.geometry(), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, ...off(5) }));
    arrowMesh.name = 'terminal-entrance-arrows'; g.add(arrowMesh);
    const groundText = (text, s, t, w) => {
      const tex = textTexture(text, { w: 1024, h: 192, font: 'bold 130px "Noto Sans TC","Microsoft JhengHei",sans-serif', color: '#f4f4f0' });
      if(!tex) return;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 192 / 1024),
        new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.8, depthWrite: false, ...off(6) }));
      m.rotation.set(-Math.PI / 2, 0, 0); m.position.set(s, 0.08, t); m.name = 'sign:' + text; g.add(m);
    };
    groundText('計程車 TAXI', 1000, 442, 26);
    groundText('停車 PARKING', 1300, 442, 26);
    // trees, lamps, bollards, flag poles on the plaza
    for(let s = s0 + 20; s < s1; s += 62){
      if(T.southDoors.some(d => Math.abs(s - d) < 14)) continue;
      ext.box(s - 1.3, s + 1.3, 422.7, 425.3, 0, 0.55, 0x8f8a7e);
      col(s - 1.3, s + 1.3, 422.7, 425.3, 0, 0.55, 'plaza-planter');
      ext.cyl(s, 424, 0.17, 0.5, 2.7, 0x5b4636, 8);
      ext.ball(s, 424, 3.9, 2.0, 0x3f6b2f); ext.ball(s + 1.1, 423.4, 3.1, 1.3, 0x4a7a38);
    }
    for(let s = s0 + 22; s < s1; s += 55){
      if(T.southDoors.some(d => Math.abs(s - d) < 9)) continue;
      ext.cyl(s, 418, 0.12, 0, 6, DARK, 8);
      ext.box(s - 0.12, s + 0.12, 416.6, 418, 5.85, 6.05, DARK);
      glow.box(s - 0.45, s + 0.45, 416.1, 416.9, 5.72, 5.9, 0xfff3d6);
      col(s - 0.16, s + 0.16, 417.84, 418.16, 0, 6, 'plaza-lamp');
    }
    for(let s = s0 - 15; s < s1 + 15; s += 10){
      if(T.southDoors.some(d => Math.abs(s - d) < 6)) continue;
      ext.cyl(s, 435.2, 0.14, 0, 0.85, 0xc9ced2, 8);
    }
    for(const s of [1052, 1128]){
      ext.cyl(s, 420, 0.11, 0, 12, 0xc9ced2, 8);
      col(s - 0.15, s + 0.15, 419.85, 420.15, 0, 12, 'flag-pole');
      sign('松山機場', 4.6, 1.5, s + 2.45, 420, 11, 0, { bg: '#0e7a6d' });
    }
    // sign pylons facing the street, taxi and parking signs
    for(const s of [850, 1330]){
      ext.box(s - 0.7, s + 0.7, 432.3, 433.7, 0, 9.6, BLUE);
      ext.box(s - 6.8, s + 6.8, 432.55, 433.45, 4.9, 9.7, 0x173a6e);
      col(s - 0.7, s + 0.7, 432.3, 433.7, 0, 9.6, 'sign-pylon');
      sign('✈ 松山機場航廈\n入口 ENTRANCE', 13, 4.6, s, 433.52, 7.3, 0);
      sign('✈ 松山機場航廈\n入口 ENTRANCE', 13, 4.6, s, 432.48, 7.3, Math.PI);
    }
    ext.cyl(960, 434.5, 0.1, 0, 3.6, DARK, 8); col(959.85, 960.15, 434.35, 434.65, 0, 3.6, 'taxi-sign-post');
    sign('計程車招呼站 TAXI', 9, 1.9, 960, 434.62, 3.1, 0, { bg: '#8a6d1b' });
    ext.cyl(1236, 434.5, 0.1, 0, 3.6, DARK, 8); col(1235.85, 1236.15, 434.35, 434.65, 0, 3.6, 'parking-sign-post');
    sign('停車場 PARKING', 9, 1.9, 1236, 434.62, 3.1, 0, { bg: '#14532d' });
    // ---- merge the batches ---------------------------------------------------
    glass.side = THREE.DoubleSide;
    const glassSmall = glass.clone();
    if(glass.map){ glassSmall.map = glass.map.clone(); glassSmall.map.repeat.set(1.2, 0.6); glassSmall.map.needsUpdate = true; }
    const batches = [
      [ext, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 'terminal-exterior'],
      [inn, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, emissive: 0x59544a }), 'terminal-interior'],
      [glow, new THREE.MeshBasicMaterial({ vertexColors: true }), 'terminal-glow'],
      [glassB, glass, 'terminal-glass'],
      [glassS, glassSmall, 'terminal-glass-small'],
      [clearB, new THREE.MeshStandardMaterial({ color: 0x9fc4d8, transparent: true, opacity: 0.35, roughness: 0.15, metalness: 0.3, side: THREE.DoubleSide, depthWrite: false }), 'terminal-door-glass'],
    ];
    for(const [b, mat, name] of batches){
      const m = b.build(mat, name !== 'terminal-glow' && name !== 'terminal-door-glass');
      if(m){ m.name = name; g.add(m); }
    }
    // world-space door positions for HUD / guidance wiring in main
    const pose = (s, t) => { const [x, z] = this.W(s, t); return { s, t, x, z }; };
    this.terminalInfo = {
      entrances: T.southDoors.map(d => pose(d, t1)),
      gates: T.northDoors.map(d => pose(d, t0)),
      hallCentre: pose((s0 + s1) / 2, (t0 + t1) / 2),
    };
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

// A generic signed terminal entrance for the island airports (Taoyuan and
// the rest), whose terminals are plain OSM building prisms in the island
// tiles: the aeroway kinds kept by tools/build-island.mjs are only
// runway/taxiway/apron/aerodrome/helipad, and a terminal building carries no
// name or door in the tile, so nothing here can find or open one by itself.
// main/island wiring needed: pick the terminal footprint (e.g. a large
// building=transportation outline beside an aerodrome label), place this
// group on its street face, and either suppress that building's solid OBB
// collider (src/island.js buildSolid) or accept the entrance as a signed
// porch in front of a still-solid block. Until then this is unused.
//
// Local frame: x along the facade, z out toward the street, y up, origin at
// the centre of the doorway on the facade line. Returns { group, colliders }
// with colliders as local {x, z, hs, ht, y0, y1, label} boxes (posts and
// sign pillars only; the doorway itself is left open). The caller positions
// group at (x, groundY, z), rotates group.rotation.y = yaw (the street side
// faces +(sin yaw, cos yaw)), and creates Rapier cuboids for the colliders
// rotated by the same yaw around that point.
export function buildAirportEntrance({ name = '機場航廈', width = 26, doorW = 9, doorH = 4.6 } = {}){
  const g = new THREE.Group(); g.name = 'airport-entrance:' + name;
  const solid = new Batch(), glow = new Batch(), clearB = new Batch();
  const colliders = [];
  const col = (x0, x1, z0, z1, y0, y1, label) => colliders.push({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, hs: (x1 - x0) / 2, ht: (z1 - z0) / 2, y0, y1, label });
  const BLUE = 0x1f4f9a, DARK = 0x4d5258, hw = width / 2, dh = doorW / 2, clear = dh - 2;
  // facade frame around the opening: two piers and a header band
  for(const sg of [1, -1]){
    solid.box(Math.min(sg * dh, sg * hw), Math.max(sg * dh, sg * hw), -0.5, 0.1, 0, doorH + 3.4, 0xe6e2d8);
    col(Math.min(sg * dh, sg * hw), Math.max(sg * dh, sg * hw), -0.5, 0.1, 0, doorH + 3.4, 'entrance-pier');
    clearB.plane(sg * (clear + 1), -0.2, doorH / 2, 2, doorH, 0);            // sidelight glass
    clearB.plane(sg * (clear + 0.6), -0.65, doorH / 2, 2.2, doorH - 0.2, 0); // slid-open panel
    col(Math.min(sg * clear, sg * dh), Math.max(sg * clear, sg * dh), -0.9, 0.1, 0, doorH, 'entrance-door-glass');
    solid.cyl(sg * (hw - 1.2), 6.8, 0.18, 0, 4.85, DARK);                    // canopy posts
    col(sg * (hw - 1.2) - 0.2, sg * (hw - 1.2) + 0.2, 6.6, 7.0, 0, 4.85, 'entrance-canopy-post');
    solid.cyl(sg * (hw + 2.5), 9.5, 0.12, 0, 6, DARK, 8);                    // lamp posts
    glow.box(sg * (hw + 2.5) - 0.45, sg * (hw + 2.5) + 0.45, 8.7, 9.5, 5.72, 5.9, 0xfff3d6);
    col(sg * (hw + 2.5) - 0.16, sg * (hw + 2.5) + 0.16, 9.34, 9.66, 0, 6, 'entrance-lamp');
    solid.box(sg * (hw + 1) - 1.3, sg * (hw + 1) + 1.3, 3.7, 6.3, 0, 0.55, 0x8f8a7e);  // planters with trees
    col(sg * (hw + 1) - 1.3, sg * (hw + 1) + 1.3, 3.7, 6.3, 0, 0.55, 'entrance-planter');
    solid.cyl(sg * (hw + 1), 5, 0.17, 0.5, 2.7, 0x5b4636, 8);
    solid.ball(sg * (hw + 1), 5, 3.9, 2.0, 0x3f6b2f);
  }
  solid.box(-hw, hw, -0.5, 0.1, doorH, doorH + 3.4, 0xe6e2d8);               // header above the door
  col(-hw, hw, -0.5, 0.1, doorH, doorH + 3.4, 'entrance-header');
  solid.box(-hw - 1, hw + 1, 0, 8.5, 4.85, 5.15, 0xf2f2ee);                  // canopy （雨遮）
  solid.box(-hw - 1, hw + 1, 8.15, 8.5, 4.5, 5.15, BLUE);
  glow.box(-hw - 1, hw + 1, 8.5, 8.58, 4.72, 4.92, 0xffd75e);
  glow.box(-0.5, 0.5, 0.12, 0.2, doorH - 0.22, doorH - 0.08, 0x3cff6a);      // door sensor light
  // ground guidance: blue arrow strip from the street to the door
  solid.box(-0.7, 0.7, 2.5, 16, 0.02, 0.07, 0x1f6fd0);
  for(const sg of [1, -1]) for(let z = 3; z < 16; z += 4) glow.box(sg * 2.3 - 0.14, sg * 2.3 + 0.14, z, z + 0.5, 0.06, 0.16, 0xffd75e);
  const sign = signMesh(`${name} 入口`, Math.min(width - 2, 30), 3.4, {});
  sign.position.set(0, doorH + 1.9, 0.18); sign.name = 'sign:' + name + ' 入口'; g.add(sign);
  const blade = signMesh('入口 ENTRANCE', 6, 1.5, {});
  blade.position.set(dh + 2.4, 3.7, 4.2); blade.rotation.y = Math.PI / 2; blade.name = 'sign:入口 ENTRANCE'; g.add(blade);
  const blade2 = signMesh('入口 ENTRANCE', 6, 1.5, {});
  blade2.position.set(dh + 2.25, 3.7, 4.2); blade2.rotation.y = -Math.PI / 2; blade2.name = 'sign:入口 ENTRANCE'; g.add(blade2);
  const batches = [
    [solid, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 'entrance-solid'],
    [glow, new THREE.MeshBasicMaterial({ vertexColors: true }), 'entrance-glow'],
    [clearB, new THREE.MeshStandardMaterial({ color: 0x9fc4d8, transparent: true, opacity: 0.35, roughness: 0.15, metalness: 0.3, side: THREE.DoubleSide, depthWrite: false }), 'entrance-door-glass'],
  ];
  for(const [b, mat, nm] of batches){ const m = b.build(mat, nm === 'entrance-solid'); if(m){ m.name = nm; g.add(m); } }
  return { group: g, colliders };
}
