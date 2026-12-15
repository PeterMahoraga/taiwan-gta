import * as THREE from 'three';
import { METRO } from './config/metro.js';
import { TRAIN } from './config/train.js';
// Underground metro stations from public/data/metro.json
// (tools/build-metro.mjs): exit kiosks on the street, stairs down to a
// concourse, stairs down to island platforms with platform screen doors,
// track beds and tunnel mouths.
//
// Walking down: the street ground (the big ground box and the sidewalk
// slabs) is solid everywhere, so while the walker stands in a kiosk or below
// street level main.js leaves those colliders out of the walker's moves
// (Metro.walkerMode) and the station's own floors carry it.
// Seeing down: the street surfaces (ground plane, roads, paving, sidewalks,
// markings) skip their pixels over each exit stair opening (punchHoles),
// so the stair shows through the opening.
//
// Station surfaces are unlit (fluorescent light everywhere, so the sun
// does not light floors under the street); main.js dims the sun while the
// camera is underground so people down there are not sunlit.

const UNDER_ORDER = 11;
// escalator lanes laid over one strip of each stair (the stair data's width
// is fixed, so the escalators share the shaft): exit stairs get an up lane
// to the street, platform stairs a lane each way; the rest stays stairs.
// The existing stair ramp collider carries the walker, main.js adds the
// lane's velocity from escalatorAt().
const ESC_SPEED = 0.5;               // m/s along the incline
const ESC_STEP = 0.42;               // m between animated steps

const EPS = 0.06;

// street-surface materials: discard pixels over the exit openings.
// The array also carries the island MRT entrance shafts (src/mrt.js
// holesNear, written by setStationHoles), so it is sized for both.
const HOLE_MAX = 64;
export const metroHoles = { uMetroHoles: { value: Array.from({ length: HOLE_MAX * 2 }, () => new THREE.Vector4()) }, uMetroHoleN: { value: 0 } };
let baseHoleN = 0;
// append island MRT entrance-shaft holes after the metro exit holes:
// list of {x,z,dx,dz,halfLen,halfWid,yTop} (nearest first, capped)
export function setStationHoles(list){
  const H = metroHoles.uMetroHoles.value;
  let n = baseHoleN;
  for(const h of list){
    if(n >= HOLE_MAX) break;
    H[n * 2].set(h.x, h.z, h.dx, h.dz);
    H[n * 2 + 1].set(h.halfLen, h.halfWid, h.yTop, 0);
    n++;
  }
  metroHoles.uMetroHoleN.value = n;
}
export function punchHoles(mat){
  if(!mat || mat.userData.metroHoles) return; mat.userData.metroHoles = true;
  const prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey && mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey ? mat.customProgramCacheKey.bind(mat) : null;
  mat.onBeforeCompile = (sh, r) => {
    if(prev) prev.call(mat, sh, r);
    sh.uniforms.uMetroHoles = metroHoles.uMetroHoles; sh.uniforms.uMetroHoleN = metroHoles.uMetroHoleN;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vMetroW;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvMetroW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vMetroW; uniform vec4 uMetroHoles[${HOLE_MAX * 2}]; uniform int uMetroHoleN;`)
      .replace('void main() {', `void main() {
  for(int i = 0; i < ${HOLE_MAX}; i++){ if(i >= uMetroHoleN) break;
    vec4 a = uMetroHoles[i * 2], b = uMetroHoles[i * 2 + 1];
    vec2 d = vMetroW.xz - a.xy;
    if(abs(dot(d, a.zw)) < b.x && abs(dot(d, vec2(-a.w, a.z))) < b.y && vMetroW.y < b.z) discard; }`);
  };
  mat.customProgramCacheKey = () => (prevKey ? prevKey() : '') + '|metroHoles';
  mat.needsUpdate = true;
}

export async function loadMetro(url = 'data/metro.json'){
  try { const r = await fetch(url); if(!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  catch(e){ console.warn('metro.json unavailable:', e); return null; }
}

// ---------------------------------------------------------------------------
// small geometry helpers (x,z ground plane)
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];
const len2 = a => Math.hypot(a[0], a[1]);
const perp = u => [-u[1], u[0]];
function inPoly(x, z, r){ let c = false; for(let i = 0, j = r.length - 1; i < r.length; j = i++){ const [a, b] = r[i], [d, e] = r[j]; if((b > z) !== (e > z) && x < (d - a) * (z - b) / (e - b) + a) c = !c; } return c; }
const inPolys = (x, z, polys) => polys.some(p => inPoly(x, z, p[0]) && !p.slice(1).some(h => inPoly(x, z, h)));
// local (s along u, t along v) of point p for a box {c,u}
const local = (p, c, u) => { const d = sub(p, c); return [d[0] * u[0] + d[1] * u[1], -d[0] * u[1] + d[1] * u[0]]; };
const rectPts = (c, u, L, W) => { const v = perp(u); return [add(add(c, u, -L / 2), v, -W / 2), add(add(c, u, L / 2), v, -W / 2), add(add(c, u, L / 2), v, W / 2), add(add(c, u, -L / 2), v, W / 2)]; };

// collects triangles per material and for the physics trimesh
export class Geo {
  constructor(){ this.parts = new Map(); this.cv = []; this.ci = []; }
  part(key){ let p = this.parts.get(key); if(!p){ p = { pos: [], uv: [], col: [], idx: [] }; this.parts.set(key, p); } return p; }
  // quad a,b,c,d (counter-clockwise seen from the front), uv per corner
  quad(key, a, b, c, d, uv = [[0, 0], [1, 0], [1, 1], [0, 1]], col = null, solid = true){
    const p = this.part(key), n = p.pos.length / 3;
    for(const [i, q] of [a, b, c, d].entries()){ p.pos.push(q[0], q[1], q[2]); p.uv.push(uv[i][0], uv[i][1]); const k = col ? col[i] ?? col : 1; p.col.push(k, k, k); }
    p.idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
    if(solid){ const m = this.cv.length / 3; for(const q of [a, b, c, d]) this.cv.push(q[0], q[1], q[2]); this.ci.push(m, m + 1, m + 2, m, m + 2, m + 3); }
  }
  // vertical wall from (x0,z0) to (x1,z1), y0..y1, front side to the left of a->b
  wall(key, a, b, y0, y1, tile = [2, 4], solid = true, shade = true){
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if(L < 0.01) return;
    const u0 = (a.s ?? 0) / tile[0], u1 = u0 + L / tile[0];
    const v0 = (y0 - (a.f ?? y0)) / tile[1], v1 = (y1 - (a.f ?? y0)) / tile[1];
    const c0 = shade ? 0.78 : 1, c1 = 1;
    this.quad(key, [a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]],
      [[u0, v0], [u1, v0], [u1, v1], [u0, v1]], [c0, c0, c1, c1], solid);
  }
  // collider only (no drawing): a vertical quad a->b, y0..y1
  collide(a, b, y0, y1){
    const m = this.cv.length / 3;
    for(const q of [[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]]) this.cv.push(q[0], q[1], q[2]);
    this.ci.push(m, m + 1, m + 2, m, m + 2, m + 3);
  }
  // axis box (rotated by u in xz): centre c, y0..y1, half sizes along u and v
  box(key, c, u, hs, hv, y0, y1, solid = true, tile = 1){
    const v = perp(u), P = (s, t) => add(add(c, u, s), v, t);
    const q = [P(-hs, -hv), P(hs, -hv), P(hs, hv), P(-hs, hv)];
    for(let i = 0; i < 4; i++){ const a = q[i], b = q[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      this.quad(key, [b[0], y0, b[1]], [a[0], y0, a[1]], [a[0], y1, a[1]], [b[0], y1, b[1]], [[0, 0], [L / tile, 0], [L / tile, (y1 - y0) / tile], [0, (y1 - y0) / tile]], [0.8, 0.8, 1, 1], solid); }
    this.quad(key, [q[0][0], y1, q[0][1]], [q[3][0], y1, q[3][1]], [q[2][0], y1, q[2][1]], [q[1][0], y1, q[1][1]], [[0, 0], [0, 2 * hv / tile], [2 * hs / tile, 2 * hv / tile], [2 * hs / tile, 0]], 1, solid);
    this.quad(key, [q[0][0], y0, q[0][1]], [q[1][0], y0, q[1][1]], [q[2][0], y0, q[2][1]], [q[3][0], y0, q[3][1]], undefined, 0.7, solid);
  }
  // flat polygon set (rings [[x,z]..]) at height y, facing up (or down)
  flat(key, polys, y, down = false, tile = 1, solid = true){
    for(const poly of polys){
      const shape = new THREE.Shape(poly[0].map(([x, z]) => new THREE.Vector2(x, z)));
      for(const h of poly.slice(1)) shape.holes.push(new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, z))));
      const pts = shape.extractPoints(1), contour = pts.shape, holes = pts.holes;
      const tris = THREE.ShapeUtils.triangulateShape(contour, holes), all = [...contour, ...holes.flat()];
      const p = this.part(key), n = p.pos.length / 3;
      for(const q of all){ p.pos.push(q.x, y, q.y); p.uv.push(q.x / tile, q.y / tile); p.col.push(1, 1, 1); }
      const m = this.cv.length / 3;
      if(solid) for(const q of all) this.cv.push(q.x, y, q.y);
      for(const t of tris){
        // a triangle counter-clockwise in (x,z) faces down (-y) in three.js
        const A = all[t[0]], B = all[t[1]], C = all[t[2]];
        const ccw = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x) > 0;
        const [i, j, k] = (ccw === down) ? [t[0], t[1], t[2]] : [t[0], t[2], t[1]];
        p.idx.push(n + i, n + j, n + k); if(solid) this.ci.push(m + i, m + j, m + k);
      }
    }
  }
  // a board facing direction d (unit, xz) centred on c, half width hw,
  // y0..y1; texture 0..1 reads left to right from the front; also from the
  // back when twoSided
  sign(key, c, d, hw, y0, y1, twoSided = true){
    const e = [d[1], -d[0]];                 // a->b so that the front faces d
    const a = add(c, e, -hw), b = add(c, e, hw);
    this.quad(key, [a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], undefined, 1, false);
    if(twoSided){
      const p = add(c, e, hw), q = add(c, e, -hw), o = [-d[0] * 0.02, -d[1] * 0.02];
      this.quad(key, [p[0] + o[0], y0, p[1] + o[1]], [q[0] + o[0], y0, q[1] + o[1]], [q[0] + o[0], y1, q[1] + o[1]], [p[0] + o[0], y1, p[1] + o[1]], undefined, 1, false); }
  }
}

// ---------------------------------------------------------------------------
// textures (canvas, self-made)
function tex(w, h, draw){
  if(typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; draw(cv.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}
let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const T = {
  // 1.2 m: 2x2 granite floor tiles, light grey with speckle
  floor: () => tex(256, 256, (g, w, h) => { g.fillStyle = '#c9c7c1'; g.fillRect(0, 0, w, h);
    for(let i = 0; i < 2600; i++){ const k = 150 + rnd() * 90 | 0; g.fillStyle = `rgba(${k},${k},${k - 4},0.5)`; g.fillRect(rnd() * w, rnd() * h, 1.5, 1.5); }
    for(const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]){ g.fillStyle = `rgba(255,255,250,${0.04 + rnd() * 0.06})`; g.fillRect(x * 128, y * 128, 128, 128); }
    g.strokeStyle = 'rgba(90,88,84,0.55)'; g.lineWidth = 2; for(let i = 0; i <= 2; i++){ g.beginPath(); g.moveTo(i * 128, 0); g.lineTo(i * 128, h); g.moveTo(0, i * 128); g.lineTo(w, i * 128); g.stroke(); } }),
  // wall: 2 m wide x 4 m tall; dark stone dado to 1.1 m, off-white panels above
  wall: () => tex(256, 512, (g, w, h) => { const m = h / 4;
    g.fillStyle = '#ebe8e1'; g.fillRect(0, 0, w, h);
    for(let i = 0; i < 4; i++) for(let j = 0; j < 6; j++){ g.fillStyle = `rgba(0,0,0,${rnd() * 0.035})`; g.fillRect(i * 64, j * m * 0.5, 64, m * 0.5); }
    g.strokeStyle = 'rgba(120,116,108,0.5)'; g.lineWidth = 2; for(let i = 0; i <= 4; i++){ g.beginPath(); g.moveTo(i * 64, 0); g.lineTo(i * 64, h); g.stroke(); }
    for(let j = 0; j <= 8; j++){ g.beginPath(); g.moveTo(0, j * m / 2); g.lineTo(w, j * m / 2); g.stroke(); }
    g.fillStyle = '#5a5d62'; g.fillRect(0, h - 1.1 * m, w, 1.1 * m);
    for(let i = 0; i < 500; i++){ g.fillStyle = `rgba(255,255,255,${rnd() * 0.08})`; g.fillRect(rnd() * w, h - rnd() * 1.1 * m, 2, 2); }
    g.fillStyle = '#3c3f44'; g.fillRect(0, h - 1.12 * m, w, 4); g.fillStyle = '#2b2d31'; g.fillRect(0, h - 0.12 * m, w, 0.12 * m); }),
  // ceiling: 1.2 m panels, a light strip every 2.4 m
  ceil: () => tex(256, 256, (g, w, h) => { g.fillStyle = '#a9adb2'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#8a8e93'; g.lineWidth = 3; for(let i = 0; i <= 2; i++){ g.beginPath(); g.moveTo(i * 128, 0); g.lineTo(i * 128, h); g.moveTo(0, i * 128); g.lineTo(w, i * 128); g.stroke(); }
    g.fillStyle = '#ffffff'; g.fillRect(56, 6, 16, 244); }),
  dark: () => tex(128, 128, (g, w, h) => { g.fillStyle = '#4d4f52'; g.fillRect(0, 0, w, h);
    for(let i = 0; i < 900; i++){ const k = 50 + rnd() * 40 | 0; g.fillStyle = `rgba(${k},${k},${k},0.6)`; g.fillRect(rnd() * w, rnd() * h, 2, 2); } }),
  track: () => tex(128, 256, (g, w, h) => { g.fillStyle = '#3a3836'; g.fillRect(0, 0, w, h);
    for(let i = 0; i < 1600; i++){ const k = 40 + rnd() * 50 | 0; g.fillStyle = `rgb(${k},${k - 2},${k - 4})`; g.fillRect(rnd() * w, rnd() * h, 3, 3); }
    g.fillStyle = '#58534d'; for(let y = 0; y < h; y += 42) g.fillRect(8, y, w - 16, 14); }),
  stair: () => tex(128, 128, (g, w, h) => { g.fillStyle = '#b9b6b0'; g.fillRect(0, 0, w, h);
    for(let i = 0; i < 700; i++){ const k = 140 + rnd() * 70 | 0; g.fillStyle = `rgba(${k},${k},${k},0.6)`; g.fillRect(rnd() * w, rnd() * h, 2, 2); }
    g.fillStyle = '#e0b21c'; g.fillRect(0, 0, w, 10); }),
};
function textTex(lines, { w = 1024, h = 256, bg = '#20262d', fg = '#ffffff', band = null, bandH = 0.16, align = 'center' } = {}){
  return tex(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    if(band){ g.fillStyle = band; g.fillRect(0, h * (1 - bandH), w, h * bandH); }
    const usable = band ? h * (1 - bandH) : h;
    const n = lines.length; let y = usable * 0.08;
    for(const [i, ln] of lines.entries()){
      const [text, size, color] = Array.isArray(ln) ? ln : [ln, i === 0 ? 0.5 : 0.24, fg];
      const px = Math.round(usable * size * (n > 2 ? 0.8 : 1));
      g.font = `bold ${px}px "Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif`;
      g.fillStyle = color || fg; g.textAlign = align; g.textBaseline = 'top';
      const x = align === 'center' ? w / 2 : w * 0.05;
      g.fillText(text, x, y, w * 0.92); y += px * 1.15;
    }
  });
}

// a stair's plan profile: flights (s0..s1 along the stair, y0 -> y1) and the
// flat landings between them; segs is both, in order
export function stairProfile(s){
  const drop = s.yTop - s.yBot, n = Math.max(1, Math.ceil(drop / METRO.flightRise - 1e-6));
  const runAll = drop / Math.tan(METRO.stairAngle * Math.PI / 180), land = n > 1 ? (s.len - runAll) / (n - 1) : 0;
  const flights = [], landings = [], segs = []; let at = 0, y = s.yTop;
  for(let i = 0; i < n; i++){
    const f = { s0: at, s1: at + runAll / n, y0: y, y1: y - drop / n }; flights.push(f); segs.push(f); at = f.s1; y = f.y1;
    if(i < n - 1){ const l = { s0: at, s1: at + land, y0: y, y1: y, y }; landings.push(l); segs.push(l); at = l.s1; }
  }
  return { flights, landings, segs };
}

// how far down an exit stair stays open to the kiosk above: past this point
// the stair runs under the street with a sloped ceiling (exit.headroom above
// the steps, exit.slab below the street)
export function stairOpen(s){
  const yt = s.yTop - METRO.exit.slab - METRO.exit.headroom;
  for(const g of stairProfile(s).segs) if(g.y0 >= yt && g.y1 <= yt && g.y0 > g.y1) return g.s0 + (g.y0 - yt) / (g.y0 - g.y1) * (g.s1 - g.s0);
  return s.len;
}
function profileY(prof, at){
  for(const g of prof.segs) if(at <= g.s1 + 1e-6) return g.y0 + (g.y1 - g.y0) * Math.max(0, Math.min(1, (at - g.s0) / Math.max(1e-6, g.s1 - g.s0)));
  return prof.segs[prof.segs.length - 1].y1;
}

// ---------------------------------------------------------------------------
export class Metro {
  constructor(data){
    this.data = data;
    this.stations = data.stations;
    this.levels = data.levels; this.stairs = data.stairs; this.platforms = data.platforms; this.exits = data.exits;
    // kiosk footprints for walker mode and for keeping props out
    // the kiosk covers the pad and the open part of the stair; the rest of the
    // stair runs under the street
    this.kiosks = this.exits.map(e => {
      const st = this.stairs.find(s => s.kind === 'exit' && s.station === e.station && s.ref === e.ref);
      const k = { ...e.kiosk, station: e.station, ref: e.ref };
      if(st){
        const open = Math.min(st.len, stairOpen(st) + 0.4), pad = METRO.exit.pad;
        k.len = pad + open; k.c = add(st.top, st.dir, (open - pad) / 2); k.open = open;
      }
      k.pts = rectPts(k.c, k.dir, k.len, k.w);
      return k;
    });
    this.stationGroups = new Map();
    // platforms whose line has trains (src/trainline.js: a line with two or
    // more platforms here): their tunnels are drawn by src/train.js and their
    // screen doors have openings where the train doors stop
    const per = new Map(); for(const p of this.platforms) per.set(p.line, (per.get(p.line) || 0) + 1);
    this.served = new Set(this.platforms.filter(p => TRAIN.ends[p.line] && per.get(p.line) >= 2).map(p => p.station + '|' + p.line));
    this.psdDoors = [];
    // escalator lanes: t across the stair (perp of dir), dirS +1 = travel
    // down the stair (towards its foot), -1 = travel up to its top
    this.escLanes = [];
    for(const s of this.stairs){
      const W = s.w, prof = stairProfile(s);
      const lanes = s.kind === 'platform'
        ? [{ t0: -W / 2, t1: -W / 2 + 1.0, dirS: 1 }, { t0: -W / 2 + 1.0, t1: -W / 2 + 2.0, dirS: -1 }]
        : [{ t0: -W / 2, t1: -W / 2 + 1.05, dirS: -1 }];
      for(const l of lanes) this.escLanes.push({ stair: s, prof, ...l });
    }
  }
  // the escalator lane under the walker's feet (x, y, z), or null:
  // { vel: {x,y,z} m/s to add to the walker's move, label }
  escalatorAt(x, y, z){
    for(const l of this.escLanes){
      const s = l.stair, [at, t] = local([x, z], s.top, s.dir);
      if(at < -0.45 || at > s.len + 0.45 || t < l.t0 - 0.1 || t > l.t1 + 0.1) continue;
      const fy = profileY(l.prof, Math.max(0, Math.min(s.len, at)));
      if(Math.abs(y - fy) > 1.9) continue;
      let slope = 0;
      for(const g of l.prof.segs) if(at <= g.s1 + 1e-9){ slope = (g.y1 - g.y0) / Math.max(1e-9, g.s1 - g.s0); break; }
      const th = Math.atan(slope), v = ESC_SPEED * l.dirS;
      return { vel: { x: s.dir[0] * v * Math.cos(th), y: v * Math.sin(th), z: s.dir[1] * v * Math.cos(th) },
        label: `捷運${s.station}站 ${s.kind === 'exit' ? '出口' : '月台'}電扶梯` };
    }
    return null;
  }
  // true where a street prop must not stand (inside a kiosk, plus r)
  blocked(x, z, r = 0){
    for(const k of this.kiosks){ const [s, t] = local([x, z], k.c, k.dir);
      if(s >= -k.len / 2 - r - METRO.exit.apron && s <= k.len / 2 + r + 0.6 && Math.abs(t) <= k.w / 2 + r + 0.3) return true;
      // the sign pillar beside the entry (see kiosk())
      if(Math.hypot(s + k.len / 2 + 1.0, t - (k.w / 2 + 1.25)) < 0.9 + r) return true; }
    return false;
  }
  // while the walker is on an exit stair the camera stays below the kiosk
  // header (otherwise it looks down through the entry past the sign)
  camCap(x, z){
    for(const k of this.kiosks){ const [s, t] = local([x, z], k.c, k.dir);
      if(s >= -k.len / 2 - 8 && s <= k.len / 2 && Math.abs(t) <= k.w / 2 + 1) return k.y + METRO.exit.height - 1.0; }
    return null;
  }
  // the walker leaves the street ground out while in a kiosk or underground
  walkerMode(x, y, z){
    if(y < -0.6) return true;
    for(const k of this.kiosks){ const [s, t] = local([x, z], k.c, k.dir); if(Math.abs(s) <= k.len / 2 + 0.2 && Math.abs(t) <= k.w / 2) return true; }
    return false;
  }
  // which station / floor a point is in (HUD), or null on the street
  where(x, y, z){
    if(y > -1.5) return null;
    let best = null, bd = Infinity;
    for(const s of this.stations){ const d = Math.hypot(x - s.c[0], z - s.c[1]); if(d < bd){ bd = d; best = s; } }
    if(!best || bd > 400) return null;
    const lv = this.levels.filter(l => l.station === best.name).sort((a, b) => Math.abs(y - a.y - 1) - Math.abs(y - b.y - 1))[0];
    const pl = lv && lv.kind === 'platform' ? this.platforms.find(p => p.station === best.name && p.y === lv.y) : null;
    const B = lv ? 'B' + Math.round(-lv.y / METRO.levelStep) : '';
    return { station: best, label: `捷運${best.name}站 ${B} ` + (pl ? (METRO.lines[pl.line]?.name || '') + '月台' : '大廳') };
  }
  // floor height under the walker when underground (camera clamp)
  floorBelow(x, y, z){
    let f = null;
    for(const l of this.levels) if(l.y <= y + 0.3 && (f === null || l.y > f) && inPolys(x, z, l.polys)) f = l.y;
    return f;
  }

  // ---- build ------------------------------------------------------------
  // geometry + colliders for every station; returns { colliders:[{trimesh}] }
  build(){
    const out = [];
    for(const st of this.stations){
      const G = new Geo(); this.buildStation(st, G);
      out.push({ station: st, geo: G });
    }
    this.built = out;
    return out;
  }
  buildStation(st, G){
    const name = st.name;
    const levels = this.levels.filter(l => l.station === name);
    const stairs = this.stairs.filter(s => s.station === name);
    const plats = this.platforms.filter(p => p.station === name);
    for(const lv of levels){
      const holeStairs = stairs.filter(s => s.yTop === lv.y && s.kind === 'platform');
      const plat = lv.kind === 'platform' ? plats.filter(p => p.y === lv.y) : [];
      // floor
      G.flat(lv.kind === 'platform' ? 'pfloor' : 'floor', lv.polys, lv.y, false, 1.2);
      // ceiling (also over the stair holes on this level)
      if(lv.kind === 'platform'){
        for(const p of plat){
          const hall = rectPts(p.c, p.u, p.len, p.w + 2 * METRO.track.bed);
          const holes = stairs.filter(s => s.yBot === lv.y && s.kind === 'platform').map(s => rectPts(add(s.top, s.dir, s.len / 2), s.dir, s.len, s.w));
          G.flat('ceil', [[hall, ...holes]], lv.ceil, true, 2.4);
        }
      }else{
        G.flat('ceil', lv.polys, lv.ceil, true, 2.4);
        for(const s of holeStairs) G.flat('ceil', [[rectPts(add(s.top, s.dir, s.len / 2), s.dir, s.len, s.w)]], lv.ceil, true, 2.4);
      }
      // walls, railings, platform doors along every boundary edge
      for(const poly of lv.polys) for(const ring of poly){
        let s = 0;
        for(let i = 0; i < ring.length; i++){
          const a = ring[i], b = ring[(i + 1) % ring.length], L = len2(sub(b, a)); if(L < 0.02) continue;
          const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
          // which side is inside
          const m = add(a, sub(b, a), 0.5), n = perp(u);
          const inLeft = inPolys(m[0] + n[0] * 0.1, m[1] + n[1] * 0.1, lv.polys);
          const [A, B] = inLeft ? [a, b] : [b, a];
          // classify
          const onPSD = plat.find(p => { const la = local(a, p.c, p.u), lb = local(b, p.c, p.u); return Math.abs(Math.abs(la[1]) - p.w / 2) < EPS && Math.abs(Math.abs(lb[1]) - p.w / 2) < EPS; });
          const onHole = holeStairs.find(h => { const c = add(h.top, h.dir, h.len / 2); return [a, b].every(q => { const l = local(q, c, h.dir); return Math.abs(l[0]) <= h.len / 2 + EPS && Math.abs(l[1]) <= h.w / 2 + EPS && (Math.abs(Math.abs(l[0]) - h.len / 2) < EPS || Math.abs(Math.abs(l[1]) - h.w / 2) < EPS); }); });
          for(const [p0, p1] of this.cutOpenings(A, B, lv.openings)){
            if(onPSD) this.psd(G, p0, p1, lv, onPSD);
            else if(onHole) this.railing(G, p0, p1, lv.y);
            else { const q0 = Object.assign([...p0], { s, f: lv.y }); G.wall('wall', q0, p1, lv.y, lv.ceil, [2, 4]); }
          }
          s += L;
        }
      }
    }
    for(const s of stairs) this.stair(G, s, levels);
    for(const p of plats) this.platformHall(G, p, stairs.filter(s => s.yBot === p.y && s.kind === 'platform'));
    for(const e of this.exits.filter(e => e.station === name)) this.kiosk(G, e, st);
    this.concourseFurniture(G, st, levels, stairs, plats);
  }
  // parts of edge A->B left after removing collinear openings
  cutOpenings(A, B, openings){
    const L = len2(sub(B, A)), u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L];
    let iv = [[0, L]];
    for(const [p, q] of openings || []){
      const lp = local(p, A, u), lq = local(q, A, u);
      if(Math.abs(lp[1]) > EPS || Math.abs(lq[1]) > EPS) continue;
      const o0 = Math.min(lp[0], lq[0]), o1 = Math.max(lp[0], lq[0]);
      iv = iv.flatMap(([s0, s1]) => { if(o1 <= s0 || o0 >= s1) return [[s0, s1]]; const r = []; if(o0 > s0) r.push([s0, o0]); if(o1 < s1) r.push([o1, s1]); return r; });
    }
    return iv.filter(([s0, s1]) => s1 - s0 > 0.05).map(([s0, s1]) => [add(A, u, s0), add(A, u, s1)]);
  }
  railing(G, a, b, y){
    // glass balustrade with a steel top rail, solid to 1.1 m
    G.wall('glass', a, b, y, y + 1.05, [1, 1], true, false);
    const ba = [b, a];
    G.wall('glass', ba[0], ba[1], y, y + 1.05, [1, 1], false, false);
    const u = sub(b, a), L = len2(u), d = [u[0] / L, u[1] / L];
    G.box('steel', add(a, u, 0.5), d, L / 2, 0.03, y + 1.05, y + 1.12, false);
  }
  psd(G, a, b, lv, p){
    // full-height platform screen doors: glass panels between posts, a
    // header in the line colour; solid for the walker. Where trains stop
    // the panels leave an opening in front of every train door; the sliding
    // leaves (src/train.js) are listed in this.psdDoors
    const top = lv.y + METRO.psd.height, u = sub(b, a), L = len2(u), d = [u[0] / L, u[1] / L];
    const side = local(add(a, u, 0.5), p.c, p.u)[1] > 0 ? 1 : -1, v = perp(p.u);
    const W = TRAIN.psdDoorWidth, gaps = [];
    if(this.served.has(p.station + '|' + p.line) && Math.abs(d[0] * p.u[0] + d[1] * p.u[1]) > 0.99){
      for(let k = 0; k < TRAIN.cars; k++) for(const dz of TRAIN.doors){
        const zt = ((TRAIN.cars - 1) / 2 - k) * TRAIN.carLen + dz, c = add(p.c, p.u, zt);
        const sa = (c[0] - a[0]) * d[0] + (c[1] - a[1]) * d[1];
        if(sa - W / 2 > 0.3 && sa + W / 2 < L - 0.3) gaps.push(sa);
      }
      gaps.sort((x, y) => x - y);
    }
    // glass panels between the openings
    const panels = []; let s0 = 0;
    for(const g of gaps){ panels.push([s0, g - W / 2]); s0 = g + W / 2; }
    panels.push([s0, L]);
    for(const [p0, p1] of panels){
      const A = add(a, d, p0), B = add(a, d, p1);
      G.wall('glass', A, B, lv.y, top, [1, 1], false, false);
      G.wall('glass', B, A, lv.y, top, [1, 1], false, false);
      const n = Math.max(1, Math.round((p1 - p0) / METRO.psd.panel));
      for(let i = 0; i <= n; i++) G.box('steel', add(A, d, (p1 - p0) * i / n), d, 0.06, 0.08, lv.y, top, false);
    }
    G.collide(a, b, lv.y, top + 0.6);
    for(const g of gaps){
      const c = add(a, d, g), out = [v[0] * side * 0.07, v[1] * side * 0.07];
      this.psdDoors.push({ key: `${p.station}|${p.line}|${side}`, c: add(c, out), d, w: W, y0: lv.y + 0.02, y1: top - 0.04 });
      // door number light over the opening
      G.box('light', add(c, v, -side * 0.12), d, W / 2 - 0.1, 0.02, top - 0.05, top, false);
    }
    G.box('line_' + p.line, add(a, u, 0.5), d, L / 2, 0.1, top, top + 0.45, false);
    G.box('steel', add(a, u, 0.5), d, L / 2, 0.12, top + 0.45, lv.ceil, false);
    // tactile strip on the floor along the doors
    const r = [add(a, v, -side * 0.35), add(b, v, -side * 0.35), add(b, v, -side * 0.65), add(a, v, -side * 0.65)];
    G.flat('tactile', [[r]], lv.y + 0.01, false, 0.6, false);
  }
  platformHall(G, p, stairsHere){
    const v = perp(p.u), bed = METRO.track.bed, yb = p.y - METRO.track.depth, yT = p.y + METRO.track.tunnelTop;
    const hallTop = p.y + METRO.platform.height;
    // a line with trains: src/train.js draws the tunnels from the platform
    // ends on; otherwise a short dead tunnel past each end
    const ext = this.served.has(p.station + '|' + p.line) ? 0 : METRO.track.tunnel;
    for(const side of [-1, 1]){
      const sv = [v[0] * side, v[1] * side];               // from the island towards this track
      const e0 = add(add(p.c, p.u, -p.len / 2), sv, p.w / 2), e1 = add(add(p.c, p.u, p.len / 2), sv, p.w / 2);
      const i0 = add(e0, p.u, -ext), i1 = add(e1, p.u, ext), t0 = add(i0, sv, bed), t1 = add(i1, sv, bed);
      // track bed, hall and tunnels
      G.flat('track', [[[i0, i1, t1, t0]]], yb, false, 2.5, false);
      // platform edge face, seen from the track
      if(side > 0) G.wall('dark', e0, e1, yb, p.y, [2, 2]); else G.wall('dark', e1, e0, yb, p.y, [2, 2]);
      // rails
      const L = p.len + 2 * ext, tc = add(add(i0, sv, bed / 2), p.u, L / 2);
      for(const g of [-0.72, 0.72]) G.box('steel', add(tc, v, g), p.u, L / 2, 0.04, yb, yb + 0.17, false);
      // outer wall facing the island
      const [wa, wb] = side > 0 ? [t1, t0] : [t0, t1];
      G.wall('wall', Object.assign([...wa], { f: yb }), wb, yb, hallTop, [2, 4]);
      // station name boards and a band in the line colour on that wall
      const facing = [-sv[0], -sv[1]], nb = Math.max(1, Math.floor(p.len / 24));
      for(let k = 0; k < nb; k++){
        const s0 = -p.len / 2 + (k + 0.5) * p.len / nb, c = add(add(p.c, p.u, s0), sv, p.w / 2 + bed - 0.04);
        G.sign('name|' + p.station + '|' + p.line, c, facing, 2.2, p.y + 1.5, p.y + 2.5, false);
      }
      G.sign('line_' + p.line, add(p.c, sv, p.w / 2 + bed - 0.03), facing, p.len / 2 + ext, p.y + 2.75, p.y + 2.95, false);
      for(const sgn of [-1, 1]){
        const su = [p.u[0] * sgn, p.u[1] * sgn];           // out of the hall at this end
        const a0 = add(add(p.c, su, p.len / 2), sv, p.w / 2), a1 = add(a0, su, ext), b0 = add(a0, sv, bed), b1 = add(a1, sv, bed);
        if(ext > 0){
          // tunnel roof
          G.flat('dark', [[[a0, a1, b1, b0]]], yT, true, 2, false);
          // wall between the two tunnels, facing this track
          if(side * sgn > 0) G.wall('dark', a0, a1, yb, yT, [2, 2], false); else G.wall('dark', a1, a0, yb, yT, [2, 2], false);
          // the far end of the tunnel, facing back to the hall
          if(side * sgn > 0) G.wall('black', a1, b1, yb, yT, [1, 1], false, false); else G.wall('black', b1, a1, yb, yT, [1, 1], false, false);
        }
        // header over the tunnel mouth, facing into the hall
        if(side * sgn > 0) G.wall('wall', a0, b0, yT, hallTop, [2, 4], false); else G.wall('wall', b0, a0, yT, hallTop, [2, 4], false);
      }
    }
    // the end of the island seen through its glass end: a wall across the
    // gap between the two tunnels (nothing is built there)
    for(const sgn of [-1, 1]){
      const su = [p.u[0] * sgn, p.u[1] * sgn], e = add(p.c, su, p.len / 2 + 0.3);
      let A = add(e, v, -p.w / 2), B = add(e, v, p.w / 2);
      const n = perp(sub(B, A)); if(n[0] * su[0] + n[1] * su[1] > 0) [A, B] = [B, A];
      G.wall('wall', A, B, yb, hallTop, [2, 4], false);
    }
    // next-train boards hanging over the island, readable along it
    for(const sOff of [-p.len / 4, p.len / 4])
      G.sign('next|' + p.line, add(p.c, p.u, sOff), p.u, 1.9, p.y + 2.85, p.y + 3.6, true);
    // columns down the middle of the island, clear of the stairs
    const stepC = METRO.platform.column;
    for(let s = -p.len / 2 + stepC / 2; s < p.len / 2; s += stepC){
      const c = add(p.c, p.u, s);
      if(stairsHere.some(h => { const l = local(c, add(h.top, h.dir, h.len / 2), h.dir); return Math.abs(l[0]) < h.len / 2 + 2 && Math.abs(l[1]) < h.w / 2 + 1; })) continue;
      G.box('column', c, p.u, 0.35, 0.35, p.y, p.y + METRO.platform.height, true, 1);
      // benches either side of the column
      for(const t of [-1.2, 1.2]) G.box('bench', add(add(c, v, t), p.u, 1.6), p.u, 0.9, 0.22, p.y, p.y + 0.45, true);
    }
  }
  stair(G, s, levels){
    const v = perp(s.dir), drop = s.yTop - s.yBot, n = Math.max(2, Math.round(drop / 0.165)), rise = drop / n, run = s.len / n;
    const top = s.top, W = s.w, bot = add(top, s.dir, s.len);
    // flights of steps with flat landings between them (as tools/build-metro.mjs
    // sized the stair); the walker walks on a ramp along the step middles
    const prof = stairProfile(s);
    for(const f of prof.flights){
      const n = Math.max(2, Math.round((f.y0 - f.y1) / 0.165)), rise = (f.y0 - f.y1) / n, run = (f.s1 - f.s0) / n;
      for(let i = 0; i < n; i++){
        const c = add(top, s.dir, f.s0 + (i + 0.5) * run), y1 = f.y0 - (i + 0.5) * rise;
        G.box('stair', c, s.dir, run / 2, W / 2, y1 - rise * 1.5, y1, false, 0.3);
      }
    }
    for(const l of prof.landings){
      const c = add(top, s.dir, (l.s0 + l.s1) / 2);
      G.box('stair', c, s.dir, (l.s1 - l.s0) / 2, W / 2, l.y - 0.3, l.y, false, 0.6);
    }
    const a = add(top, v, -W / 2), b = add(top, v, W / 2), c = add(bot, v, W / 2), d = add(bot, v, -W / 2);
    for(const seg of prof.segs){
      const p0 = add(top, s.dir, seg.s0), p1 = add(top, s.dir, seg.s1), m = G.cv.length / 3;
      for(const [q, y] of [[add(p0, v, -W / 2), seg.y0], [add(p0, v, W / 2), seg.y0], [add(p1, v, W / 2), seg.y1], [add(p1, v, -W / 2), seg.y1]]) G.cv.push(q[0], y + 0.01, q[1]);
      G.ci.push(m, m + 1, m + 2, m, m + 2, m + 3);
    }
    // shaft side walls facing the stair, from the lower floor up to the upper floor
    const lo = levels.find(l => l.y === s.yBot), ceilLo = lo ? lo.ceil : s.yBot + 4;
    const yHi = s.kind === 'exit' ? s.yTop + 0.02 : s.yTop;
    G.wall('wall', Object.assign([...a], { f: s.yBot }), d, s.yBot, yHi, [2, 4]);
    G.wall('wall', Object.assign([...c], { f: s.yBot }), b, s.yBot, yHi, [2, 4]);
    if(s.kind === 'exit'){
      // under the street: a sloped ceiling over the steps, the slab edge
      // facing up the stair, and a header from that ceiling up to the
      // landing ceiling at the foot
      const E = METRO.exit, open = stairOpen(s);
      if(open < s.len - 0.01){
        const cuts = [open, ...prof.segs.map(g => g.s1).filter(x => x > open + 0.01 && x < s.len - 0.01), s.len];
        for(let i = 0; i + 1 < cuts.length; i++){
          const s0 = cuts[i], s1 = cuts[i + 1], y0 = profileY(prof, s0) + E.headroom, y1 = profileY(prof, s1) + E.headroom;
          const p0 = add(top, s.dir, s0), p1 = add(top, s.dir, s1);
          const A = add(p0, v, -W / 2), B = add(p0, v, W / 2), C = add(p1, v, W / 2), D = add(p1, v, -W / 2);
          G.quad('ceil', [A[0], y0, A[1]], [D[0], y1, D[1]], [C[0], y1, C[1]], [B[0], y0, B[1]],
            [[0, s0 / 2.4], [0, s1 / 2.4], [W / 2.4, s1 / 2.4], [W / 2.4, s0 / 2.4]], null, true);
        }
        const po = add(top, s.dir, open), yc = profileY(prof, open) + E.headroom;
        G.wall('wall', Object.assign(add(po, v, -W / 2), { f: yc }), add(po, v, W / 2), yc, yHi, [2, 4], true);
        const yFoot = s.yBot + E.headroom;
        if(ceilLo > yFoot + 0.01) G.wall('wall', Object.assign([...c], { f: yFoot }), d, yFoot, ceilLo, [2, 4], true);
      }else G.wall('wall', Object.assign([...c], { f: ceilLo }), d, ceilLo, yHi, [2, 4], true);
    }else{
      // header over the bottom opening, from the lower ceiling to the upper floor
      G.wall('wall', Object.assign([...c], { f: ceilLo }), d, ceilLo, yHi, [2, 4], true);
    }
    // handrails on both sides and down the middle of wide stairs
    for(const t of [-W / 2 + 0.08, W / 2 - 0.08]) for(const seg of prof.segs){
      const r0 = add(add(top, s.dir, seg.s0), v, t), r1 = add(add(top, s.dir, seg.s1), v, t);
      G.quad('steel', [r0[0], seg.y0 + 0.9, r0[1]], [r1[0], seg.y1 + 0.9, r1[1]], [r1[0], seg.y1 + 0.96, r1[1]], [r0[0], seg.y0 + 0.96, r0[1]], undefined, 1, false);
      G.quad('steel', [r1[0], seg.y1 + 0.9, r1[1]], [r0[0], seg.y0 + 0.9, r0[1]], [r0[0], seg.y0 + 0.96, r0[1]], [r1[0], seg.y1 + 0.96, r1[1]], undefined, 1, false);
    }
    // escalator lanes over one strip of the stair: side panels and handrails
    // along the profile (visual only; the stair ramp collider carries the
    // walker and the steps themselves are instanced in addTo/update)
    for(const l of this.escLanes.filter(q => q.stair === s)){
      for(const t of [l.t0 + 0.04, l.t1 - 0.04]) for(const seg of prof.segs){
        const p0 = add(add(top, s.dir, seg.s0), v, t), p1 = add(add(top, s.dir, seg.s1), v, t);
        for(const flip of [0, 1]){
          const A = [p0[0], seg.y0 + 0.02, p0[1]], B = [p1[0], seg.y1 + 0.02, p1[1]],
                C = [p1[0], seg.y1 + 0.92, p1[1]], D = [p0[0], seg.y0 + 0.92, p0[1]];
          if(flip) G.quad('esc_side', B, A, D, C, undefined, 1, false);
          else G.quad('esc_side', A, B, C, D, undefined, 1, false);
        }
        // handrail strip on top of the panel
        const o = [v[0] * 0.045, v[1] * 0.045];
        G.quad('esc_rail', [p0[0] - o[0], seg.y0 + 0.95, p0[1] - o[1]], [p1[0] - o[0], seg.y1 + 0.95, p1[1] - o[1]],
          [p1[0] + o[0], seg.y1 + 0.95, p1[1] + o[1]], [p0[0] + o[0], seg.y0 + 0.95, p0[1] + o[1]], undefined, 1, false);
      }
      // yellow comb plates where the lane meets the floors
      for(const [at, yy] of [[0.25, s.yTop], [s.len - 0.25, s.yBot]])
        G.box('tactile', add(add(top, s.dir, at), v, (l.t0 + l.t1) / 2), s.dir, 0.28, (l.t1 - l.t0) / 2 - 0.05, yy + 0.005, yy + 0.035, false);
    }
    // signs over the stair top and at its foot, both ways through it:
    // line / to-platform going down, to-exit coming back up, and the
    // escalator direction over each lane
    if(s.kind === 'platform'){
      const lv = levels.find(l => l.y === s.yTop), yS = (lv ? lv.ceil : s.yTop + 4) - 0.85;
      G.sign('sline|' + s.line, add(top, s.dir, -0.4), [-s.dir[0], -s.dir[1]], Math.min(W / 2, 1.9), yS, yS + 0.6);
      G.sign('toplat', add(top, s.dir, -0.46), [-s.dir[0], -s.dir[1]], Math.min(W / 2, 1.6), yS - 0.78, yS - 0.06);
      const yF = ceilLo - 0.7;
      G.sign('toexit', add(bot, s.dir, 0.6), s.dir, Math.min(W / 2, 1.6), yF, yF + 0.62);
      // escalator lanes: down lane t in [-W/2, -W/2+1], up lane next to it
      G.sign('escdown', add(add(top, s.dir, -0.4), v, -W / 2 + 0.5), [-s.dir[0], -s.dir[1]], 0.52, s.yTop + 1.55, s.yTop + 2.07);
      G.sign('escup', add(add(bot, s.dir, 0.6), v, -W / 2 + 1.5), s.dir, 0.52, s.yBot + 1.55, s.yBot + 2.07);
    }else{
      const yS = ceilLo - 0.7;
      G.sign('sexit|' + s.ref, add(bot, s.dir, 0.6), s.dir, Math.min(W / 2, 1.3), yS, yS + 0.5);
      G.sign('toplat', add(bot, s.dir, 0.66), [-s.dir[0], -s.dir[1]], Math.min(W / 2, 1.6), yS, yS + 0.62);
      // the exit escalator lane runs up to the street
      G.sign('escup', add(add(bot, s.dir, 0.6), v, -W / 2 + 0.52), s.dir, 0.52, s.yBot + 1.55, s.yBot + 2.07);
    }
  }
  kiosk(G, e, st){
    const k = this.kiosks.find(q => q.station === e.station && q.ref === e.ref) || e.kiosk, d = k.dir, v = perp(d), y = k.y, H = METRO.exit.height, hw = k.w / 2, hl = k.len / 2, t = METRO.exit.wall;
    // pad floor from the entry to the stair top, and the edge of the opening
    const f0 = add(k.c, d, -hl - 0.6), f1 = add(k.c, d, -hl + METRO.exit.pad);
    const pad = [add(f0, v, -hw), add(f1, v, -hw), add(f1, v, hw), add(f0, v, hw)];
    G.flat('k_floor', [[pad]], y + 0.012, false, 1.2);
    // floor over the street slab between the end of the opening and the back wall
    const es = this.stairs.find(q => q.kind === 'exit' && q.station === e.station && q.ref === e.ref);
    if(es && k.open !== undefined){
      const g0 = add(es.top, d, stairOpen(es)), g1 = add(k.c, d, hl);
      if(Math.hypot(g1[0] - g0[0], g1[1] - g0[1]) > 0.02) G.flat('k_floor', [[[add(g0, v, -hw), add(g1, v, -hw), add(g1, v, hw), add(g0, v, hw)]]], y + 0.012, false, 1.2);
    }
    // side walls and back wall: stone base, glass above, steel frame; solid
    for(const sgn of [-1, 1]){
      const c = add(k.c, v, sgn * (hw - t / 2));
      G.box('k_stone', c, d, hl, t / 2, y - 0.02, y + 1.0, true);
      G.box('k_glass', c, d, hl, t / 4, y + 1.0, y + H, true);
      for(let s = -hl; s <= hl + 0.01; s += k.len / Math.round(k.len / 1.6)) G.box('k_frame', add(c, d, s), d, 0.05, t / 2 + 0.01, y + 1.0, y + H, false);
    }
    const bc = add(k.c, d, hl - t / 2);
    G.box('k_stone', bc, d, t / 2, hw, y - 0.02, y + 1.0, true);
    G.box('k_glass', bc, d, t / 4, hw, y + 1.0, y + H, true);
    // roof with an overhang, and the sign over the entry
    G.box('k_roof', add(k.c, d, -0.3), d, hl + 0.6, hw + 0.25, y + H, y + H + 0.22, true);
    G.sign('ksign|' + e.station + '|' + e.ref, add(k.c, d, -hl - 0.61), [-d[0], -d[1]], hw + 0.2, y + H - 0.62, y + H - 0.02, true);
    // canopy light strip under the roof's street edge
    G.box('light', add(k.c, d, -hl - 0.55), d, 0.09, hw + 0.1, y + H - 0.74, y + H - 0.64, false);
    // tall sign pillar beside the entry: station name boards on all four
    // faces at 4.2-5.5 m, readable from 50-80 m down the street (the
    // kiosk sign alone hides behind traffic and street trees)
    const pc = add(add(k.c, d, -hl - 1.0), v, hw + 1.25);
    G.box('k_stone', pc, d, 0.55, 0.55, y - 0.05, y + 0.35, true);
    G.box('k_frame', pc, d, 0.15, 0.15, y, y + 5.45, true);
    G.box('line_' + (st.lines?.[0] || 'BL'), pc, d, 0.24, 0.24, y + 2.1, y + 2.75, false);
    G.box('k_stone', pc, d, 2.65, 0.16, y + 4.15, y + 5.45, false);
    G.box('k_stone', pc, d, 0.16, 2.65, y + 4.15, y + 5.45, false);
    G.box('light', pc, d, 2.6, 0.2, y + 4.0, y + 4.13, false);
    G.box('light', pc, d, 0.2, 2.6, y + 4.0, y + 4.13, false);
    const pkey = 'kpillar|' + e.station + '|' + e.ref;
    G.sign(pkey, add(pc, d, -0.17), [-d[0], -d[1]], 2.6, y + 4.15, y + 5.45, true);
    G.sign(pkey, add(pc, v, 0.17), v, 2.6, y + 4.15, y + 5.45, true);
    // line-colour ground guide with chevrons, from the street into the entry
    const entry = add(k.c, d, -hl - 0.6), gy = y + 0.17;
    const gA = add(add(entry, d, -8), v, -0.6), gB = add(add(entry, d, -8), v, 0.6);
    const gC = add(add(entry, d, 0.4), v, 0.6), gD = add(add(entry, d, 0.4), v, -0.6);
    G.quad('guide_' + (st.lines?.[0] || 'BL'), [gA[0], gy, gA[1]], [gB[0], gy, gB[1]], [gC[0], gy, gC[1]], [gD[0], gy, gD[1]], undefined, 1, false);
    for (const back of [6.2, 3.2]) {
      const tip = add(entry, d, -back + 0.55);
      for (const sgn of [-1, 1]) {
        const b = add(add(entry, d, -back - 0.35), v, sgn * 0.5);
        const q = [[b[0], gy + 0.012, b[1]], [tip[0], gy + 0.012, tip[1]],
          [tip[0] + v[0] * 0.13, gy + 0.012, tip[1] + v[1] * 0.13], [b[0] + v[0] * 0.13, gy + 0.012, b[1] + v[1] * 0.13]];
        G.quad('light', ...q, undefined, 1, false);
        G.quad('light', q[3], q[2], q[1], q[0], undefined, 1, false);
      }
    }
    // lamp posts flanking the entry
    for (const sgn of [-1, 1]) {
      const lp = add(entry, v, sgn * (hw + 0.55));
      G.box('k_frame', lp, d, 0.07, 0.07, y, y + 3.3, true);
      G.box('light', lp, d, 0.32, 0.14, y + 3.3, y + 3.48, false);
    }
    // shaft walls between the street and the stair top are the stair's
  }
  concourseFurniture(G, st, levels, stairs, plats){
    for(const p of plats){
      const cc = p.concourse; if(!cc) continue;
      const lv = levels.find(l => l.kind === 'concourse'); if(!lv) continue;
      // hanging to-platform sign over the paid-area centre
      G.sign('toplat', cc.c, cc.u, 1.9, lv.y + 2.55, lv.y + 3.3, true);
      const v = perp(cc.u);
      // fare gates across the concourse at both ends of the paid area
      for(const sgn of [-1, 1]){
        const s = sgn * (cc.stairLen / 2 + METRO.concourse.gateGap);
        if(Math.abs(s) > cc.len / 2 - 2) continue;
        for(let tq = -cc.w / 2 + 1.0; tq <= cc.w / 2 - 1.0; tq += METRO.concourse.gatePitch){
          const c = add(add(cc.c, cc.u, s), v, tq);
          if(!inPolys(c[0], c[1], lv.polys)) continue;
          G.box('gate', c, cc.u, 0.75, 0.14, lv.y, lv.y + 1.0, true);
          G.box('gate_top', add(c, cc.u, -0.5), cc.u, 0.09, 0.08, lv.y + 1.0, lv.y + 1.02, false);
        }
      }
      // columns along the concourse, clear of holes and gates
      for(let s = -cc.len / 2 + 6; s < cc.len / 2 - 3; s += 9) for(const tq of [-cc.w / 4, cc.w / 4]){
        const c = add(add(cc.c, cc.u, s), v, tq);
        if(!inPolys(c[0], c[1], lv.polys)) continue;
        if(Math.abs(Math.abs(s) - (cc.stairLen / 2 + METRO.concourse.gateGap)) < 2) continue;
        if(stairs.some(h => { const l = local(c, add(h.top, h.dir, h.len / 2), h.dir); return Math.abs(l[0]) < h.len / 2 + 2 && Math.abs(l[1]) < h.w / 2 + 1.5; })) continue;
        G.box('column', c, cc.u, 0.4, 0.4, lv.y, lv.ceil, true, 1);
      }
    }
  }

  // ---- three.js ---------------------------------------------------------
  materials(){
    if(this.mats) return this.mats;
    const basic = (o) => new THREE.MeshBasicMaterial({ vertexColors: true, ...o });
    const lit = (o) => new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.1, ...o });
    const t = k => { const x = T[k](); return x; };
    const M = {
      floor: basic({ map: t('floor') }), pfloor: basic({ map: t('floor'), color: 0xe8e6e0 }), ceil: basic({ map: t('ceil') }),
      wall: basic({ map: t('wall') }), dark: basic({ map: t('dark') }), track: basic({ map: t('track') }), black: basic({ color: 0x050505 }),
      stair: basic({ map: t('stair') }), steel: basic({ color: 0x9aa0a6 }), column: basic({ map: t('wall'), color: 0xdcd8d0 }),
      glass: basic({ color: 0x9fc2c8, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }),
      tactile: basic({ color: 0xe0b21c }), bench: basic({ color: 0x6b6f75 }), gate: basic({ color: 0x8c9298 }), gate_top: basic({ color: 0x2f9e4f }),
      esc_side: basic({ color: 0xb9bec4 }), esc_rail: basic({ color: 0x24272b }),
      k_floor: lit({ map: t('floor') }), k_stone: lit({ color: 0x55595e, roughness: 0.8 }), k_frame: lit({ color: 0x7c8186, metalness: 0.6, roughness: 0.35 }),
      k_glass: lit({ color: 0x86a9b4, transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0.3, depthWrite: false }),
      k_roof: lit({ color: 0x8a8f95, metalness: 0.5, roughness: 0.4 }),
    };
    for(const [k, L] of Object.entries(METRO.lines)){ M['line_' + k] = basic({ color: L.color }); M['guide_' + k] = basic({ color: L.color }); }
    M.light = basic({ color: new THREE.Color(1, 1, 1).multiplyScalar(2.2) });
    this.mats = M; return M;
  }
  // signs are made on demand from the material key
  signMat(key){
    const M = this.mats; if(M[key]) return M[key];
    const [kind, a, b] = key.split('|'), hex = c => '#' + c.toString(16).padStart(6, '0');
    let tx = null, lit = false;
    if(kind === 'name'){ const S = this.stations.find(s => s.name === a), L = METRO.lines[b];
      tx = textTex([[a, 0.5, '#ffffff'], [S?.nameEn || '', 0.22, '#d9dde2']], { band: L ? hex(L.color) : '#888888', bg: '#1d2329' }); }
    else if(kind === 'sline'){ const L = METRO.lines[a];
      tx = textTex([[(L?.name || '') + '  月台', 0.46, '#ffffff'], [(L?.en || '') + ' Platform', 0.24, '#f2f2f2']], { w: 1024, h: 160, bg: L ? hex(L.color) : '#444444' }); }
    else if(kind === 'sexit'){
      tx = textTex([[`出口 ${a}`, 0.5, '#ffd21f'], [`Exit ${a}`, 0.26, '#ffffff']], { w: 768, h: 192, bg: '#15181c' }); }
    else if(kind === 'ksign'){ const S = this.stations.find(s => s.name === a); lit = true;
      tx = textTex([[`捷運${a}站  出口 ${b}`, 0.42, '#ffffff'], [`MRT ${S?.nameEn || ''} Sta.  Exit ${b}`, 0.2, '#e8eef2']], { w: 1024, h: 200, bg: '#24609e' }); }
    else if(kind === 'kpillar'){ const S = this.stations.find(s => s.name === a); lit = true;
      const L = METRO.lines[S?.lines?.[0]];
      tx = textTex([[`捷運${a}站`, 0.52, '#ffffff'], [`出口 ${b} · MRT ${S?.nameEn || ''}`, 0.24, '#e8eef2']],
        { w: 1024, h: 256, bg: '#141a20', band: L ? hex(L.color) : '#24609e' }); }
    else if(kind === 'toplat'){
      tx = textTex([['往月台', 0.5, '#ffffff'], ['To Platform', 0.26, '#e8eef2']], { w: 768, h: 192, bg: '#0b5fa5' }); }
    else if(kind === 'toexit'){
      tx = textTex([['往出口', 0.5, '#ffd21f'], ['Exit', 0.26, '#ffffff']], { w: 768, h: 192, bg: '#15181c' }); }
    else if(kind === 'escup'){
      tx = textTex([['電扶梯 ↑', 0.44, '#ffffff'], ['Up', 0.26, '#e8eef2']], { w: 512, h: 256, bg: '#1d6e3c' }); }
    else if(kind === 'escdown'){
      tx = textTex([['電扶梯 ↓', 0.44, '#ffffff'], ['Down', 0.26, '#e8eef2']], { w: 512, h: 256, bg: '#1d6e3c' }); }
    else if(kind === 'next'){ const L = METRO.lines[a];
      tx = textTex([['下一班列車', 0.46, '#ffd83d'], [(L?.name || '') + ' Next train', 0.24, '#ffffff']],
        { w: 1024, h: 200, bg: '#0d1116', band: L ? hex(L.color) : '#444444' }); }
    const m = lit ? new THREE.MeshStandardMaterial({ map: tx, roughness: 0.5, emissive: 0xffffff, emissiveMap: tx, emissiveIntensity: 0.35 })
                  : new THREE.MeshBasicMaterial({ map: tx, vertexColors: true });
    M[key] = m; return m;
  }
  // meshes for one station group
  addTo(scene){
    const M = this.materials();
    for(const { station, geo } of this.built){
      const grp = new THREE.Group(); grp.name = 'metro-' + station.name;
      for(const [key, p] of geo.parts){
        if(!p.idx.length) continue;
        let mat = M[key];
        if(!mat) mat = this.signMat(key);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(p.pos, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(p.uv, 2));
        g.setAttribute('color', new THREE.Float32BufferAttribute(p.col, 3));
        g.setIndex(p.idx); g.computeVertexNormals(); g.computeBoundingSphere();
        const mesh = new THREE.Mesh(g, mat);
        const above = key.startsWith('k_') || key.startsWith('ksign') || key.startsWith('kpillar') || key.startsWith('guide_');
        mesh.renderOrder = above ? 0 : UNDER_ORDER;
        if(above){ mesh.castShadow = !key.includes('glass'); mesh.receiveShadow = true; }
        mesh.name = 'metro-' + key;
        grp.add(mesh);
      }
      scene.add(grp); this.stationGroups.set(station.name, grp);
    }
    // animated escalator steps: one instanced mesh for every lane, the steps
    // stay level and travel along the stair profile (see update)
    let n = 0;
    for(const l of this.escLanes){
      l.arc = []; let acc = 0;
      for(const g of l.prof.segs){ const d = Math.hypot(g.s1 - g.s0, g.y1 - g.y0); l.arc.push({ g, a0: acc, d }); acc += d; }
      l.total = acc; n += Math.ceil(acc / ESC_STEP) + 1;
    }
    const stepGeo = new THREE.BoxGeometry(1, 0.09, 0.4);
    this.escSteps = new THREE.InstancedMesh(stepGeo, new THREE.MeshBasicMaterial({ color: 0x3d4249 }), n);
    this.escSteps.count = 0; this.escSteps.frustumCulled = false;
    this.escSteps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.escSteps.renderOrder = UNDER_ORDER; this.escSteps.name = 'metro-esc-steps';
    scene.add(this.escSteps);
  }
  // the street surfaces leave out the exit stair openings
  setHoles(){
    const H = metroHoles.uMetroHoles.value; let n = 0;
    for(const s of this.stairs) if(s.kind === 'exit' && n < HOLE_MAX){
      const open = Math.min(s.len, stairOpen(s) + 0.2), c = add(s.top, s.dir, open / 2);
      H[n * 2].set(c[0], c[1], s.dir[0], s.dir[1]); H[n * 2 + 1].set(open / 2, s.w / 2, s.yTop + 0.2, 0); n++;
    }
    baseHoleN = n;
    metroHoles.uMetroHoleN.value = n;
  }
  // physics: one fixed trimesh per station
  addColliders(RAPIER, world){
    this.colliders = [];
    for(const { geo } of this.built){
      if(!geo.ci.length) continue;
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      const c = world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(geo.cv), new Uint32Array(geo.ci)).setFriction(0.9), body);
      this.colliders.push(c);
    }
    return this.colliders;
  }
  // show a station only within reach (draw calls); run the escalator steps
  update(x, z){
    let any = false;
    for(const st of this.stations){ const g = this.stationGroups.get(st.name); if(g){ g.visible = Math.hypot(x - st.c[0], z - st.c[1]) < METRO.showWithin; any = any || g.visible; } }
    if(!this.escSteps) return;
    if(!any){ this.escSteps.count = 0; return; }
    const t = (typeof performance !== 'undefined' ? performance.now() : 0) / 1000;
    const m = this._escM || (this._escM = new THREE.Matrix4());
    const X = this._escX || (this._escX = new THREE.Vector3()), Y = new THREE.Vector3(0, 1, 0), Z = this._escZ || (this._escZ = new THREE.Vector3());
    let i = 0;
    for(const l of this.escLanes){
      const s = l.stair, v = perp(s.dir), tc = (l.t0 + l.t1) / 2, w = (l.t1 - l.t0) - 0.14;
      X.set(v[0] * w, 0, v[1] * w); Z.set(s.dir[0] * 0.4, 0, s.dir[1] * 0.4);
      const off = ((t * ESC_SPEED * l.dirS) % ESC_STEP + ESC_STEP) % ESC_STEP;
      for(let a = off; a < l.total; a += ESC_STEP){
        const seg = l.arc.find(q => a <= q.a0 + q.d) || l.arc[l.arc.length - 1];
        const f = seg.d ? (a - seg.a0) / seg.d : 0, at = seg.g.s0 + (seg.g.s1 - seg.g.s0) * f, yy = seg.g.y0 + (seg.g.y1 - seg.g.y0) * f;
        const c = add(add(s.top, s.dir, at), v, tc);
        m.makeBasis(X, Y, Z); m.setPosition(c[0], yy + 0.015, c[1]);
        this.escSteps.setMatrixAt(i++, m);
      }
    }
    this.escSteps.count = i; this.escSteps.instanceMatrix.needsUpdate = true;
  }
}
