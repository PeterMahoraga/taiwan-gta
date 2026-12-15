import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { signMesh } from './airport.js';
import { decodeChunk, BUILDING_TYPES } from './chunkbin.js';
import { LABEL_KINDS, AERO_KINDS } from './config/island.js';
import { POI, FACADE_TYPES, FACADE_LABEL, AIRPORT_TERMINALS, poiHash } from './config/poi.js';

// Enterable POI facilities + entrance facades, streamed around the player
// (r14 audit: 「擺設型」建築逐類審查). What was there before: Taipei chunk
// POIs were decoded and thrown away, island tiles have no POIs, and
// hospital/school/temple/station buildings were solid facade-textured
// boxes with no door, sign or lobby. This module adds, per kind:
//
//   convenience  enterable store (glass front, door opening, shelves,
//                fridge wall, counter, lightbox sign). In Taipei it sits
//                beside the road nearest a real OSM shop=convenience POI;
//                outside, procedural roadside lots on a stable hash grid.
//                The host OSM building stays solid, so the store is a
//                roadside unit at the POI's street, never carved into it.
//   gas          canopy + pump islands + price totem + enterable mini
//                shop, drive-through lanes; F = fuel, H = repair.
//   restaurant / enterable roadside shops (r15). No shipped data has
//   pharmacy /   these POIs, so they are sited procedurally on hash cells
//   bank         island-wide (Taipei included, spaced clear of the real
//                convenience stores); if a future OSM re-fetch puts real
//                POIs in the chunks those are preferred. F = meal /
//                medicine / deposit at the counter, ATM withdraws.
//   hospital /   entrance annex attached to a real OSM footprint of that
//   school /     type (island tiles island-wide, city chunks in Taipei):
//   temple /     canopy, big canvas sign, steps/plaza, night lights and,
//   station      where the street leaves room, a shallow enterable lobby
//                (急診大廳 / 校門 / 廟埕+正殿 / 車站大廳). Where it does
//                not, facade treatment only and stats say so.
//   terminal     generic airport terminal (entrance sign, check-in hall,
//                counters, security arch, airside doors to the apron)
//                placed at the verified anchors in config/poi.js
//                （桃園 T1/T2、清泉崗、小港）; 松山 is src/airport.js.
//
// Local frame for every facility: group at (x, groundY, z), rotation.y =
// yaw, local +z is the entrance/front side, local x runs along the street.
// Colliders are oriented boxes in that frame; addColliders(RAPIER, world)
// follows the airport.js / mrt.js convention and bodies then stream with
// the facilities. Money/health/repair go out as economy-style events
// (applyEconomyEvents in src/economy.js consumes them); fuel has no
// system in the game yet, so it is an event + onEvent callback for main.
// Bank balance lives in state.bankBalance via {type:'bank', balance}
// events (snapshot may pass bankBalance in; the module also tracks it
// internally so it works before main wires the field).
//
//   const poi = new PoiFacilities(scene, {
//     islandData,                              // tiles: buildings/labels/cover
//     groundAt: (x, z) => y,
//     roadPoint: (x, z, maxR) => ({ x, z, cx, cz, w, yaw } | null),
//     coverAt: (x, z) => 0|1|2|3|null,         // default islandData.coverAt
//     exclude: (x, z) => bool,                 // airport / MRT entrances...
//     onEvent: ev => {},
//   });
//   poi.addColliders(RAPIER, world);
//   const events = poi.update(dt, focus, { night, inVehicle, speed,
//                                         money, health, carHealth });
//   poi.prompt()          // '按 F ...' or ''
//   poi.interact()        // F key; poi.interact('repair') for H

// ---- shared materials (one set for every facility: draw calls stay low) --
let MATS = null;
function mats(){
  if (MATS) return MATS;
  MATS = {
    solid: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.05 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x9fc8dc, transparent: true, opacity: 0.36,
      roughness: 0.15, metalness: 0.3, side: THREE.DoubleSide, depthWrite: false }),
    glow: new THREE.MeshBasicMaterial({ vertexColors: true }),
    nightGlow: new THREE.MeshBasicMaterial({ vertexColors: true }),
  };
  return MATS;
}

// ---- geometry batch: many coloured boxes/cylinders merged into one mesh --
class Batch {
  constructor(){ this.geos = []; }
  add(geo, color){
    const c = new THREE.Color(color), n = geo.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++){ a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
    this.geos.push(geo.index ? geo.toNonIndexed() : geo);
    return this;
  }
  // axis-aligned box by ranges
  box(x0, x1, y0, y1, z0, z1, color){
    const g = new THREE.BoxGeometry(Math.max(x1 - x0, 0.01), Math.max(y1 - y0, 0.01), Math.max(z1 - z0, 0.01));
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return this.add(g, color);
  }
  // centred box, optionally turned (ry around Y, rx around X for roof slabs)
  boxAt(cx, cy, cz, w, h, d, color, ry = 0, rx = 0){
    const g = new THREE.BoxGeometry(w, h, d);
    if (rx) g.rotateX(rx);
    if (ry) g.rotateY(ry);
    g.translate(cx, cy, cz);
    return this.add(g, color);
  }
  cyl(x, z, r, y0, y1, color, seg = 10){
    const g = new THREE.CylinderGeometry(r, r, Math.max(y1 - y0, 0.01), seg);
    g.translate(x, (y0 + y1) / 2, z);
    return this.add(g, color);
  }
  build(mat, shadow = true){
    if (!this.geos.length) return null;
    const m = new THREE.Mesh(mergeGeometries(this.geos, false), mat);
    m.castShadow = shadow; m.receiveShadow = true;
    this.geos = [];
    return m;
  }
}

// A wall run with openings. axis 'x': wall along x at fixed z; axis 'z':
// wall along z at fixed x. openings: [{ c (centre along run), w, h,
// glass }] — a glass opening is a solid pane, a plain one is a doorway
// (lintel above, no collider below it, so the player walks through).
// Solid segments and lintels each get a matching collider box.
function wallRun(B, G, cols, { axis, at, from, to, h, t = 0.26, color, y0 = 0, openings = [], doors = null }){
  const seg = (a, b, ya, yb, col = color) => {
    if (b - a < 0.02 || yb - ya < 0.02) return;
    if (axis === 'x'){
      B.box(a, b, ya, yb, at - t / 2, at + t / 2, col);
      cols.push({ x: (a + b) / 2, z: at, hx: (b - a) / 2, hz: t / 2, y0: ya, y1: yb, label: 'wall' });
    } else {
      B.box(at - t / 2, at + t / 2, ya, yb, a, b, col);
      cols.push({ x: at, z: (a + b) / 2, hx: t / 2, hz: (b - a) / 2, y0: ya, y1: yb, label: 'wall' });
    }
  };
  const ops = [...openings].sort((p, q) => p.c - q.c);
  let cur = from;
  for (const o of ops){
    const a = o.c - o.w / 2, b = o.c + o.w / 2;
    seg(cur, a, y0, y0 + h);
    seg(a, b, y0 + o.h, y0 + h);                       // lintel
    if (o.glass){
      if (axis === 'x') G.box(a, b, y0 + 0.06, y0 + o.h, at - 0.04, at + 0.04, 0xffffff);
      else G.box(at - 0.04, at + 0.04, y0 + 0.06, y0 + o.h, a, b, 0xffffff);
      // glass is solid: collider over the pane (thin, like the pane)
      if (axis === 'x') cols.push({ x: o.c, z: at, hx: o.w / 2, hz: 0.09, y0, y1: y0 + o.h, label: 'glass' });
      else cols.push({ x: at, z: o.c, hx: 0.09, hz: o.w / 2, y0, y1: y0 + o.h, label: 'glass' });
      seg(a, b, y0, y0 + 0.32, 0x8a929a);              // sill / kick plate
    } else if (doors){
      doors.push(axis === 'x' ? { x: o.c, z: at, w: o.w } : { x: at, z: o.c, w: o.w });
      // parked-open sliding door leaves beside the opening (visual only,
      // inside the wall line so they never block the doorway)
      for (const s of [-1, 1]){
        const c = o.c + s * (o.w / 2 + o.w * 0.26);
        if (axis === 'x') G.box(c - o.w * 0.24, c + o.w * 0.24, y0 + 0.05, y0 + o.h - 0.05, at - 0.05, at + 0.05, 0xdff2fa);
        else G.box(at - 0.05, at + 0.05, y0 + 0.05, y0 + o.h - 0.05, c - o.w * 0.24, c + o.w * 0.24, 0xdff2fa);
      }
    }
    cur = b;
  }
  seg(cur, to, y0, y0 + h);
}

// small solid prop (shelf, counter, pump...): visual box + collider
function prop(B, cols, x0, x1, y0, y1, z0, z1, color, label = 'prop'){
  B.box(x0, x1, y0, y1, z0, z1, color);
  cols.push({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, hx: (x1 - x0) / 2, hz: (z1 - z0) / 2, y0, y1, label });
}

const GOODS = [0xd84a3a, 0xe8a13a, 0x3a7ad8, 0x3aa85a, 0xe8e2d4, 0x8a4ad8, 0xd84a8a, 0x3ab8c8];
// a stocked shelf gondola along x (or z), goods rows on both faces
function shelf(B, cols, cx, cz, len, alongX, seed = 1){
  const d = 0.85, h = 1.55;
  const x0 = alongX ? cx - len / 2 : cx - d / 2, x1 = alongX ? cx + len / 2 : cx + d / 2;
  const z0 = alongX ? cz - d / 2 : cz - len / 2, z1 = alongX ? cz + d / 2 : cz + len / 2;
  prop(B, cols, x0, x1, 0, h, z0, z1, 0xe8e6e0, 'shelf');
  for (let lvl = 0; lvl < 3; lvl++){
    const y = 0.32 + lvl * 0.42, n = Math.floor(len / 0.42);
    for (let i = 0; i < n; i++){
      const t = -len / 2 + 0.25 + i * 0.42;
      const col = GOODS[Math.floor(poiHash(seed * 131 + lvl * 17, i * 7 + seed) * GOODS.length)];
      if (alongX) B.box(cx + t - 0.16, cx + t + 0.16, y, y + 0.3, cz - d / 2 - 0.03, cz + d / 2 + 0.03, col);
      else B.box(cx - d / 2 - 0.03, cx + d / 2 + 0.03, y, y + 0.3, cz + t - 0.16, cz + t + 0.16, col);
    }
  }
  B.box(x0 - 0.03, x1 + 0.03, h, h + 0.07, z0 - 0.03, z1 + 0.03, 0x2e7a5a);
}

// sign plane in the facility frame; ry=0 faces +z (the street)
function addSign(group, signs, text, w, h, x, y, z, ry = 0, opts = {}){
  const m = signMesh(text, w, h, opts);
  m.position.set(x, y, z); m.rotation.y = ry;
  m.name = 'poi-sign';
  group.add(m); signs.push(text);
  return m;
}

function finishFacility(kind, name, group, B, G, glow, nightGlow, cols, doors, zones, signs, parts, extra = {}){
  const M = mats();
  const solid = B.build(M.solid); if (solid){ solid.name = kind + '-solid'; group.add(solid); }
  const glass = G.build(M.glass, false); if (glass){ glass.name = kind + '-glass'; group.add(glass); }
  const gl = glow.build(M.glow, false); if (gl){ gl.name = kind + '-glow'; group.add(gl); }
  const ng = nightGlow.build(M.nightGlow, false);
  if (ng){ ng.name = kind + '-night-glow'; ng.userData.nightOnly = true; ng.visible = false; group.add(ng); }
  group.name = 'poi-' + kind;
  return { id: '', kind, name, x: 0, z: 0, y: 0, yaw: 0, group, colliders: cols,
    doors, zones, signs, parts, lobby: true, source: '', bodies: [], ...extra };
}

// ---- convenience store ----------------------------------------------------
// 12.5 x 9.5 m roadside unit, glass front (+z), door opening, stocked
// shelves, fridge wall, counter. Brand colours cycle by variant.
const STORE_STYLE = [
  { band: '#1d8a5f', trim: 0xe86a2a, wall: 0xf2efe6 },
  { band: '#0a7a4a', trim: 0xe83a2a, wall: 0xf4f2ea },
  { band: '#2456a8', trim: 0xf2c832, wall: 0xeee9dc },
  { band: '#c8283a', trim: 0x2456a8, wall: 0xf2ece0 },
];
export function buildConvenienceStore({ brand = POI.brands.convenience[0], variant = 0 } = {}){
  const { w, d, h } = POI.store, hw = w / 2, hd = d / 2;
  const st = STORE_STYLE[variant % STORE_STYLE.length];
  const group = new THREE.Group(), B = new Batch(), G = new Batch(),
        glow = new Batch(), nightGlow = new Batch();
  const cols = [], doors = [], signs = [];
  // floor slab (buried skirt so a sloped lot never floats) + forecourt
  B.box(-hw - 0.4, hw + 0.4, -0.7, 0.06, -hd - 0.4, hd + 0.4, 0xd8d2c4);
  B.box(-hw - 1.6, hw + 1.6, -0.55, 0.02, hd + 0.4, hd + 3.0, 0xbdb6a6);   // 騎樓/門口鋪面
  // walls: glass front with the door, solid sides/back
  wallRun(B, G, cols, { axis: 'x', at: hd, from: -hw, to: hw, h, color: st.wall, doors,
    openings: [{ c: -hw + 1.9, w: 2.6, h: 2.7, glass: true },
               { c: -0.6, w: POI.store.doorW, h: 2.5 },
               { c: 2.6, w: 3.4, h: 2.7, glass: true },
               { c: hw - 1.5, w: 2.2, h: 2.7, glass: true }] });
  wallRun(B, G, cols, { axis: 'x', at: -hd, from: -hw, to: hw, h, color: st.wall });
  wallRun(B, G, cols, { axis: 'z', at: -hw, from: -hd, to: hd, h, color: st.wall });
  wallRun(B, G, cols, { axis: 'z', at: hw, from: -hd, to: hd, h, color: st.wall });
  // roof slab + parapet + brand band (the lightbox sign sits on it)
  B.box(-hw - 0.25, hw + 0.25, h, h + 0.28, -hd - 0.25, hd + 0.25, 0x9aa0a4);
  B.box(-hw, hw, h - 0.95, h, hd, hd + 0.32, st.trim);
  addSign(group, signs, brand + ' 24H', w - 0.6, 0.92, 0, h - 0.47, hd + 0.34, 0,
    { bg: st.band, color: '#ffffff' });
  // projecting blade sign, readable along the street both ways
  B.box(hw - 0.5, hw - 0.18, 2.2, 4.6, hd + 0.3, hd + 1.5, st.trim);
  addSign(group, signs, '便利商店', 1.15, 2.3, hw - 0.16, 3.4, hd + 0.9, Math.PI / 2, { bg: st.band });
  addSign(group, signs, '便利商店', 1.15, 2.3, hw - 0.52, 3.4, hd + 0.9, -Math.PI / 2, { bg: st.band });
  // interior: ceiling light panels, floor, shelves, fridge wall, counter
  B.box(-hw + 0.2, hw - 0.2, 0.06, 0.1, -hd + 0.2, hd - 0.2, 0xe6e0d0);
  for (let i = -1; i <= 1; i++) glow.box(i * 3.4 - 1.3, i * 3.4 + 1.3, h - 0.32, h - 0.22, -2.2, 2.2, 0xfff6e0);
  shelf(B, cols, -2.6, 0.4, 5.6, false, variant + 1);
  shelf(B, cols, 0.6, 0.4, 5.6, false, variant + 5);
  shelf(B, cols, 3.8, -0.6, 4.4, false, variant + 9);
  // fridge wall along the back: glowing doors with drink colours
  prop(B, cols, -hw + 0.35, hw - 2.6, 0, 2.15, -hd + 0.18, -hd + 0.95, 0xdfe6ea, 'fridge');
  for (let i = 0; i < 7; i++){
    const x = -hw + 0.85 + i * 1.28;
    glow.box(x - 0.5, x + 0.5, 0.35, 1.95, -hd + 0.96, -hd + 1.0, GOODS[i % GOODS.length]);
  }
  // counter near the door + till + hot-food case
  prop(B, cols, -hw + 0.4, -hw + 3.6, 0, 1.05, hd - 2.5, hd - 1.55, 0xe8e2d4, 'counter');
  B.box(-hw + 0.4, -hw + 3.6, 1.05, 1.12, hd - 2.55, hd - 1.5, st.trim);
  B.box(-hw + 2.7, -hw + 3.3, 1.12, 1.5, hd - 2.35, hd - 1.75, 0x3a4048);
  glow.box(-hw + 0.7, -hw + 2.2, 1.12, 1.42, hd - 2.4, hd - 1.7, 0xffd9a0);
  addSign(group, signs, '櫃檯', 1.6, 0.5, -hw + 2.0, 2.35, hd - 1.45, 0, { bg: '#33404c' });
  // ATM + magazine rack + a couple of stools by the window
  prop(B, cols, hw - 1.5, hw - 0.55, 0, 1.7, hd - 1.3, hd - 0.6, 0x2a5ca8, 'atm');
  shelf(B, cols, hw - 0.75, 1.8, 2.6, false, variant + 13);
  for (const sx of [1.6, 2.9]) B.cyl(sx, hd - 1.15, 0.3, 0, 0.62, 0xc85a3a, 8);
  prop(B, cols, 1.0, 3.6, 0.68, 0.76, hd - 1.55, hd - 0.8, 0xe8e2d4, 'table');
  // night: light spill on the forecourt + blade-sign glow strip
  nightGlow.box(-hw + 0.5, hw - 0.5, 0.03, 0.06, hd + 0.5, hd + 3.2, 0xffe9b8);
  const zones = [{ kind: 'buy', x: -hw + 2.0, z: hd - 3.4, r: 2.6, label: '買飲料和食物' }];
  return finishFacility('convenience', brand, group, B, G, glow, nightGlow, cols, doors, zones, signs,
    { shelves: 4, fridges: 7, counters: 1 }, { interior: { x: 0, z: 0 } });
}


// ---- restaurant / pharmacy / bank (r15) -----------------------------------
// Same roadside-unit idea as the convenience store (glass front, real door
// opening, stocked interior, lightbox + blade sign), sited procedurally at
// runtime because the shipped data has no such POIs (see config/poi.js).
// Fictional brands only. Each kind has its own interior and F interaction:
// restaurant counter buys a meal, pharmacy counter buys medicine, bank
// counter deposits cash and the ATM row withdraws it.
export const SHOP_KINDS = ['restaurant', 'pharmacy', 'bank'];
const SHOP_STYLE = {
  restaurant: [
    { band: '#a8261c', trim: 0xe8a13a, wall: 0xf2e6d4 },
    { band: '#1d6a4a', trim: 0xe8c832, wall: 0xeee8d8 },
    { band: '#7a3a6e', trim: 0xf2d492, wall: 0xf0e4dc },
    { band: '#24506e', trim: 0xe86a2a, wall: 0xece6da },
  ],
  pharmacy: [
    { band: '#0a7a4a', trim: 0x2a9a5a, wall: 0xf0f4ee },
    { band: '#146a8a', trim: 0x3ab8c8, wall: 0xeef2f0 },
    { band: '#2e7a3a', trim: 0xe8c832, wall: 0xf2f2e6 },
    { band: '#0a5a6e', trim: 0x7ac8a8, wall: 0xecefe8 },
  ],
  bank: [
    { band: '#14365e', trim: 0xc8a84a, wall: 0xe8ecf0 },
    { band: '#5e1a24', trim: 0xd8b86a, wall: 0xf0e9e2 },
    { band: '#1a4a3a', trim: 0xc8a84a, wall: 0xe9efe9 },
    { band: '#2a2a4e', trim: 0xb8c8dc, wall: 0xe6e8ee },
  ],
};
// shared shell: slab, forecourt, glass front with the door, solid
// sides/back, roof + brand band + lightbox sign, blade sign readable
// along the street, ceiling lights, night light spill. The caller fills
// the interior and returns finishFacility(...). doorC = door centre x.
function shopShell(kind, brand, variant, bladeText, doorC){
  const { w, d, h, doorW } = POI.shop[kind], hw = w / 2, hd = d / 2;
  const st = SHOP_STYLE[kind][variant % SHOP_STYLE[kind].length];
  const group = new THREE.Group(), B = new Batch(), G = new Batch(),
        glow = new Batch(), nightGlow = new Batch();
  const cols = [], doors = [], signs = [];
  B.box(-hw - 0.4, hw + 0.4, -0.7, 0.06, -hd - 0.4, hd + 0.4, 0xd8d2c4);
  B.box(-hw - 1.6, hw + 1.6, -0.55, 0.02, hd + 0.4, hd + 3.0, 0xbdb6a6);   // 騎樓/門口鋪面
  // glass front: panes either side of the door opening
  const ops = [{ c: doorC, w: doorW, h: 2.55 }];
  const leftW = (doorC - doorW / 2) + hw, rightW = hw - (doorC + doorW / 2);
  if (leftW > 1.6) ops.push({ c: -hw + leftW / 2, w: leftW - 0.7, h: 2.75, glass: true });
  if (rightW > 1.6) ops.push({ c: hw - rightW / 2, w: rightW - 0.7, h: 2.75, glass: true });
  wallRun(B, G, cols, { axis: 'x', at: hd, from: -hw, to: hw, h, color: st.wall, doors, openings: ops });
  wallRun(B, G, cols, { axis: 'x', at: -hd, from: -hw, to: hw, h, color: st.wall });
  wallRun(B, G, cols, { axis: 'z', at: -hw, from: -hd, to: hd, h, color: st.wall });
  wallRun(B, G, cols, { axis: 'z', at: hw, from: -hd, to: hd, h, color: st.wall });
  B.box(-hw - 0.25, hw + 0.25, h, h + 0.28, -hd - 0.25, hd + 0.25, 0x9aa0a4);
  B.box(-hw, hw, h - 0.95, h, hd, hd + 0.32, st.trim);
  addSign(group, signs, brand, w - 0.6, 0.92, 0, h - 0.47, hd + 0.34, 0,
    { bg: st.band, color: '#ffffff' });
  B.box(hw - 0.5, hw - 0.18, 2.2, 4.6, hd + 0.3, hd + 1.5, st.trim);
  addSign(group, signs, bladeText, 1.15, 2.3, hw - 0.16, 3.4, hd + 0.9, Math.PI / 2, { bg: st.band });
  addSign(group, signs, bladeText, 1.15, 2.3, hw - 0.52, 3.4, hd + 0.9, -Math.PI / 2, { bg: st.band });
  B.box(-hw + 0.2, hw - 0.2, 0.06, 0.1, -hd + 0.2, hd - 0.2, 0xe6e0d0);
  for (let i = -1; i <= 1; i++) glow.box(i * (w / 3.4) - 1.3, i * (w / 3.4) + 1.3, h - 0.32, h - 0.22, -2.0, 2.0, 0xfff6e0);
  nightGlow.box(-hw + 0.5, hw - 0.5, 0.03, 0.06, hd + 0.5, hd + 3.2, 0xffe9b8);
  return { group, B, G, glow, nightGlow, cols, doors, signs, st, w, d, h, hw, hd };
}

export function buildRestaurant({ brand = POI.brands.restaurant[0], variant = 0 } = {}){
  const s = shopShell('restaurant', brand, variant, '餐廳', -0.8);
  const { B, G, glow, cols, signs, st, hw, hd } = s;
  // counter + kitchen pass along the back-left, menu board over it
  prop(B, cols, -hw + 0.4, -0.6, 0, 1.08, -hd + 1.6, -hd + 2.6, 0x8a5a3a, 'counter');
  B.box(-hw + 0.4, -0.6, 1.08, 1.16, -hd + 1.55, -hd + 2.65, st.trim);
  B.box(-hw + 0.5, -0.7, 1.16, 2.5, -hd + 0.35, -hd + 1.1, 0x4a4238);      // kitchen block
  glow.box(-hw + 0.8, -1.0, 1.55, 2.15, -hd + 1.1, -hd + 1.16, 0xffd9a0);  // pass window
  addSign(s.group, signs, '菜單 MENU\n牛肉麵 $120\n滷肉飯 $60\n蚵仔煎 $80\n珍珠奶茶 $55',
    4.6, 2.0, 2.6, 2.35, -hd + 0.32, 0, { bg: '#2c241c', color: '#ffd98a' });
  addSign(s.group, signs, '櫃檯點餐', 2.2, 0.55, -3.4, 2.9, -hd + 2.66, 0, { bg: st.band });
  // dining tables with chairs (keep the door column x=-0.8 clear)
  let tables = 0;
  for (const [tx, tz] of [[-4.4, 1.6], [-4.4, -0.9], [2.6, 1.9], [2.6, -0.6], [5.0, 1.9], [5.0, -0.6]]){
    prop(B, cols, tx - 0.75, tx + 0.75, 0, 0.74, tz - 0.55, tz + 0.55, 0xd8c8ae, 'table');
    B.box(tx - 0.8, tx + 0.8, 0.74, 0.8, tz - 0.6, tz + 0.6, 0xa8763e);
    for (const cx of [tx - 0.45, tx + 0.45]) for (const cz of [tz - 0.95, tz + 0.95])
      B.cyl(cx, cz, 0.24, 0, 0.48, 0x7a4a30, 8);
    glow.cyl(tx, tz, 0.16, 0.8, 0.92, 0xfff2d8, 8);                        // table lamp / dish glow
    tables++;
  }
  // hanging lanterns + menu A-board outside beside the door
  for (let i = -2; i <= 2; i++) glow.cyl(i * 2.4, hd - 0.7, 0.3, 2.45, 3.05, 0xff6a3a, 10);
  prop(B, cols, 1.5, 2.5, 0, 1.15, hd + 1.0, hd + 1.35, 0x3a322a, 'menu-board');
  addSign(s.group, signs, '今日特餐\n牛肉麵', 0.95, 1.05, 2.0, 0.62, hd + 1.37, 0,
    { bg: '#f6ecd8', color: '#8a2a1e' });
  // drinks fridge by the right wall
  prop(B, cols, hw - 1.3, hw - 0.35, 0, 2.0, -hd + 0.3, -hd + 1.9, 0xdfe6ea, 'fridge');
  glow.box(hw - 1.32, hw - 1.28, 0.35, 1.8, -hd + 0.45, -hd + 1.75, 0x9ad8e8);
  const zones = [{ kind: 'meal', x: -3.4, z: -hd + 3.8, r: 2.7, label: '點餐吃飯' }];
  return finishFacility('restaurant', brand, s.group, B, G, glow, s.nightGlow, cols, s.doors, zones, signs,
    { tables, counters: 1, menus: 2 }, { interior: { x: 0, z: 0 } });
}

export function buildPharmacy({ brand = POI.brands.pharmacy[0], variant = 0 } = {}){
  const s = shopShell('pharmacy', brand, variant, '藥局', -0.6);
  const { B, G, glow, cols, signs, st, hw, hd } = s;
  // green cross on the front band, readable from the street
  glow.box(-hw + 0.7, -hw + 1.9, s.h - 1.75, s.h - 1.35, hd + 0.3, hd + 0.38, 0x2eff7a);
  glow.box(-hw + 1.1, -hw + 1.5, s.h - 2.15, s.h - 0.95, hd + 0.3, hd + 0.38, 0x2eff7a);
  // stocked shelves (medicine rows), keep the door column x=-0.6 clear
  shelf(B, cols, -3.2, 0.2, 5.2, false, variant + 31);
  shelf(B, cols, 1.6, 0.2, 5.2, false, variant + 37);
  shelf(B, cols, hw - 0.85, -0.6, 3.6, false, variant + 41);
  // prescription counter along the back + sign + waiting bench
  prop(B, cols, -hw + 0.4, 1.8, 0, 1.08, -hd + 0.35, -hd + 1.35, 0xe8f0ea, 'counter');
  B.box(-hw + 0.4, 1.8, 1.08, 1.16, -hd + 0.3, -hd + 1.4, st.trim);
  addSign(s.group, signs, '處方箋櫃檯', 3.2, 0.65, -1.7, 2.45, -hd + 0.32, 0, { bg: st.band });
  addSign(s.group, signs, '健保特約藥局', 3.0, 0.6, 3.4, 2.6, -hd + 0.32, 0, { bg: '#146a8a' });
  for (let i = 0; i < 3; i++)
    prop(B, cols, 2.6 + i * 1.05, 3.5 + i * 1.05, 0, 0.55, hd - 1.5, hd - 0.85, 0x3a8a6a, 'chair');
  // blood-pressure machine + scale by the window
  prop(B, cols, -hw + 0.5, -hw + 1.4, 0, 1.35, hd - 1.6, hd - 0.8, 0xdfe6ea, 'bp-machine');
  glow.box(-hw + 0.65, -hw + 1.25, 0.95, 1.3, hd - 0.82, hd - 0.78, 0xbfe8ff);
  const zones = [{ kind: 'medicine', x: -1.7, z: -hd + 2.6, r: 2.7, label: '買藥' }];
  return finishFacility('pharmacy', brand, s.group, B, G, glow, s.nightGlow, cols, s.doors, zones, signs,
    { shelves: 3, counters: 1, chairs: 3 }, { interior: { x: 0, z: 0 } });
}

export function buildBank({ brand = POI.brands.bank[0], variant = 0 } = {}){
  const s = shopShell('bank', brand, variant, '銀行', 0);
  const { B, G, glow, cols, signs, st, hw, hd } = s;
  // front columns + 營業中 sign
  for (const cx of [-hw + 1.2, hw - 1.2]){
    B.cyl(cx, hd + 1.5, 0.3, 0, 3.4, 0xd8d4ca, 10);
    cols.push({ x: cx, z: hd + 1.5, hx: 0.32, hz: 0.32, y0: 0, y1: 3.4, label: 'column' });
  }
  addSign(s.group, signs, '營業中 OPEN', 2.6, 0.6, 3.6, 2.9, hd + 0.16, 0, { bg: '#1d7a3a' });
  // teller counter row along the back: three windows with glass + numbers
  prop(B, cols, -hw + 0.6, 2.6, 0, 1.12, -hd + 1.5, -hd + 2.5, 0xd8dee4, 'counter');
  B.box(-hw + 0.6, 2.6, 1.12, 1.2, -hd + 1.45, -hd + 2.55, st.trim);
  let tellers = 0;
  for (let i = 0; i < 3; i++){
    const cx = -hw + 2.2 + i * 3.1;
    G.box(cx - 1.25, cx + 1.25, 1.2, 2.7, -hd + 2.02, -hd + 2.1, 0xffffff);
    tellers++;
  }
  addSign(s.group, signs, '櫃檯 1・2・3', 4.6, 0.6, -2.2, 3.05, -hd + 2.12, 0, { bg: st.band });
  addSign(s.group, signs, '存提款・匯款', 3.4, 0.65, -2.2, 3.75, -hd + 0.32, 0, { bg: st.band });
  // vault door on the back-right wall
  B.cyl(5.2, -hd + 0.45, 1.15, 0.25, 2.55, 0x6a7682, 18);
  B.cyl(5.2, -hd + 0.72, 0.42, 1.0, 1.8, 0xc8a84a, 12);
  cols.push({ x: 5.2, z: -hd + 0.45, hx: 1.15, hz: 0.45, y0: 0, y1: 2.55, label: 'vault' });
  // ATM row inside the right wall, screens glowing
  let atms = 0;
  for (const az of [0.4, 2.2]){
    prop(B, cols, hw - 1.25, hw - 0.35, 0, 1.75, az - 0.55, az + 0.55, 0x2a4a6e, 'atm');
    glow.box(hw - 1.28, hw - 1.24, 1.05, 1.55, az - 0.38, az + 0.38, 0xbfe8ff);
    atms++;
  }
  addSign(s.group, signs, 'ATM 自動櫃員機', 3.0, 0.6, hw - 0.32, 2.5, 1.3, -Math.PI / 2, { bg: st.band });
  // queue posts + waiting chairs (door column x=0 stays clear)
  for (const qx of [-3.4, -1.7, 1.7, 3.4]){
    B.cyl(qx, -0.6, 0.09, 0, 0.95, 0x9aa4ae, 8);
    cols.push({ x: qx, z: -0.6, hx: 0.11, hz: 0.11, y0: 0, y1: 0.95, label: 'queue-post' });
  }
  B.box(-3.4, -1.7, 0.82, 0.92, -0.66, -0.54, 0x8a2a3a);
  B.box(1.7, 3.4, 0.82, 0.92, -0.66, -0.54, 0x8a2a3a);
  for (let i = 0; i < 4; i++)
    prop(B, cols, -5.6 + i * 1.05, -4.75 + i * 1.05, 0, 0.55, hd - 1.6, hd - 0.95, 0x3a5a7a, 'chair');
  const zones = [
    { kind: 'bank', x: -2.2, z: -hd + 3.9, r: 2.9, label: '櫃檯存款' },
    { kind: 'atm', x: hw - 2.3, z: 1.3, r: 2.4, label: 'ATM 提款' },
  ];
  return finishFacility('bank', brand, s.group, B, G, glow, s.nightGlow, cols, s.doors, zones, signs,
    { counters: 1, tellers, atms }, { interior: { x: 0, z: 0 } });
}

// ---- gas station ----------------------------------------------------------
// Open forecourt: canopy on columns, two pump islands, price totem and an
// enterable mini shop at the back. Lanes stay collider-free end to end so
// a car drives in, stops at a pump, and drives out the other side.
export function buildGasStation({ brand = POI.brands.gas[0], variant = 0 } = {}){
  const { lotW, lotD, canopyW, canopyD, canopyH } = POI.gas;
  const hw = lotW / 2, hd = lotD / 2, cw = canopyW / 2, cd = canopyD / 2;
  const band = ['#1d7a3a', '#c8283a', '#2456a8'][variant % 3];
  const trim = [0x2a9a4a, 0xe83a2a, 0x3a7ad8][variant % 3];
  const group = new THREE.Group(), B = new Batch(), G = new Batch(),
        glow = new Batch(), nightGlow = new Batch();
  const cols = [], doors = [], signs = [];
  // forecourt slab + painted lane arrows (flat colour strips)
  B.box(-hw, hw, -0.7, 0.05, -hd, hd, 0x8f9296);
  B.box(-hw, hw, 0.05, 0.09, hd - 0.5, hd, 0xe8c832);
  for (const lx of [-8.5, 0, 8.5]) B.box(lx - 0.14, lx + 0.14, 0.05, 0.08, -hd + 1, hd - 1, 0xd8d8d8);
  // canopy: slab, brand band on the street face, columns (colliders)
  B.box(-cw - 0.4, cw + 0.4, canopyH, canopyH + 0.5, -cd - 0.4, cd + 0.4, 0xe8e6e0);
  B.box(-cw - 0.4, cw + 0.4, canopyH - 0.85, canopyH, cd + 0.05, cd + 0.42, trim);
  addSign(group, signs, brand, canopyW - 2, 0.8, 0, canopyH - 0.42, cd + 0.44, 0, { bg: band });
  for (const cx of [-cw + 0.45, cw - 0.45]) for (const cz of [-cd + 1.0, cd - 1.0]){
    B.cyl(cx, cz, 0.34, 0, canopyH, 0xd8d4ca, 10);
    cols.push({ x: cx, z: cz, hx: 0.36, hz: 0.36, y0: 0, y1: canopyH, label: 'column' });
  }
  for (let i = -2; i <= 2; i++) glow.box(i * 3.6 - 1.2, i * 3.6 + 1.2, canopyH - 0.14, canopyH - 0.04, -1.6, 1.6, 0xfff2d8);
  // two pump islands, two pumps each
  const pumpAt = [];
  for (const ix of [-4.6, 4.6]){
    B.box(ix - 1.7, ix + 1.7, 0.05, 0.22, -0.85, 0.85, 0xc8c2b2);
    for (const px of [ix - 0.85, ix + 0.85]){
      prop(B, cols, px - 0.42, px + 0.42, 0.22, 1.62, -0.34, 0.34, 0xe8e6e0, 'pump');
      B.box(px - 0.42, px + 0.42, 1.62, 1.78, -0.34, 0.34, trim);
      glow.box(px - 0.3, px + 0.3, 1.05, 1.45, 0.34, 0.38, 0xbfe8ff);
      glow.box(px - 0.3, px + 0.3, 1.05, 1.45, -0.38, -0.34, 0xbfe8ff);
      B.box(px + 0.42, px + 0.55, 0.5, 1.3, -0.12, 0.12, 0x2c3034);   // hose side
      pumpAt.push({ x: px, z: 0 });
    }
    for (const bx of [ix - 1.95, ix + 1.95]){                          // bollards
      B.cyl(bx, 0, 0.13, 0, 0.85, 0xe8c832, 8);
      cols.push({ x: bx, z: 0, hx: 0.15, hz: 0.15, y0: 0, y1: 0.85, label: 'bollard' });
    }
  }
  // price totem at the street corner, readable both ways
  const tx = hw - 2.2, tz = hd - 1.6;
  B.cyl(tx, tz, 0.22, 0, 6.4, 0x8a929a, 8);
  cols.push({ x: tx, z: tz, hx: 0.26, hz: 0.26, y0: 0, y1: 6.4, label: 'totem' });
  B.box(tx - 1.35, tx + 1.35, 3.1, 6.6, tz - 0.18, tz + 0.18, 0xf2f0e8);
  const price = brand + '\n95無鉛 ' + POI.prices.fuelPrice95 + '\n柴油 ' + POI.prices.dieselPrice;
  addSign(group, signs, price, 2.6, 3.4, tx, 4.85, tz + 0.2, 0, { bg: '#f6f4ec', color: '#1c3a5c' });
  addSign(group, signs, price, 2.6, 3.4, tx, 4.85, tz - 0.2, Math.PI, { bg: '#f6f4ec', color: '#1c3a5c' });
  // mini shop at the back (-z), enterable like the convenience store
  const sw = 10, sd = 6, sh = 3.5, szc = -hd + sd / 2 + 0.4, szf = szc + sd / 2;
  B.box(-sw / 2 - 0.3, sw / 2 + 0.3, -0.6, 0.08, szc - sd / 2 - 0.3, szf + 0.3, 0xd8d2c4);
  wallRun(B, G, cols, { axis: 'x', at: szf, from: -sw / 2, to: sw / 2, h: sh, color: 0xf2efe6, doors,
    openings: [{ c: -2.6, w: 3.2, h: 2.6, glass: true }, { c: 0.4, w: 1.9, h: 2.45 },
               { c: 3.2, w: 2.8, h: 2.6, glass: true }] });
  wallRun(B, G, cols, { axis: 'x', at: szc - sd / 2, from: -sw / 2, to: sw / 2, h: sh, color: 0xf2efe6 });
  wallRun(B, G, cols, { axis: 'z', at: -sw / 2, from: szc - sd / 2, to: szf, h: sh, color: 0xf2efe6 });
  wallRun(B, G, cols, { axis: 'z', at: sw / 2, from: szc - sd / 2, to: szf, h: sh, color: 0xf2efe6 });
  B.box(-sw / 2 - 0.25, sw / 2 + 0.25, sh, sh + 0.26, szc - sd / 2 - 0.25, szf + 0.25, 0x9aa0a4);
  addSign(group, signs, '便利商店', 6.5, 0.8, 0, sh - 0.45, szf + 0.16, 0, { bg: band });
  shelf(B, cols, -2.2, szc - 0.4, 3.6, false, variant + 21);
  shelf(B, cols, 1.4, szc - 0.4, 3.6, false, variant + 25);
  prop(B, cols, 2.9, 4.7, 0, 1.05, szf - 1.9, szf - 1.05, 0xe8e2d4, 'counter');
  glow.box(-3, 3, sh - 0.3, sh - 0.2, szc - 1.4, szc + 1.4, 0xfff6e0);
  // air / water post + vacuum by the shop
  prop(B, cols, -hw + 1.6, -hw + 2.5, 0, 1.5, -hd + 3.2, -hd + 4.0, 0x3a7ad8, 'air');
  addSign(group, signs, '打氣', 0.9, 0.5, -hw + 2.05, 1.85, -hd + 4.02, 0, { bg: '#2456a8' });
  nightGlow.box(-cw, cw, 0.06, 0.09, -cd, cd, 0xffe9b8);
  const zones = [
    { kind: 'fuel', x: 0, z: 2.9, r: 7.5, vehicle: true, label: '加油' },
    { kind: 'repair', x: 0, z: 2.9, r: 7.5, vehicle: true, label: '修車保養' },
    { kind: 'buy', x: 3.8, z: szf - 2.6, r: 2.4, label: '買飲料和食物' },
  ];
  return finishFacility('gas', brand, group, B, G, glow, nightGlow, cols, doors, zones, signs,
    { pumps: pumpAt.length, islands: 2, shop: 1 }, { interior: { x: 0, z: szc } });
}

// ---- entrance facade / lobby annex ---------------------------------------
// Attached to a real building footprint: local -z is the host wall, +z the
// street. depth > 0 builds an enterable lobby annex in front of the host
// (the host itself stays solid); depth 0 is facade treatment only —
// canopy, sign, steps and a lit doorway recess — for tight streets.
// kind: hospital | school | temple | station. name may be the real OSM
// name (Taipei names.json / station label) or the generic kind label.
const FACADE_STYLE = {
  hospital: { band: '#b8282e', wall: 0xeef2f0, trim: 0x2e7a8a, h: 4.6 },
  school:   { band: '#33506e', wall: 0xe9dfc8, trim: 0x8a4a3a, h: 4.2 },
  temple:   { band: '#8a2a1e', wall: 0xb85a44, trim: 0xc46a24, h: 5.2 },
  station:  { band: '#1f4f9a', wall: 0xdfe6ea, trim: 0x007a6e, h: 5.0 },
};
export function buildFacadeAnnex({ kind, name, width = 18, depth = 8 }){
  const st = FACADE_STYLE[kind] || FACADE_STYLE.station;
  const hw = width / 2, hd = Math.max(depth, 0) / 2, h = st.h;
  const group = new THREE.Group(), B = new Batch(), G = new Batch(),
        glow = new Batch(), nightGlow = new Batch();
  const cols = [], doors = [], signs = [];
  const lobby = depth > 0;
  // plaza / steps in front (+z), slab under the annex
  B.box(-hw - 1.2, hw + 1.2, -0.7, 0.05, -hd - 0.3, hd + 3.4, kind === 'temple' ? 0xcbb59a : 0xcac2b2);
  B.box(-hw - 0.6, hw + 0.6, 0.05, 0.16, hd + 1.7, hd + 3.4, 0xb8b0a0);
  B.box(-hw - 0.3, hw + 0.3, 0.16, 0.27, hd + 0.6, hd + 1.7, 0xc2baa8);
  // big name sign over the entrance + kind sign; readable from the street
  const signY = lobby ? h + 0.75 : 4.35;
  B.box(-hw, hw, signY - 0.62, signY + 0.62, (lobby ? hd : 0.1) - 0.16, (lobby ? hd : 0.1) + 0.16, st.trim);
  addSign(group, signs, name, Math.min(width - 1, 15), 1.15, 0, signY, (lobby ? hd : 0.1) + 0.18, 0,
    { bg: st.band, color: '#ffffff' });
  if (kind === 'hospital')
    addSign(group, signs, '急診 EMERGENCY', 5.2, 0.85, -hw + 3.1, signY - 1.35, (lobby ? hd : 0.1) + 0.18, 0,
      { bg: '#b8282e' });
  if (kind === 'station')
    addSign(group, signs, '台鐵・高鐵 車站入口', 6.4, 0.8, hw - 3.6, signY - 1.3, (lobby ? hd : 0.1) + 0.18, 0,
      { bg: '#1f4f9a' });
  // entrance canopy on columns (drive-under deep for the hospital)
  const canD = kind === 'hospital' ? 5.2 : 3.4, canZ = (lobby ? hd : 0) + canD / 2 + 0.2;
  B.box(-hw + 0.4, hw - 0.4, 3.55, 3.85, canZ - canD / 2, canZ + canD / 2, st.trim);
  for (const cx of [-hw + 1.1, hw - 1.1]){
    B.cyl(cx, canZ + canD / 2 - 0.5, 0.24, 0, 3.55, 0xd8d4ca, 9);
    cols.push({ x: cx, z: canZ + canD / 2 - 0.5, hx: 0.26, hz: 0.26, y0: 0, y1: 3.55, label: 'column' });
  }
  glow.box(-hw + 1.4, hw - 1.4, 3.44, 3.54, canZ - 0.7, canZ + 0.7, 0xfff2d8);
  nightGlow.box(-hw + 0.6, hw - 0.6, 0.28, 0.31, hd + 0.7, hd + 3.6, 0xffe9b8);
  const zones = [], parts = { lobby: lobby ? 1 : 0 };
  if (!lobby){
    // facade only: lit doorway recess + door leaves against the host wall,
    // planters and a bench so it reads as an entrance, not a blank wall
    B.box(-1.7, 1.7, 0.27, 3.1, -0.12, 0.1, 0x2c343c);
    glow.box(-1.45, 1.45, 0.4, 2.95, 0.1, 0.16, 0xffe2ae);
    B.box(-0.06, 0.06, 0.27, 3.1, 0.1, 0.2, 0x8a929a);
    addSign(group, signs, '入口', 1.7, 0.55, 0, 3.35, 0.22, 0, { bg: st.band });
    for (const px of [-hw + 1.6, hw - 1.6]){
      prop(B, cols, px - 0.9, px + 0.9, 0.05, 0.62, 1.1, 2.0, 0x9a8a76, 'planter');
      B.cyl(px, 1.55, 0.62, 0.62, 1.35, 0x3f6a34, 8);
    }
    prop(B, cols, hw - 4.6, hw - 2.2, 0.05, 0.55, 2.5, 3.1, 0x8a6a4a, 'bench');
    return finishFacility(kind, name, group, B, G, glow, nightGlow, cols, doors, zones, signs, parts,
      { lobby: false, interior: null });
  }
  // lobby annex: glass front with door openings, side walls, roof; the
  // back is the host building's own wall (a lit inner doorway panel on it)
  const doorW = kind === 'temple' ? 3.4 : 2.4;
  wallRun(B, G, cols, { axis: 'x', at: hd, from: -hw, to: hw, h, color: st.wall, doors,
    openings: [{ c: -hw + width * 0.22, w: width * 0.3, h: 3.0, glass: true },
               { c: 0, w: doorW, h: 3.0 },
               { c: hw - width * 0.22, w: width * 0.3, h: 3.0, glass: true }] });
  wallRun(B, G, cols, { axis: 'z', at: -hw, from: -hd, to: hd, h, color: st.wall });
  wallRun(B, G, cols, { axis: 'z', at: hw, from: -hd, to: hd, h, color: st.wall });
  B.box(-hw - 0.3, hw + 0.3, h, h + 0.32, -hd - 0.3, hd + 0.3, kind === 'temple' ? 0x7a3a28 : 0x9aa0a4);
  if (kind === 'temple'){  // pitched tile roof + ridge ornaments
    B.boxAt(0, h + 0.95, hd / 2 + 0.1, width + 1.6, 0.22, depth / 2 + 1.7, 0x9a4a30, 0, 0.42);
    B.boxAt(0, h + 0.95, -hd / 2 - 0.1, width + 1.6, 0.22, depth / 2 + 1.7, 0x8a4230, 0, -0.42);
    B.box(-hw - 0.7, hw + 0.7, h + 1.55, h + 1.95, -0.35, 0.35, 0xc46a24);
    for (const sx of [-1, 1]) B.box(sx * (hw + 0.55) - 0.22, sx * (hw + 0.55) + 0.22, h + 1.8, h + 2.5, -0.25, 0.25, 0xe8a13a);
  }
  B.box(-hw + 0.2, hw - 0.2, 0.05, 0.12, -hd + 0.2, hd - 0.2, kind === 'temple' ? 0xa89078 : 0xdcd6c8);
  for (let i = -1; i <= 1; i++)
    glow.box(i * width * 0.28 - 1.5, i * width * 0.28 + 1.5, h - 0.34, h - 0.24, -1.4, 1.4, 0xfff6e0);
  // inner doorway panel on the host wall (the way "into" the building)
  B.box(-1.5, 1.5, 0.1, 3.0, -hd - 0.05, -hd + 0.14, 0x33404c);
  glow.box(-1.25, 1.25, 0.3, 2.8, -hd + 0.14, -hd + 0.2, 0xd8ecf4);
  if (kind === 'hospital'){
    prop(B, cols, -hw + 0.8, -hw + 6.4, 0, 1.08, -hd + 1.1, -hd + 2.1, 0xe8eef0, 'counter');
    addSign(group, signs, '掛號・急診櫃檯', 4.4, 0.7, -hw + 3.6, 2.5, -hd + 2.16, 0, { bg: '#2e7a8a' });
    for (let r = 0; r < 2; r++) for (let i = 0; i < 5; i++)
      prop(B, cols, 1.8 + i * 1.15, 2.7 + i * 1.15, 0, 0.62, -0.6 + r * 1.7, 0.05 + r * 1.7, 0x3a7a9a, 'chair');
    B.box(hw - 2.2, hw - 1.2, 0.45, 1.0, -hd + 1.2, -hd + 2.4, 0x4a6a8a);   // wheelchair-ish
    B.cyl(hw - 2.05, -hd + 1.45, 0.34, 0.02, 0.7, 0x2c3034, 10);
    B.cyl(hw - 1.35, -hd + 1.45, 0.34, 0.02, 0.7, 0x2c3034, 10);
    zones.push({ kind: 'heal', x: -hw + 3.6, z: -hd + 3.3, r: 2.8, label: '掛號治療' });
    parts.counters = 1; parts.chairs = 10;
  } else if (kind === 'school'){
    // 校門： pillars + guard booth inside the lobby line, flag pole, notice board
    for (const px of [-hw + 1.0, hw - 1.0]){
      prop(B, cols, px - 0.45, px + 0.45, 0, 3.9, hd - 0.5, hd + 0.4, 0xb8b0a0, 'gate-pillar');
    }
    prop(B, cols, hw - 3.6, hw - 1.2, 0, 2.6, -hd + 0.8, -hd + 2.8, 0xe9dfc8, 'guard-booth');
    G.box(hw - 3.4, hw - 1.4, 1.15, 2.25, -hd + 2.8, -hd + 2.86, 0xffffff);
    addSign(group, signs, '警衛室', 1.9, 0.55, hw - 2.4, 2.95, -hd + 2.86, 0, { bg: '#33506e' });
    B.cyl(-hw + 2.6, -0.4, 0.07, 0, 7.6, 0xc8ccd0, 7);
    B.box(-hw + 2.66, -hw + 4.3, 6.55, 7.45, -0.44, -0.36, 0x2a5ca8);
    prop(B, cols, -hw + 0.8, -hw + 4.6, 0, 1.9, -hd + 0.5, -hd + 0.85, 0x6a5a44, 'notice-board');
    addSign(group, signs, '公佈欄', 2.6, 0.6, -hw + 2.7, 2.25, -hd + 0.88, 0, { bg: '#8a4a3a' });
    zones.push({ kind: 'info', x: 0, z: 0, r: 3.2, label: '看校門口', text: name + '：校園開放參觀，教學大樓不開放' });
    parts.gate = 1;
  } else if (kind === 'temple'){
    // 廟埕： incense burner + lanterns in front, altar in the hall
    B.cyl(3.1, hd + 2.2, 0.85, 0.27, 1.35, 0x6a5a44, 12);
    B.cyl(3.1, hd + 2.2, 0.7, 1.35, 1.5, 0x8a7a5a, 12);
    cols.push({ x: 3.1, z: hd + 2.2, hx: 0.85, hz: 0.85, y0: 0, y1: 1.5, label: 'incense-burner' });
    for (const lx of [-hw + 1.6, hw - 1.6]){
      B.cyl(lx, hd + 0.9, 0.09, 0, 3.3, 0x8a2a1e, 7);
      glow.cyl(lx, hd + 0.9, 0.42, 2.55, 3.25, 0xff5a3a, 10);
      cols.push({ x: lx, z: hd + 0.9, hx: 0.14, hz: 0.14, y0: 0, y1: 3.3, label: 'lantern-pole' });
    }
    prop(B, cols, -3.4, 3.4, 0, 1.12, -hd + 0.9, -hd + 2.0, 0x7a3a28, 'altar');
    B.box(-1.7, 1.7, 1.12, 3.1, -hd + 0.35, -hd + 0.95, 0x5a2c1e);
    glow.box(-0.75, 0.75, 1.55, 2.85, -hd + 0.95, -hd + 1.02, 0xffc86a);
    for (let i = -2; i <= 2; i++) glow.cyl(i * 1.25, -hd + 1.55, 0.13, 1.12, 1.5, 0xff8a4a, 7);
    addSign(group, signs, '正殿', 2.2, 0.75, 0, 3.55, hd + 0.16, 0, { bg: '#8a2a1e', color: '#ffd98a' });
    zones.push({ kind: 'bless', x: 0, z: -hd + 3.6, r: 3.0, label: '參拜' });
    parts.altar = 1;
  } else {  // station
    prop(B, cols, -hw + 0.8, -hw + 7.2, 0, 1.1, -hd + 1.0, -hd + 2.0, 0xdfe6ea, 'counter');
    addSign(group, signs, '售票櫃檯', 4.2, 0.7, -hw + 4.0, 2.55, -hd + 2.06, 0, { bg: '#1f4f9a' });
    addSign(group, signs, '列車資訊\n往臺北  準點\n往高雄  準點', 4.6, 1.9, hw - 3.4, 2.9, -hd + 0.3, 0,
      { bg: '#10151c', color: '#ffd75e' });
    for (let i = 0; i < 4; i++){  // ticket gates with a walk-through gap each
      const gx = -1.5 + i * 2.1;
      prop(B, cols, gx - 0.32, gx + 0.32, 0, 1.02, 0.4, 2.3, 0x9fb2bc, 'ticket-gate');
      glow.box(gx - 0.2, gx + 0.2, 1.02, 1.12, 0.7, 2.0, 0x3cff6a);
    }
    for (let i = 0; i < 4; i++)
      prop(B, cols, 2.2 + i * 1.9, 3.8 + i * 1.9, 0, 0.55, -1.9, -1.25, 0x8a6a4a, 'bench');
    zones.push({ kind: 'info', x: -hw + 4.0, z: -hd + 3.2, r: 2.8, label: '問售票櫃檯',
      text: name + '：月台在站體後方，搭車請走大廳閘門' });
    parts.counters = 1; parts.gates = 4;
  }
  return finishFacility(kind, name, group, B, G, glow, nightGlow, cols, doors, zones, signs, parts,
    { lobby: true, interior: { x: 0, z: 0 } });
}

// ---- generic airport terminal ---------------------------------------------
// Landside (+z) glass front with entrance doors and canopy, check-in hall,
// security arch, airside (-z) gate doors opening toward the apron. The
// through-route landside door -> hall -> airside door has no collider.
export function buildAirportTerminal({ name = '國際機場', sub = '航廈 Terminal', scale = 1 } = {}){
  const w = POI.terminal.w * scale, d = POI.terminal.d * scale, h = POI.terminal.h;
  const hw = w / 2, hd = d / 2;
  const group = new THREE.Group(), B = new Batch(), G = new Batch(),
        glow = new Batch(), nightGlow = new Batch();
  const cols = [], doors = [], signs = [];
  B.box(-hw - 2, hw + 2, -0.8, 0.06, -hd - 2, hd + 6, 0xb8b2a4);          // apron-side + forecourt slab
  B.box(-hw - 2, hw + 2, 0.06, 0.1, hd + 4.6, hd + 6, 0xe8c832);          // kerb paint
  // landside front: glass bays + three entrance doors. Door widths
  // shrink with scale (r15 small airfields): fixed 3.6 m doors at
  // scaled positions overlapped the glass bays and put wall colliders
  // across the door edges.
  const doorW = Math.min(3.6, w * 0.082), gateW = Math.min(3.2, w * 0.082);
  const frontOps = [];
  for (const fx of [-0.36, 0, 0.36]) frontOps.push({ c: fx * w, w: doorW, h: 3.4 });
  for (const fx of [-0.46, -0.18, 0.18, 0.46]) frontOps.push({ c: fx * w, w: w * 0.11, h: 4.6, glass: true });
  wallRun(B, G, cols, { axis: 'x', at: hd, from: -hw, to: hw, h, color: 0xd8dee2, doors, openings: frontOps });
  // airside back: gate doors + glass
  const backOps = [];
  for (const fx of [-0.3, 0, 0.3]) backOps.push({ c: fx * w, w: gateW, h: 3.2 });
  for (const fx of [-0.44, -0.15, 0.15, 0.44]) backOps.push({ c: fx * w, w: w * 0.1, h: 4.4, glass: true });
  wallRun(B, G, cols, { axis: 'x', at: -hd, from: -hw, to: hw, h, color: 0xd8dee2, doors, openings: backOps });
  wallRun(B, G, cols, { axis: 'z', at: -hw, from: -hd, to: hd, h, color: 0xcdd6da });
  wallRun(B, G, cols, { axis: 'z', at: hw, from: -hd, to: hd, h, color: 0xcdd6da });
  // roof slab with overhang + fascia sign both faces
  B.box(-hw - 1.2, hw + 1.2, h, h + 0.55, -hd - 1.2, hd + 1.2, 0x8a929a);
  B.box(-hw - 1.2, hw + 1.2, h - 1.7, h, hd + 0.55, hd + 1.2, 0x1f4f9a);
  addSign(group, signs, name + ' ' + sub, Math.min(w - 4, 34), 1.55, 0, h - 0.85, hd + 1.22, 0, { bg: '#1f4f9a' });
  addSign(group, signs, name, Math.min(w - 6, 26), 1.4, 0, h - 0.85, -hd - 0.62, Math.PI, { bg: '#1f4f9a' });
  // landside canopy on columns
  B.box(-hw * 0.82, hw * 0.82, 4.7, 5.0, hd + 0.2, hd + 5.2, 0x2a5ca8);
  for (let i = -3; i <= 3; i++){
    const cx = i * hw * 0.24;
    B.cyl(cx, hd + 4.7, 0.3, 0, 4.7, 0xd8d4ca, 9);
    cols.push({ x: cx, z: hd + 4.7, hx: 0.32, hz: 0.32, y0: 0, y1: 4.7, label: 'column' });
  }
  glow.box(-hw * 0.7, hw * 0.7, 4.58, 4.68, hd + 1.2, hd + 4.2, 0xfff2d8);
  addSign(group, signs, '出發 Departures', Math.min(9, hw * 0.7), 1.0, -hw * 0.45, 4.05, hd + 0.16, 0, { bg: '#1f4f9a' });
  addSign(group, signs, '入境 Arrivals', Math.min(9, hw * 0.7), 1.0, hw * 0.45, 4.05, hd + 0.16, 0, { bg: '#1d7a3a' });
  // hall: check-in counters, flight board, seating, columns, security arch
  B.box(-hw + 0.3, hw - 0.3, 0.06, 0.12, -hd + 0.3, hd - 0.3, 0xe2ddd0);
  for (let i = -2; i <= 2; i++)
    glow.box(i * w * 0.17 - 2.4, i * w * 0.17 + 2.4, h - 1.1, h - 0.95, -3.5, 3.5, 0xfff6e0);
  // interior props scale with the module (r15): fixed-size counters at
  // scaled spacing merged into a wall across the centre through-route
  const k = scale;
  // fewer counters in a small terminal: six scaled counters put the end
  // ones squarely on the side-door walk lines
  const nCounters = scale < 0.7 ? 4 : 6;
  const counterSpread = nCounters === 4 ? 0.54 : 0.72;
  const counterW = Math.min(5.2, hw * counterSpread * 2 / (nCounters - 1) * 0.8);
  let counters = 0;
  for (let i = 0; i < nCounters; i++){
    const cx = -hw * counterSpread + i * (hw * counterSpread * 2 / (nCounters - 1));
    prop(B, cols, cx - counterW / 2, cx + counterW / 2, 0, 1.12, hd - 6.4 * k, hd - 5.2 * k, 0xdfe6ea, 'checkin-counter');
    B.box(cx - counterW / 2, cx + counterW / 2, 1.12, 1.2, hd - 6.45 * k, hd - 5.15 * k, 0x1f4f9a);
    addSign(group, signs, '報到 Check-in ' + (i + 1), Math.min(4.6, counterW + 0.6), 0.72, cx, 2.75, hd - 5.1 * k, 0, { bg: '#1f4f9a' });
    counters++;
  }
  addSign(group, signs, '航班資訊 FLIGHTS\nBR872 東京羽田 登機中\nCI220 首爾 準時\nAE391 高雄 準時',
    Math.min(11, w * 0.4), 3.1, 0, 5.6, hd - 8.6 * k, 0, { bg: '#10151c', color: '#ffd75e' });
  const seatW = Math.min(3.4, hw * 1.24 / 5 * 0.8);
  for (let r = 0; r < 2; r++) for (let i = 0; i < 6; i++){
    const cx = -hw * 0.62 + i * (hw * 1.24 / 5);
    prop(B, cols, cx - seatW / 2, cx + seatW / 2, 0, 0.58, (-1.5 + r * 3.4) * k, (-0.7 + r * 3.4) * k, 0x3a5a7a, 'seat-row');
  }
  // columns between the door lines, never on a door walk-through line
  for (const cx of [-hw * 0.48, -hw * 0.16, hw * 0.16, hw * 0.48]) for (const cz of [-hd * 0.45, hd * 0.35]){
    B.cyl(cx, cz, 0.42, 0, h - 0.4, 0xc8ccd0, 10);
    cols.push({ x: cx, z: cz, hx: 0.44, hz: 0.44, y0: 0, y1: h - 0.4, label: 'column' });
  }
  // security arch row before the airside doors (walk through the arches)
  const archGap = Math.min(1.5, w * 0.045);
  for (const ax of [-0.3, 0, 0.3]){
    const cx = ax * w;
    for (const s of [-1, 1])
      prop(B, cols, cx + s * archGap - 0.28, cx + s * archGap + 0.28, 0, 2.6, -hd + 4.6 * k, -hd + 5.4 * k, 0x9fb2bc, 'security-arch');
    B.box(cx - archGap - 0.3, cx + archGap + 0.3, 2.6, 2.95, -hd + 4.6 * k, -hd + 5.4 * k, 0x9fb2bc);
    glow.box(cx - archGap * 0.8, cx + archGap * 0.8, 2.95, 3.05, -hd + 4.85 * k, -hd + 5.15 * k, 0x3cff6a);
  }
  addSign(group, signs, '安檢 Security', Math.min(7, w * 0.3), 0.9, 0, 3.7, -hd + 5.5 * k, 0, { bg: '#33404c' });
  for (const [i, fx] of [-0.3, 0, 0.3].entries())
    addSign(group, signs, '登機門 Gate ' + (i + 1), Math.min(6.4, w * 0.22), 0.95, fx * w, 4.1, -hd + 0.16, 0, { bg: '#1d7a3a' });
  addSign(group, signs, '往停機坪 To Apron', Math.min(8.5, w * 0.34), 0.95, 0, 4.1, -hd - 0.16, Math.PI, { bg: '#1d7a3a' });
  nightGlow.box(-hw * 0.8, hw * 0.8, 0.11, 0.14, hd + 0.6, hd + 5.6, 0xffe9b8);
  const zones = [{ kind: 'info', x: 0, z: hd - 3.6, r: 4.2, label: '看報到櫃檯',
    text: name + sub + '：報到櫃檯在左手邊，安檢後往登機門到停機坪' }];
  return finishFacility('terminal', name + sub, group, B, G, glow, nightGlow, cols, doors, zones, signs,
    { counters, gates: 3, seats: 12 }, { interior: { x: 0, z: 0 } });
}

// ---- siting helpers -------------------------------------------------------
const dist = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);
// local (lx,lz) of a facility at (x,z,yaw) -> world [x,z]
export function poiLocalToWorld(f, lx, lz){
  const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
  return [f.x + c * lx + s * lz, f.z - s * lx + c * lz];
}
export function poiWorldToLocal(f, x, z){
  const dx = x - f.x, dz = z - f.z, c = Math.cos(f.yaw), s = Math.sin(f.yaw);
  return [c * dx - s * dz, s * dx + c * dz];
}
function polyCentroid(poly){
  let x = 0, z = 0;
  for (const p of poly){ x += p[0]; z += p[1]; }
  return [x / poly.length, z / poly.length];
}
function polyBBox(poly){
  let x0 = 1e18, x1 = -1e18, z0 = 1e18, z1 = -1e18;
  for (const p of poly){ x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
  return { x0, x1, z0, z1, w: x1 - x0, d: z1 - z0 };
}

export class PoiFacilities {
  constructor(scene, opts = {}){
    this.scene = scene;
    this.opts = opts;
    this.islandData = opts.islandData || null;
    this.groundAt = opts.groundAt || (() => 0);
    this.roadPoint = opts.roadPoint || (() => null);
    this.coverAt = opts.coverAt || (this.islandData && this.islandData.coverAt
      ? (x, z) => this.islandData.coverAt(x, z) : () => null);
    this.exclude = opts.exclude || (() => false);
    this.onEvent = opts.onEvent || null;
    this.fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    this.dataBase = opts.dataBase || 'data/';
    this.cityRect = opts.cityRect || { minX: -893, maxX: 1125, minZ: -1033, maxZ: 626 };
    this.active = new Map();       // id -> facility
    this._phys = null;             // { RAPIER, world } once addColliders runs
    this._scanT = 0; this._lastScan = null;
    this._snap = null; this._focus = { x: 0, z: 0 };
    this._insideId = null;
    this.bankBalance = Math.max(0, opts.bankBalance || 0);
    this._bankPending = false;   // bank event emitted, snapshot not yet caught up
    this._snapMoney = null; this._cashPending = 0;  // charges since last snapshot
    this._night = false;
    this._chunkIndex = null; this._names = null;
    this._chunks = new Map();      // key -> decoded chunk
    this._loading = new Set();
    this._terminalPlace = new Map();  // id -> {x,z,yaw,scale,quality} | 'pending'
    this._light = null;
    if (scene && scene.add){
      this._light = new THREE.PointLight(0xffe8c0, 0, 26, 1.6);
      this._light.name = 'poi-interior-light';
      scene.add(this._light);
    }
    this.stats = { convenience: 0, restaurant: 0, pharmacy: 0, bank: 0, gas: 0,
      hospital: 0, school: 0, temple: 0, station: 0, terminal: 0, lobby: 0,
      facadeOnly: 0, colliders: 0, signs: 0, drawCalls: 0, bankBalance: 0 };
  }
  // mrt.js / airport.js convention: call once with the physics world;
  // collider bodies then stream in/out with their facilities.
  addColliders(RAPIER, world){
    this._phys = { RAPIER, world };
    for (const f of this.active.values()) this._makeBodies(f);
  }
  _makeBodies(f){
    if (!this._phys || f.bodies.length) return;
    const { RAPIER, world } = this._phys;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), f.yaw);
    for (const c of f.colliders){
      const [x, z] = poiLocalToWorld(f, c.x, c.z);
      const hy = Math.max((c.y1 - c.y0) / 2, 0.02);
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed()
        .setTranslation(x, f.y + c.y0 + hy, z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }));
      world.createCollider(RAPIER.ColliderDesc.cuboid(c.hx, hy, c.hz).setFriction(0.9), body);
      f.bodies.push(body);
    }
  }
  _dropBodies(f){
    if (this._phys) for (const b of f.bodies) this._phys.world.removeRigidBody(b);
    f.bodies = [];
  }
  setNight(night){
    this._night = !!night;
    for (const f of this.active.values())
      f.group.traverse(o => { if (o.userData.nightOnly) o.visible = this._night; });
  }
  setQuality(q){
    this.quality = q;
    this._scanT = 0;   // rescan with the new caps next update
  }
  _caps(){
    const s = POI.stream, k = this.quality === 'low' ? 0.6 : this.quality === 'medium' ? 0.85 : 1;
    return { convenience: Math.max(2, Math.round(s.convenience.cap * k)),
      restaurant: Math.max(1, Math.round(s.restaurant.cap * k)),
      pharmacy: Math.max(1, Math.round(s.pharmacy.cap * k)),
      bank: Math.max(1, Math.round(s.bank.cap * k)),
      gas: Math.max(1, Math.round(s.gas.cap * k)),
      facade: Math.max(3, Math.round(s.facade.cap * k)) };
  }
  inCity(x, z, m = 0){
    const r = this.cityRect;
    return x > r.minX - m && x < r.maxX + m && z > r.minZ - m && z < r.maxZ + m;
  }

  // ---- data loading (fire-and-forget; placement uses what has arrived) --
  _ensureData(x, z){
    if (this.islandData && this.islandData.loadTile){
      for (let tx = Math.floor((x - 700) / 1024); tx <= Math.floor((x + 700) / 1024); tx++)
        for (let tz = Math.floor((z - 700) / 1024); tz <= Math.floor((z + 700) / 1024); tz++)
          this.islandData.loadTile(tx, tz);
    }
    if (!this.fetchImpl || !this.inCity(x, z, 900)) return;
    const load = (key, url, json) => {
      if (this._loading.has(key)) return;
      this._loading.add(key);
      Promise.resolve(this.fetchImpl(url)).then(r => json ? r.json() : r.arrayBuffer())
        .then(v => { this._loading.delete(key); return v; })
        .catch(() => { this._loading.delete(key); return null; })
        .then(v => { if (v) this._onData(key, v); });
    };
    if (!this._chunkIndex) load('index', this.dataBase + 'chunks/index.json', true);
    if (!this._names) load('names', this.dataBase + 'names.json', true);
    if (this._chunkIndex){
      for (const c of this._chunkIndex.chunks){
        const cx = (c.bounds.minX + c.bounds.maxX) / 2, cz = (c.bounds.minZ + c.bounds.maxZ) / 2;
        if (dist(cx, cz, x, z) > 950) continue;
        const key = c.cx + ',' + c.cz;
        if (!this._chunks.has(key)) load('chunk:' + key, this.dataBase + 'chunks/' + c.file, false);
      }
    }
  }
  _onData(key, v){
    if (key === 'index') this._chunkIndex = v;
    else if (key === 'names') this._names = v;
    else if (key.startsWith('chunk:')){
      try { this._chunks.set(key.slice(6), decodeChunk(v)); } catch (e) { /* bad chunk: skip */ }
    }
    this._scanT = 0;   // new data may unlock placements
  }
  // buildings + labels + convenience/shop POIs near (x,z) from whatever data is
  // loaded: city chunks inside Taipei, island tiles outside it.
  _nearbyData(x, z, r){
    const buildings = [], labels = [], pois = [];
    if (this.inCity(x, z, 120)){
      for (const ch of this._chunks.values()){
        for (const p of ch.pois)
          if ((p.kind === 'convenience' || SHOP_KINDS.includes(p.kind)) &&
              dist(p.point[0], p.point[1], x, z) < r + 200)
            pois.push({ id: p.id, kind: p.kind, x: p.point[0], z: p.point[1] });
        for (const b of ch.buildings){
          const c = polyCentroid(b.polygon);
          if (dist(c[0], c[1], x, z) > r + 160) continue;
          buildings.push({ type: b.building, poly: b.polygon, id: b.id,
            name: this._names ? this._names[b.id] : null });
        }
      }
    }
    if (this.islandData && this.islandData.tile){
      for (let tx = Math.floor((x - r - 300) / 1024); tx <= Math.floor((x + r + 300) / 1024); tx++)
      for (let tz = Math.floor((z - r - 300) / 1024); tz <= Math.floor((z + r + 300) / 1024); tz++){
        const t = this.islandData.tile(tx, tz);
        if (!t) continue;
        const city = this.inCity(t.cx, t.cz, -200);
        for (const l of t.labels){
          const kind = LABEL_KINDS[l.kind];
          if (kind !== 'station' && kind !== 'airport') continue;
          const wx = t.cx + l.x, wz = t.cz + l.z;
          if (dist(wx, wz, x, z) < r + 300) labels.push({ kind, name: l.name, x: wx, z: wz });
        }
        if (city) continue;   // Taipei buildings come from the chunks
        for (const b of t.buildings){
          const poly = [];
          for (let i = 0; i < b.pts.length; i += 2) poly.push([b.pts[i] + t.cx, b.pts[i + 1] + t.cz]);
          const c = polyCentroid(poly);
          if (dist(c[0], c[1], x, z) > r + 160) continue;
          buildings.push({ type: BUILDING_TYPES[b.type], poly, id: null, name: null });
        }
      }
    }
    return { buildings, labels, pois };
  }

  // is a w x d rectangle at (cx,cz,yaw) free to build on? Cover samples
  // must not be road(1)/building(2)/runway(3); unknown (null) samples are
  // tolerated only when most of the rect is known. opts.allowBackBuilding
  // lets the back strip overlap the host building (facade annexes).
  _freeRect(cx, cz, yaw, w, d, opts = {}){
    const f = { x: cx, z: cz, yaw };
    let known = 0, total = 0, buildingBad = 0, roadBad = 0;
    const nx = Math.max(2, Math.round(w / 2.4)), nz = Math.max(2, Math.round(d / 2.4));
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++){
      const lx = -w / 2 + w * i / nx, lz = -d / 2 + d * j / nz;
      const [wx, wz] = poiLocalToWorld(f, lx, lz);
      total++;
      if (this.exclude(wx, wz)) return false;
      const cov = this.coverAt(wx, wz);
      if (cov === null || cov === undefined) continue;
      known++;
      if (cov === 3) return false;
      if (cov === 1){
        // plaza/steps may reach the kerb strip in front of a facade annex
        if (!(opts.frontRoadFrom !== undefined && lz > opts.frontRoadFrom)) roadBad++;
      }
      if (cov === 2){
        // the cover raster stamps building edge cells, so samples just in
        // front of the host wall still read as building: exempt the back
        // strip, tolerate a small fraction elsewhere (neighbour corner)
        const back = opts.allowBackBuilding && lz < -d / 2 + (opts.backBuilding ?? 4.2);
        if (!back) buildingBad++;
      }
    }
    if (roadBad > total * (opts.maxRoadFrac ?? 0)) return false;
    if (buildingBad > total * (opts.maxBuildingFrac ?? 0)) return false;
    if (!opts.allowUnknown && known < total * 0.45) return false;
    // slope: corners must not disagree wildly (slab skirt covers the rest)
    const ys = [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2], [0, 0]]
      .map(([lx, lz]) => { const [wx, wz] = poiLocalToWorld(f, lx, lz); return this.groundAt(wx, wz); });
    if (Math.max(...ys) - Math.min(...ys) > (opts.maxSlope ?? 2.2)) return false;
    return true;
  }
  // place a w x d unit beside the road nearest (ax,az), front facing it.
  // Tries the preferred side, the other side, and shifts along the road.
  _siteBesideRoad(ax, az, w, d, { sidePref = 1, maxRoad = 340, extra = 2.4, freeOpts = {} } = {}){
    const rp = this.roadPoint(ax, az, maxRoad);
    if (!rp) return null;
    const rcx = rp.cx ?? rp.x, rcz = rp.cz ?? rp.z, rw = rp.w || 9;
    if (dist(rcx, rcz, ax, az) > maxRoad) return null;
    const u = [Math.sin(rp.yaw), Math.cos(rp.yaw)];        // along road
    const n = [Math.cos(rp.yaw), -Math.sin(rp.yaw)];       // across road
    for (const side of [sidePref, -sidePref])
      for (const shift of [0, 18, -18, 40, -40, 68, -68, 104, -104, 148, -148]){
        const off = rw / 2 + d / 2 + extra;
        const cx = rcx + n[0] * off * side + u[0] * shift;
        const cz = rcz + n[1] * off * side + u[1] * shift;
        const yaw = Math.atan2(-n[0] * side, -n[1] * side);  // front (+z) toward road
        if (this._freeRect(cx, cz, yaw, w, d, freeOpts)) return { x: cx, z: cz, yaw, roadDist: dist(rcx, rcz, ax, az) };
      }
    return null;
  }

  // desired facilities near the player: id -> placement descriptor.
  // Existing active facilities keep their spot (no re-siting jitter).
  _desired(x, z){
    const S = POI.stream, caps = this._caps(), want = new Map();
    const taken = [];   // [x,z,spacing] of accepted placements
    const spaced = (px, pz, sp) => taken.every(([tx, tz, ts]) => dist(px, pz, tx, tz) >= Math.max(sp, ts));
    // cross-kind spacing for the r15 shops: another kind's own spacing
    // (gas 520 m) must not blanket-ban shops around it; cap it at 110 m,
    // still far beyond any footprint overlap
    const spacedShop = (px, pz, sp) => taken.every(([tx, tz, ts]) =>
      dist(px, pz, tx, tz) >= Math.max(sp, Math.min(ts, 110)));
    const accept = (id, desc, sp) => { want.set(id, desc); taken.push([desc.x, desc.z, sp]); };
    for (const f of this.active.values())
      if (dist(f.x, f.z, x, z) < (S[f.kind] || S.facade).drop)
        accept(f.id, { existing: f, x: f.x, z: f.z, kind: f.kind }, 0);
    const data = this._nearbyData(x, z, Math.max(S.facade.build, S.convenience.build));
    // -- convenience: real POIs in Taipei, procedural cells outside --
    let nConv = [...want.values()].filter(d => d.kind === 'convenience').length;
    const poiStores = data.pois.filter(p => p.kind === 'convenience')
      .map(p => ({ ...p, d: dist(p.x, p.z, x, z) }))
      .filter(p => p.d < S.convenience.build).sort((a, b) => a.d - b.d);
    for (const p of poiStores){
      if (nConv >= caps.convenience) break;
      const id = 'conv-poi-' + p.id;
      if (want.has(id)) continue;
      const rp = this.roadPoint(p.x, p.z, 160);
      let side = 1;
      if (rp){ const n = [Math.cos(rp.yaw), -Math.sin(rp.yaw)];
        side = Math.sign((p.x - (rp.cx ?? rp.x)) * n[0] + (p.z - (rp.cz ?? rp.z)) * n[1]) || 1; }
      const site = this._siteBesideRoad(p.x, p.z, POI.store.w + 3, POI.store.d + 3.4,
        { sidePref: side, maxRoad: 160 });
      if (!site || !spaced(site.x, site.z, S.convenience.spacing)) continue;
      accept(id, { kind: 'convenience', ...site, variant: Math.floor(poiHash(p.id, 7) * 4),
        source: 'OSM POI ' + p.id }, S.convenience.spacing);
      nConv++;
    }
    {
      const cell = POI.cells.convenience.size;
      const cells = [];
      for (let i = Math.floor((x - S.convenience.build) / cell); i <= Math.floor((x + S.convenience.build) / cell); i++)
      for (let j = Math.floor((z - S.convenience.build) / cell); j <= Math.floor((z + S.convenience.build) / cell); j++)
        cells.push([i, j]);
      cells.sort((a, b) => dist((a[0] + 0.5) * cell, (a[1] + 0.5) * cell, x, z) -
                           dist((b[0] + 0.5) * cell, (b[1] + 0.5) * cell, x, z));
      for (const [i, j] of cells){
        if (nConv >= caps.convenience) break;
        if (poiHash(i, j) > POI.cells.convenience.chance) continue;
        const id = 'conv-cell-' + i + ',' + j;
        if (want.has(id)) continue;
        const ax = (i + 0.2 + 0.6 * poiHash(i, j + 91)) * cell;
        const az = (j + 0.2 + 0.6 * poiHash(i + 57, j)) * cell;
        if (dist(ax, az, x, z) > S.convenience.build + cell * 0.5) continue;
        const site = this._siteBesideRoad(ax, az, POI.store.w + 3, POI.store.d + 3.4, { maxRoad: 380 });
        if (!site || !spaced(site.x, site.z, S.convenience.spacing)) continue;
        accept(id, { kind: 'convenience', ...site, variant: Math.floor(poiHash(i, j + 3) * 4),
          source: 'procedural cell' }, S.convenience.spacing);
        nConv++;
      }
      // -- gas stations: sparse procedural cells, bigger lots --
      let nGas = [...want.values()].filter(d => d.kind === 'gas').length;
      const gcell = POI.cells.gas.size, gcells = [];
      for (let i = Math.floor((x - S.gas.build) / gcell); i <= Math.floor((x + S.gas.build) / gcell); i++)
      for (let j = Math.floor((z - S.gas.build) / gcell); j <= Math.floor((z + S.gas.build) / gcell); j++)
        gcells.push([i, j]);
      gcells.sort((a, b) => dist((a[0] + 0.5) * gcell, (a[1] + 0.5) * gcell, x, z) -
                            dist((b[0] + 0.5) * gcell, (b[1] + 0.5) * gcell, x, z));
      for (const [i, j] of gcells){
        if (nGas >= caps.gas) break;
        if (poiHash(i + 313, j - 77) > POI.cells.gas.chance) continue;
        const id = 'gas-cell-' + i + ',' + j;
        if (want.has(id)) continue;
        let site = null;
        for (let k = 0; k < 5 && !site; k++){
          const ax = (i + 0.15 + 0.7 * poiHash(i + k * 17, j + 31)) * gcell;
          const az = (j + 0.15 + 0.7 * poiHash(i + 43, j + k * 23)) * gcell;
          if (dist(ax, az, x, z) > S.gas.build + gcell * 0.5) continue;
          site = this._siteBesideRoad(ax, az, POI.gas.lotW + 1.5, POI.gas.lotD + 1,
            { maxRoad: 460, extra: 2.6, freeOpts: { maxBuildingFrac: 0.06 } });
        }
        if (!site || !spaced(site.x, site.z, S.gas.spacing)) continue;
        accept(id, { kind: 'gas', ...site, variant: Math.floor(poiHash(i + 9, j) * 3),
          source: 'procedural cell' }, S.gas.spacing);
        nGas++;
      }
    }
    // -- facades on real hospital / school / temple / station footprints --
    let nFacade = [...want.values()].filter(d => FACADE_LABEL[d.kind]).length;
    const perKind = {};
    for (const d of want.values()) if (FACADE_LABEL[d.kind]) perKind[d.kind] = (perKind[d.kind] || 0) + 1;
    const cands = [];
    for (const b of data.buildings){
      let kind = FACADE_TYPES[b.type];
      const c = polyCentroid(b.poly), bb = polyBBox(b.poly);
      if (!kind && b.type === 'transportation' &&
          data.labels.some(l => l.kind === 'station' && dist(l.x, l.z, c[0], c[1]) < 170)) kind = 'station';
      if (!kind) continue;
      const area = bb.w * bb.d;
      const d = Math.hypot(Math.max(bb.x0 - x, 0, x - bb.x1), Math.max(bb.z0 - z, 0, z - bb.z1));
      if (d > S.facade.build) continue;
      if (bb.w < 9 || bb.d < 8 || bb.w > 360 || bb.d > 360) continue;
      if (area < (kind === 'temple' ? 90 : 170)) continue;
      cands.push({ b, kind, c, bb, d });
    }
    cands.sort((a, b) => a.d - b.d);
    for (const cand of cands){
      if (nFacade >= caps.facade) break;
      if ((perKind[cand.kind] || 0) >= S.facade.perKind) continue;
      const id = 'facade-' + cand.kind + '-' + Math.round(cand.c[0]) + ',' + Math.round(cand.c[1]);
      if (want.has(id)) continue;
      const site = this._siteFacade(cand, data.labels);
      if (!site || !spaced(site.x, site.z, S.facade.spacing)) continue;
      if ([...want.values()].some(d => d.kind === cand.kind &&
          (d.name === site.name || cand.kind === 'station') &&
          dist(d.x, d.z, site.x, site.z) < 430)) continue;
      accept(id, { kind: cand.kind, ...site }, S.facade.spacing);
      nFacade++; perKind[cand.kind] = (perKind[cand.kind] || 0) + 1;
    }
    // -- restaurant / pharmacy / bank: real POIs if a re-fetch ever ships
    // them, procedural hash cells otherwise (island-wide, Taipei too;
    // spacing vs already-accepted stores/facades keeps them from
    // overlapping a real store or entrance; facades site first) --
    for (const kind of SHOP_KINDS){
      const cfg = S[kind], size = POI.shop[kind];
      let n = [...want.values()].filter(d => d.kind === kind).length;
      const real = data.pois.filter(p => p.kind === kind)
        .map(p => ({ ...p, d: dist(p.x, p.z, x, z) }))
        .filter(p => p.d < cfg.build).sort((a, b) => a.d - b.d);
      for (const p of real){
        if (n >= caps[kind]) break;
        const id = kind + '-poi-' + p.id;
        if (want.has(id)) continue;
        const rp = this.roadPoint(p.x, p.z, 160);
        let side = 1;
        if (rp){ const nn = [Math.cos(rp.yaw), -Math.sin(rp.yaw)];
          side = Math.sign((p.x - (rp.cx ?? rp.x)) * nn[0] + (p.z - (rp.cz ?? rp.z)) * nn[1]) || 1; }
        const site = this._siteBesideRoad(p.x, p.z, size.w + 3, size.d + 3.4,
          { sidePref: side, maxRoad: 160 });
        if (!site || !spacedShop(site.x, site.z, cfg.spacing)) continue;
        accept(id, { kind, ...site, variant: Math.floor(poiHash(p.id, 11) * 4),
          source: 'OSM POI ' + p.id }, cfg.spacing);
        n++;
      }
      const cell = POI.cells[kind].size, cells = [];
      for (let i = Math.floor((x - cfg.build) / cell); i <= Math.floor((x + cfg.build) / cell); i++)
      for (let j = Math.floor((z - cfg.build) / cell); j <= Math.floor((z + cfg.build) / cell); j++)
        cells.push([i, j]);
      cells.sort((a, b) => dist((a[0] + 0.5) * cell, (a[1] + 0.5) * cell, x, z) -
                           dist((b[0] + 0.5) * cell, (b[1] + 0.5) * cell, x, z));
      const seed = kind === 'restaurant' ? 101 : kind === 'pharmacy' ? 211 : 307;
      for (const [i, j] of cells){
        if (n >= caps[kind]) break;
        if (poiHash(i + seed, j - seed) > POI.cells[kind].chance) continue;
        const id = kind + '-cell-' + i + ',' + j;
        if (want.has(id)) continue;
        let site = null;
        for (let k = 0; k < 8 && !site; k++){
          const ax = (i + 0.15 + 0.7 * poiHash(i + seed + k * 17, j + 31)) * cell;
          const az = (j + 0.15 + 0.7 * poiHash(i + 43, j - seed + k * 23)) * cell;
          if (dist(ax, az, x, z) > cfg.build + cell * 0.5) continue;
          const cand = this._siteBesideRoad(ax, az, size.w + 3, size.d + 3.4, { maxRoad: 380 });
          // keep the sited shop inside (roughly) the build ring so a far
          // road-snap does not eat the cap while nearer cells go unbuilt
          if (cand && dist(cand.x, cand.z, x, z) <= cfg.build + 140 &&
              spacedShop(cand.x, cand.z, cfg.spacing)) site = cand;
        }
        if (!site) continue;
        accept(id, { kind, ...site, variant: Math.floor(poiHash(i + seed, j + 3) * 4),
          source: 'procedural cell' }, cfg.spacing);
        n++;
      }
    }
    // -- airport terminals at verified anchors --
    for (const t of AIRPORT_TERMINALS){
      if (dist(t.x, t.z, x, z) > S.terminal.build) continue;
      const id = 'terminal-' + t.id;
      if (want.has(id)) continue;
      const place = this._placeTerminal(t);
      if (!place) continue;   // data not loaded yet; retry next scan
      accept(id, { kind: 'terminal', ...place, terminal: t }, 0);
    }
    return want;
  }
  // attach an annex to a footprint edge with clear space in front of it.
  // Edges are scored by front clearance (cover samples) and length rather
  // than facing the nearest road point: for a big station footprint that
  // point can sit inside the building and mislead every edge.
  _siteFacade({ b, kind, c, bb }, labels){
    const edges = [];
    for (let i = 0; i < b.poly.length; i++){
      const p = b.poly[i], q = b.poly[(i + 1) % b.poly.length];
      const ex = q[0] - p[0], ez = q[1] - p[1], len = Math.hypot(ex, ez);
      if (len < 8) continue;
      let nx = ez / len, nz = -ex / len;
      const mx = (p[0] + q[0]) / 2, mz = (p[1] + q[1]) / 2;
      if ((mx - c[0]) * nx + (mz - c[1]) * nz < 0){ nx = -nx; nz = -nz; }
      // clearance in front of the edge: cover must not be building/runway
      let clear = 0, samples = 0, roadNear = 0;
      for (const t of [-0.32, 0, 0.32]) for (const s of [4, 8, 13]){
        const cov = this.coverAt(mx + ex * t + nx * s, mz + ez * t + nz * s);
        samples++;
        if (cov === 0 || cov === null || cov === undefined) clear++;
        if (cov === 1) roadNear++;
      }
      edges.push({ mx, mz, nx, nz, tx: ex / len, tz: ez / len, len,
        score: clear / samples * 3 + Math.min(len, 46) / 46 + (roadNear ? 0.5 : 0) });
    }
    edges.sort((a, b2) => b2.score - a.score);
    let name = b.name || null;
    if (kind === 'station'){
      const lab = labels.filter(l => l.kind === 'station')
        .sort((a, b2) => dist(a.x, a.z, c[0], c[1]) - dist(b2.x, b2.z, c[0], c[1]))[0];
      const labD = lab ? Math.hypot(Math.max(bb.x0 - lab.x, 0, lab.x - bb.x1),
                                    Math.max(bb.z0 - lab.z, 0, lab.z - bb.z1)) : 1e9;
      if (lab && labD < 220) name = /站$/.test(lab.name) ? lab.name : lab.name + '車站';
    }
    if (!name) name = FACADE_LABEL[kind];
    const depths = kind === 'school' ? [6.5, 5, 0]
      : kind === 'temple' ? [11, 9, 7, 0] : POI.facadeDepths;
    for (const e of edges.slice(0, 5)){
      const baseWidth = Math.max(10, Math.min(e.len - 1.5,
        kind === 'station' || kind === 'hospital' ? 28 : 24));
      const yaw = Math.atan2(e.nx, e.nz);   // front (+z) along outward normal
      for (const wf of [1, 0.72]) for (const shift of [0, 0.24, -0.24]){
        const width = Math.max(9.5, baseWidth * wf);
        const exx = e.mx + e.tx * e.len * shift, ezz = e.mz + e.tz * e.len * shift;
        for (const depth of depths){
          const off = depth > 0 ? depth / 2 + 0.25 : 1.55;
          const cx = exx + e.nx * off, cz = ezz + e.nz * off;
          if (this.exclude(cx, cz)) continue;
          const rectD = Math.max(depth, 2.5) + 3.4;
          if (!this._freeRect(cx, cz, yaw, width + 1.2, rectD,
              { allowBackBuilding: true, allowUnknown: true,
                maxBuildingFrac: 0.14, maxRoadFrac: 0.1,
                frontRoadFrom: depth / 2 + 0.6 })) continue;
          return { x: cx, z: cz, yaw, width, depth, name,
            source: 'OSM building=' + b.type + (b.id ? ' id ' + b.id : '') };
        }
      }
    }
    return null;
  }
  // search a free landside strip near a terminal anchor: footprint must be
  // clear of buildings/roads/aprons, entrance near a road, airside doors
  // facing apron cover. Cached once found; null while data is missing.
  _placeTerminal(t){
    const cached = this._terminalPlace.get(t.id);
    if (cached) return cached;
    if (this.islandData && this.islandData.loadTile)
      for (let tx = Math.floor((t.x - 800) / 1024); tx <= Math.floor((t.x + 800) / 1024); tx++)
      for (let tz = Math.floor((t.z - 800) / 1024); tz <= Math.floor((t.z + 800) / 1024); tz++)
        this.islandData.loadTile(tx, tz);
    const probe = this.coverAt(t.x, t.z);
    if (probe === null || probe === undefined) return null;   // tiles not in yet
    // Apron polygons near the anchor (r15): coverAt only stamps a band
    // round an apron outline, so the interior of a big apron reads as
    // free ground and the search below happily sited a terminal in the
    // middle of it (花蓮）. Reject any footprint whose centre/corners
    // fall inside an apron/helipad outline; aerodrome is the whole
    // airport boundary and does not count.
    const apronPolys = [];
    if (this.islandData && this.islandData.tiles)
      for (const tile of this.islandData.tiles.values()){
        if (Math.hypot(tile.cx - t.x, tile.cz - t.z) > 1600) continue;
        for (const a of tile.aero){
          const kind = AERO_KINDS[a.kind];
          if (kind !== 'apron' && kind !== 'helipad') continue;
          let x0 = 1e18, x1 = -1e18, z0 = 1e18, z1 = -1e18;
          for (let k = 0; k < a.pts.length; k += 2){
            const px = a.pts[k] + tile.cx, pz = a.pts[k + 1] + tile.cz;
            x0 = Math.min(x0, px); x1 = Math.max(x1, px);
            z0 = Math.min(z0, pz); z1 = Math.max(z1, pz);
          }
          if (x1 < t.x - 500 || x0 > t.x + 500 || z1 < t.z - 500 || z0 > t.z + 500) continue;
          apronPolys.push({ pts: a.pts, cx: tile.cx, cz: tile.cz, x0, x1, z0, z1 });
        }
      }
    const inApron = (x, z) => apronPolys.some(p => {
      if (x < p.x0 || x > p.x1 || z < p.z0 || z > p.z1) return false;
      let inside = false;
      const q = p.pts;
      for (let i = 0, j = q.length - 2; i < q.length; j = i, i += 2){
        const xi = q[i] + p.cx, zi = q[i + 1] + p.cz;
        const xj = q[j] + p.cx, zj = q[j + 1] + p.cz;
        if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
      }
      return inside;
    });
    let best = null;
    for (const scale of [t.scale, t.scale * 0.8, t.scale * 0.62]){
      const w = POI.terminal.w * scale, d = POI.terminal.d * scale;
      const yaws = [0, 1, 2, 3, 4, 5, 6, 7].map(i => t.yaw + i * Math.PI / 4);
      for (let ox = -320; ox <= 320; ox += 24) for (let oz = -320; oz <= 320; oz += 24){
        const cx = t.x + ox, cz = t.z + oz;
        if (Math.hypot(ox, oz) > 340 || this.exclude(cx, cz)) continue;
        for (const yaw of yaws){
          // coarse pass first (corners + centre), full rect only if promising
          const f = { x: cx, z: cz, yaw };
          let bad = false;
          for (const [lx, lz] of [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2], [0, 0]]){
            const [wx, wz] = poiLocalToWorld(f, lx, lz);
            const cov = this.coverAt(wx, wz);
            if (cov === 1 || cov === 2 || cov === 3 || inApron(wx, wz)){ bad = true; break; }
          }
          if (bad) continue;
          if (!this._freeRect(cx, cz, yaw, w + 3, d + 7, { maxSlope: 3 })) continue;
          const [fx, fz] = poiLocalToWorld(f, 0, d / 2 + 4);
          const rp = this.roadPoint(fx, fz, 220);
          const roadD = rp ? dist(rp.cx ?? rp.x, rp.cz ?? rp.z, fx, fz) : 999;
          let apron = 0, airsideBlocked = 0;
          for (const ahead of [35, 80, 140, 210]){
            const [ax, az] = poiLocalToWorld(f, 0, -d / 2 - ahead);
            const cov = this.coverAt(ax, az);
            if (cov === 3) apron++;
            // a building on the airside walk to the apron (r15 花蓮：
            // terminal sheds between the doors and the apron) — the
            // player must be able to walk out to the pavement
            else if (cov === 2 && !apron) airsideBlocked++;
          }
          // landside: the entrance should face the road the player
          // arrives on, not a shed or the airfield (r15 花蓮/嘉義：
          // apron probes alone turned entrances away from the street)
          let landRoad = 0, landBlocked = 0;
          for (const ahead of [15, 30, 45, 60]){
            const [lx2, lz2] = poiLocalToWorld(f, 0, d / 2 + ahead);
            const cov = this.coverAt(lx2, lz2);
            if (cov === 1) landRoad++;
            else if ((cov === 2 || cov === 3) && !landRoad) landBlocked++;
          }
          const score = apron * 60 - airsideBlocked * 45
            + landRoad * 18 - landBlocked * 35
            - Math.max(0, roadD - 25) * 0.7 - Math.hypot(ox, oz) * 0.22
            - (t.scale - scale) * 120;
          if (!best || score > best.score)
            best = { x: cx, z: cz, yaw, scale, score, roadD: Math.round(roadD), apron,
              source: t.source, quality: apron > 0 && roadD < 160 ? 'searched' : 'searched-weak' };
        }
      }
      if (best && best.quality === 'searched') break;
    }
    if (!best) best = { x: t.x, z: t.z, yaw: t.yaw, scale: t.scale, score: -1e9,
      roadD: null, apron: 0, source: t.source, quality: 'fallback-anchor' };
    this._terminalPlace.set(t.id, best);
    return best;
  }
  _build(id, desc){
    let f;
    if (desc.kind === 'convenience')
      f = buildConvenienceStore({ brand: POI.brands.convenience[desc.variant % 4], variant: desc.variant });
    else if (desc.kind === 'restaurant')
      f = buildRestaurant({ brand: POI.brands.restaurant[desc.variant % 4], variant: desc.variant });
    else if (desc.kind === 'pharmacy')
      f = buildPharmacy({ brand: POI.brands.pharmacy[desc.variant % 4], variant: desc.variant });
    else if (desc.kind === 'bank')
      f = buildBank({ brand: POI.brands.bank[desc.variant % 4], variant: desc.variant });
    else if (desc.kind === 'gas')
      f = buildGasStation({ brand: POI.brands.gas[desc.variant % 3], variant: desc.variant });
    else if (desc.kind === 'terminal')
      f = buildAirportTerminal({ name: desc.terminal.name, sub: desc.terminal.sub, scale: desc.scale });
    else
      f = buildFacadeAnnex({ kind: desc.kind, name: desc.name, width: desc.width, depth: desc.depth });
    f.id = id; f.x = desc.x; f.z = desc.z; f.yaw = desc.yaw;
    f.y = this.groundAt(desc.x, desc.z);
    f.source = desc.source || ''; f.scale = desc.scale || 1;
    f.placement = desc.quality || (desc.existing ? 'existing' : 'sited');
    f.group.position.set(f.x, f.y, f.z);
    f.group.rotation.y = f.yaw;
    f.group.traverse(o => { if (o.userData.nightOnly) o.visible = this._night; });
    if (this.scene && this.scene.add) this.scene.add(f.group);
    this.active.set(id, f);
    this._makeBodies(f);
    return f;
  }
  _remove(id){
    const f = this.active.get(id);
    if (!f) return;
    this._dropBodies(f);
    if (this.scene && this.scene.remove) this.scene.remove(f.group);
    f.group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    this.active.delete(id);
    if (this._insideId === id) this._insideId = null;
  }
  _refreshStats(){
    const s = { convenience: 0, restaurant: 0, pharmacy: 0, bank: 0, gas: 0,
      hospital: 0, school: 0, temple: 0, station: 0, terminal: 0, lobby: 0,
      facadeOnly: 0, colliders: 0, signs: 0, drawCalls: 0, bankBalance: this.bankBalance };
    for (const f of this.active.values()){
      s[f.kind] = (s[f.kind] || 0) + 1;
      if (FACADE_LABEL[f.kind]) (f.lobby ? s.lobby++ : s.facadeOnly++);
      s.colliders += f.colliders.length;
      s.signs += f.signs.length;
      f.group.traverse(o => { if (o.isMesh) s.drawCalls++; });
    }
    this.stats = s;
  }

  // per frame; snapshot is read, never mutated. Returns economy-style
  // events (entry toasts; money/health come from interact()).
  update(dt, focus, snap = {}){
    const events = [];
    if (!focus) return events;
    this._focus = { x: focus.x, z: focus.z };
    this._snap = snap;
    if (snap.money !== undefined && snap.money !== this._snapMoney){
      this._snapMoney = snap.money; this._cashPending = 0;
    }
    if (snap.bankBalance !== undefined){
      if (snap.bankBalance === this.bankBalance) this._bankPending = false;
      else if (!this._bankPending) this.bankBalance = Math.max(0, snap.bankBalance);
    }
    if (!!snap.night !== this._night) this.setNight(!!snap.night);
    this._ensureData(focus.x, focus.z);
    this._scanT -= dt;
    const moved = !this._lastScan || dist(focus.x, focus.z, this._lastScan[0], this._lastScan[1]) > 45;
    if (this._scanT <= 0 || moved){
      this._scanT = POI.stream.scanEvery;
      this._lastScan = [focus.x, focus.z];
      const want = this._desired(focus.x, focus.z);
      for (const id of [...this.active.keys()]) if (!want.has(id)) this._remove(id);
      let builds = 0;
      const fresh = [...want.entries()].filter(([id, d]) => !d.existing && !this.active.has(id))
        .sort((a, b) => dist(a[1].x, a[1].z, focus.x, focus.z) - dist(b[1].x, b[1].z, focus.x, focus.z));
      for (const [id, desc] of fresh){
        if (builds >= 3) break;   // spread builds over scans, no hitch
        this._build(id, desc);
        builds += desc.kind === 'terminal' ? 2 : 1;
      }
      this._refreshStats();
    }
    // entry toast + pooled interior light follow the nearest interior
    let inside = null, nearest = null, nd = 1e18;
    for (const f of this.active.values()){
      const d = dist(f.x, f.z, focus.x, focus.z);
      if (d < nd){ nd = d; nearest = f; }
      if (!f.interior || d > 60) continue;
      const [lx, lz] = poiWorldToLocal(f, focus.x, focus.z);
      const hw = (f.kind === 'terminal' ? POI.terminal.w / 2
        : POI.shop[f.kind] ? POI.shop[f.kind].w / 2
        : f.kind === 'convenience' ? POI.store.w / 2 : f.kind === 'gas' ? 6 : 9);
      if (Math.abs(lx - f.interior.x) < hw && Math.abs(lz - f.interior.z) < 8) inside = f;
    }
    if (inside && this._insideId !== inside.id){
      this._insideId = inside.id;
      events.push({ type: 'toast', text: inside.name, seconds: 2.2 });
      if (this.onEvent) this.onEvent(events[events.length - 1]);
    } else if (!inside) this._insideId = null;
    if (this._light){
      const host = inside || (nearest && nd < 16 && nearest.interior ? nearest : null);
      if (host){
        const [lx, lz] = [host.interior.x, host.interior.z];
        const [wx, wz] = poiLocalToWorld(host, lx, lz);
        this._light.position.set(wx, host.y + 3.1, wz);
        this._light.intensity = this._night ? 42 : 20;
      } else this._light.intensity = 0;
    }
    return events;
  }
  // nearest interact zone the player can use right now, or null
  _zone(action = null){
    const snap = this._snap || {}, focus = this._focus;
    let best = null, bd = 1e18;
    for (const f of this.active.values()){
      for (const zone of f.zones){
        if (action && zone.kind !== action) continue;
        if (!action && zone.kind === 'repair') continue;   // H key, not F
        if (!!zone.vehicle !== !!snap.inVehicle) continue;
        if (zone.vehicle && Math.abs(snap.speed || 0) > 1.6) continue;
        const [wx, wz] = poiLocalToWorld(f, zone.x, zone.z);
        const d = dist(wx, wz, focus.x, focus.z);
        if (d < zone.r && d < bd){ bd = d; best = { f, zone, x: wx, z: wz, d }; }
      }
    }
    return best;
  }
  prompt(){
    const hit = this._zone();
    if (!hit) return '';
    const P = POI.prices, snap = this._snap || {};
    switch (hit.zone.kind){
      case 'buy': return '按 F ' + hit.zone.label + '（$' + P.snack + '，回血 +' + P.snackHealth + '）';
      case 'fuel': {
        const repair = this._zone('repair');
        const cost = Math.round(P.repairPerHealth * Math.max(0, 100 - (snap.carHealth ?? 100)));
        return '按 F 加油（$' + P.fuel + '）' + (repair && cost > 0 ? '・按 H 修車保養（$' + cost + '）' : '');
      }
      case 'meal': return '按 F ' + hit.zone.label + '（$' + P.meal + '，回血 +' + P.mealHealth + '）';
      case 'medicine': return '按 F ' + hit.zone.label + '（$' + P.medicine + '，回血 +' + P.medicineHealth + '）';
      case 'bank': return '按 F 存款 $' + Math.min(P.bankStep, Math.max(0, (snap.money ?? 0) + this._cashPending)) +
        '（存款餘額 $' + this.bankBalance + '）';
      case 'atm': return '按 F ATM 提款 $' + Math.min(P.bankStep, this.bankBalance) +
        '（存款餘額 $' + this.bankBalance + '）';
      case 'heal': return '按 F ' + hit.zone.label + '（$' + P.heal + '，回滿血）';
      case 'bless': return '按 F 參拜';
      case 'info': return '按 F ' + hit.zone.label;
      default: return '按 F ' + hit.zone.label;
    }
  }
  // F key (action null) or H key (action 'repair'). Returns economy-style
  // events; also forwards each to opts.onEvent. Fuel is event-only: the
  // game has no fuel system yet, main/economy decide what it means.
  interact(action = null){
    const events = [];
    const hit = this._zone(action);
    if (!hit) return events;
    const P = POI.prices, snap = this._snap || {};
    // cash already committed since the last snapshot counts against the
    // balance, so mashing F cannot spend/deposit the same money twice
    const money = (snap.money ?? 0) + this._cashPending;
    const emit = ev => { events.push(ev); if (this.onEvent) this.onEvent(ev); };
    const toast = (text, seconds = 2.6) => emit({ type: 'toast', text, seconds });
    const charge = (cost, reason) => {
      if (money < cost){ toast(hit.f.name + '：需要 $' + cost + '，錢不夠'); return false; }
      if (cost > 0){ this._cashPending -= cost; emit({ type: 'money', delta: -cost, reason }); }
      return true;
    };
    switch (hit.zone.kind){
      case 'buy':
        if ((snap.health ?? 100) >= 100){ toast(hit.f.name + '：血量已滿，先逛逛就好'); break; }
        if (!charge(P.snack, 'convenience')) break;
        emit({ type: 'health', delta: P.snackHealth, reason: 'convenience' });
        toast(hit.f.name + '：買了飲料和食物 -$' + P.snack + '，回血 +' + P.snackHealth);
        break;
      case 'fuel':
        if (!charge(P.fuel, 'fuel')) break;
        emit({ type: 'fuel', amount: 1, stationId: hit.f.id, reason: 'gas' });
        toast(hit.f.name + '：加滿油 -$' + P.fuel);
        break;
      case 'repair': {
        const missing = Math.max(0, 100 - (snap.carHealth ?? 100));
        if (missing < 1){ toast(hit.f.name + '：車況很好，不用修'); break; }
        const cost = Math.round(P.repairPerHealth * missing);
        if (!charge(cost, 'gas-repair')) break;
        emit({ type: 'repairVehicle', reason: 'gas' });
        toast(hit.f.name + '：修車保養完成 -$' + cost);
        break;
      }
      case 'meal':
        if ((snap.health ?? 100) >= 100){ toast(hit.f.name + '：吃飽了，先逛逛就好'); break; }
        if (!charge(P.meal, 'restaurant')) break;
        emit({ type: 'health', delta: P.mealHealth, reason: 'restaurant' });
        toast(hit.f.name + '：吃了一餐 -$' + P.meal + '，回血 +' + P.mealHealth);
        break;
      case 'medicine':
        if ((snap.health ?? 100) >= 100){ toast(hit.f.name + '：血量已滿，不用買藥'); break; }
        if (!charge(P.medicine, 'pharmacy')) break;
        emit({ type: 'health', delta: P.medicineHealth, reason: 'pharmacy' });
        toast(hit.f.name + '：買了藥 -$' + P.medicine + '，回血 +' + P.medicineHealth);
        break;
      case 'bank': {
        const amount = Math.min(P.bankStep, Math.max(0, money));
        if (amount <= 0){ toast(hit.f.name + '：身上沒有現金可存（存款餘額 $' + this.bankBalance + '）'); break; }
        this._cashPending -= amount;
        this.bankBalance += amount; this._bankPending = true;
        emit({ type: 'money', delta: -amount, reason: 'bank-deposit' });
        emit({ type: 'bank', delta: amount, balance: this.bankBalance, reason: 'bank-deposit' });
        toast(hit.f.name + '：存款 $' + amount + '，存款餘額 $' + this.bankBalance);
        break;
      }
      case 'atm': {
        const amount = Math.min(P.bankStep, this.bankBalance);
        if (amount <= 0){ toast(hit.f.name + '：存款餘額 $0，先到櫃檯存款'); break; }
        this._cashPending += amount;
        this.bankBalance -= amount; this._bankPending = true;
        emit({ type: 'money', delta: amount, reason: 'bank-withdraw' });
        emit({ type: 'bank', delta: -amount, balance: this.bankBalance, reason: 'bank-withdraw' });
        toast(hit.f.name + '：ATM 提款 $' + amount + '，存款餘額 $' + this.bankBalance);
        break;
      }
      case 'heal':
        if ((snap.health ?? 100) >= 100){ toast(hit.f.name + '：目前不用掛號'); break; }
        if (!charge(P.heal, 'hospital')) break;
        emit({ type: 'health', delta: 100, reason: 'hospital' });
        toast(hit.f.name + '：治療完成 -$' + P.heal + '，血量回滿');
        break;
      case 'bless':
        emit({ type: 'blessing', templeId: hit.f.id });
        toast(hit.f.name + '：參拜完成，保佑行車平安', 3);
        break;
      case 'info':
        toast(hit.zone.text || hit.f.name, 3.4);
        break;
    }
    this.stats.bankBalance = this.bankBalance;
    return events;
  }
  mapPoints(){
    const icon = { convenience: '商', restaurant: '食', pharmacy: '藥', bank: '銀',
      gas: '油', hospital: '醫', school: '校', temple: '廟', station: '站', terminal: '機' };
    const color = { convenience: '#2e9a5a', restaurant: '#d84a3a', pharmacy: '#2a9a5a',
      bank: '#c8a84a', gas: '#e8a13a', hospital: '#e04a4a',
      school: '#5a7ac8', temple: '#c86a2a', station: '#3a8ac8', terminal: '#8a6ad8' };
    return [...this.active.values()].map(f => ({ x: f.x, z: f.z, kind: 'poi-' + f.kind,
      label: f.name, color: color[f.kind] || '#ffffff', icon: icon[f.kind] || '・' }));
  }
  // world-space door positions (HUD guidance / tests)
  doors(){
    const out = [];
    for (const f of this.active.values())
      for (const d of f.doors){
        const [x, z] = poiLocalToWorld(f, d.x, d.z);
        out.push({ id: f.id, kind: f.kind, name: f.name, x, z, w: d.w });
      }
    return out;
  }
  debugState(){
    return { active: this.active.size, bankBalance: this.bankBalance, stats: { ...this.stats },
      facilities: [...this.active.values()].map(f => ({ id: f.id, kind: f.kind, name: f.name,
        x: Math.round(f.x), z: Math.round(f.z), lobby: f.lobby, placement: f.placement,
        signs: f.signs.length, colliders: f.colliders.length })) };
  }
  dispose(){
    for (const id of [...this.active.keys()]) this._remove(id);
    if (this._light && this.scene && this.scene.remove) this.scene.remove(this._light);
    this._refreshStats();
  }
}
