import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LIFE } from './config/life.js';

// Street life visuals + anchors (r15): bus stops with shelters, night neon
// shop signs, and night markets at verified real sites. The behaviour and
// the scheduled bus itself live in src/ambient.js; this system builds the
// sets around the player from the ambient road graph (already-loaded
// island tiles only, never fetches), hands ambient the stop list and the
// wait/vendor/browse anchors, and drives the night glow.
//
// Everything is instanced: stops 8 draw calls, neon 3, a night market ~7,
// however dense the street. Caps shrink on low quality. Placement is
// deterministic (hashed from road endpoints), so the same stop/sign/stall
// stands in the same place after every rebuild, and stop/anchor ids are
// stable so waiting NPCs keep their shelter across rebuilds.
//
// Interface:
//   new LifeSystem(scene, { ambient, groundY, exclude, quality, random })
//   update(dt, focus {x,y,z}, { hour } or { night })
//   setQuality('low'|'medium'|'high')
//   prompt(focus, riding)       boarding / alighting prompt or null
//   waitingPrompt(focus)        "at a stop, bus Xm away" or null
//   stats { stops, neon, stalls, lanterns, market, drawCalls, night }
//   stops / marketSite for tests and screenshots
//   dispose()
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hash2 = (a, b) => {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
// same projection as src/main.js ORIGIN
const ORIGIN = { lat: 25.04216, lon: 121.53535 };
export const projectLL = (lat, lon) => ({
  x: (lon - ORIGIN.lon) * 111320 * Math.cos(ORIGIN.lat * Math.PI / 180),
  z: -(lat - ORIGIN.lat) * 110574,
});
export function nightFactorForHour(hour) {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 19 || h < 5) return 1;
  if (h >= 17.5) return (h - 17.5) / 1.5;      // dusk ramp, signs come on
  if (h < 6.5) return 1 - (h - 5) / 1.5;       // dawn ramp
  return 0;
}

function canvasTexture(w, h, draw) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
const FONT = '"Noto Sans TC","Microsoft JhengHei",sans-serif';

export class LifeSystem {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.ambient = opts.ambient || null;
    this.exclude = opts.exclude || (() => false);
    this.random = opts.random || Math.random;
    const ground = opts.groundY ||
      (this.ambient ? (x, z) => this.ambient.groundY(x, z) : () => 0);
    this.groundY = (x, z) => { const y = ground(x, z); return Number.isFinite(y) ? y : 0; };
    this.quality = LIFE.bus.quality[opts.quality] ? opts.quality : 'high';
    this.caps = LIFE.bus.quality[this.quality];
    this.group = new THREE.Group();
    this.group.name = 'street-life';
    if (scene && scene.add) scene.add(this.group);
    this.centre = null;
    this.edgeSig = null;
    this.checkT = 0;
    this.night = 0;
    this.nightTarget = 0;
    this.stops = [];
    this.marketSite = null;
    this.stats = { stops: 0, neon: 0, stalls: 0, lanterns: 0, market: null,
      drawCalls: 0, night: 0, rebuilds: 0 };
    this._dummy = new THREE.Object3D();
    this._color = new THREE.Color();
    this.makeMaterials();
  }

  makeMaterials() {
    const signTex = canvasTexture(256, 320, (g, w, h) => {
      g.fillStyle = '#1450a0'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#ffffff';
      g.font = `bold 74px ${FONT}`; g.textAlign = 'center';
      g.fillText('公車站', w / 2, 108);
      g.font = 'bold 40px sans-serif';
      g.fillText('BUS STOP', w / 2, 168);
      // simple bus pictogram
      g.fillRect(48, 205, 160, 78);
      g.fillStyle = '#1450a0';
      g.fillRect(60, 218, 136, 30);
      g.beginPath(); g.arc(88, 292, 15, 0, 7); g.arc(168, 292, 15, 0, 7); g.fill();
    });
    const panelTex = canvasTexture(256, 360, (g, w, h) => {
      g.fillStyle = '#f4f6f8'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#1450a0'; g.fillRect(0, 0, w, 58);
      g.fillStyle = '#fff'; g.font = `bold 34px ${FONT}`; g.textAlign = 'center';
      g.fillText('路線資訊', w / 2, 42);
      const routes = [['307', '板橋－撫遠街'], ['605', '汐止－台北車站'],
        ['672', '大鵬新城－民生社區'], ['藍2', '新莊－捷運台大醫院'],
        ['紅25', '南港－捷運北門']];
      g.textAlign = 'left';
      routes.forEach(([num, dest], i) => {
        const y = 108 + i * 50;
        g.fillStyle = ['#c23a2a', '#2f8a4a', '#2456a8', '#7a3a9a', '#d07a1a'][i];
        g.beginPath(); g.roundRect(14, y - 32, 72, 40, 8); g.fill();
        g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.textAlign = 'center';
        g.fillText(num, 50, y - 3);
        g.fillStyle = '#22262e'; g.font = `24px ${FONT}`; g.textAlign = 'left';
        g.fillText(dest, 98, y - 3);
      });
    });
    this.mats = {
      frame: new THREE.MeshStandardMaterial({ color: 0x3d454f, metalness: 0.55, roughness: 0.5 }),
      roof: new THREE.MeshStandardMaterial({ color: 0x2e6b8a, metalness: 0.3, roughness: 0.55 }),
      bench: new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.85 }),
      sign: new THREE.MeshStandardMaterial({
        ...(signTex ? { map: signTex, emissiveMap: signTex } : {}),
        color: signTex ? 0xffffff : 0x1450a0, emissive: 0xffffff,
        emissiveIntensity: 0, roughness: 0.5, side: THREE.DoubleSide }),
      panel: new THREE.MeshStandardMaterial({
        ...(panelTex ? { map: panelTex, emissiveMap: panelTex } : {}),
        color: panelTex ? 0xffffff : 0xe8ecef, emissive: 0xffffff,
        emissiveIntensity: 0, roughness: 0.6, side: THREE.DoubleSide }),
      glass: new THREE.MeshStandardMaterial({ color: 0x9fc4d8, transparent: true,
        opacity: 0.26, roughness: 0.15, metalness: 0.3, depthWrite: false,
        side: THREE.DoubleSide }),
      // instance-coloured, unlit: day = painted sign, night = neon.
      // toneMapped off + colour multiplier > 1 gives the glow read
      // without bloom or point lights.
      neon: new THREE.MeshBasicMaterial({ color: 0x6b6b6b, toneMapped: false }),
      ad: new THREE.MeshBasicMaterial({ color: 0xbfbfbf, toneMapped: false }),
      lantern: new THREE.MeshBasicMaterial({ color: 0x808080, toneMapped: false }),
      glow: new THREE.MeshBasicMaterial({ color: 0xffc978, transparent: true,
        opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
        side: THREE.DoubleSide }),
      neonGlow: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
        side: THREE.DoubleSide }),
      counter: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 }),
      canopy: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9,
        side: THREE.DoubleSide }),
    };
  }

  setQuality(q) {
    if (!LIFE.bus.quality[q] || q === this.quality) return;
    this.quality = q;
    this.caps = LIFE.bus.quality[q];
    this.centre = null;   // rebuild with the new caps on the next update
  }

  // one InstancedMesh from [{x,y,z,yaw,color,scaleY}]
  inst(geo, mat, list, { shadow = false } = {}) {
    if (!list.length) { geo.dispose(); return null; }
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((p, i) => {
      this._dummy.position.set(p.x, p.y, p.z);
      this._dummy.rotation.set(0, p.yaw || 0, 0);
      this._dummy.scale.set(p.scaleX || 1, p.scaleY || 1, p.scaleZ || 1);
      this._dummy.updateMatrix();
      im.setMatrixAt(i, this._dummy.matrix);
      if (p.color !== undefined) im.setColorAt(i, this._color.set(p.color));
    });
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = shadow;
    im.frustumCulled = false;
    this.group.add(im);
    return im;
  }
  clearGroup() {
    for (const child of [...this.group.children]) {
      this.group.remove(child);
      child.traverse(o => {
        if (o.isMesh) {
          o.geometry.dispose();
          if (o.material && o.material.map && o.userData.ownTexture) {
            o.material.map.dispose(); o.material.dispose();
          }
        }
      });
    }
  }

  rebuild(focus) {
    const amb = this.ambient;
    this.clearGroup();
    this.centre = { x: focus.x, z: focus.z };
    this.stats.rebuilds++;
    if (!amb || !amb.carEdges || !amb.carEdges.length) {
      this.stops = []; this.marketSite = null;
      if (amb) { amb.busStops = []; amb.lifeAnchors = { wait: [], vendor: [], browse: [] }; amb.lifeAnchorIds = new Set(); }
      this.stats = { ...this.stats, stops: 0, neon: 0, stalls: 0, lanterns: 0, market: null, drawCalls: 0 };
      return;
    }
    const stops = this.buildStops(focus);
    const neonCount = this.buildNeon(focus);
    const market = this.buildMarket(focus);
    // hand ambient the anchors + stop list
    const waitAnchors = [];
    for (const stop of stops) {
      for (let i = 0; i < LIFE.bus.waitersPerStop; i++) {
        const along = (i - (LIFE.bus.waitersPerStop - 1) / 2) * 1.35;
        waitAnchors.push({
          id: `${stop.id}#${i}`, stopId: stop.id,
          x: stop.x + Math.sin(stop.yaw) * along,
          z: stop.z + Math.cos(stop.yaw) * along,
          y: stop.y, yaw: Math.atan2(-stop.rx, -stop.rz),   // face the road
          edge: stop.edge, s: stop.s, off: stop.off, dir: stop.dir,
        });
      }
    }
    amb.busStops = stops;
    amb.lifeAnchors = { wait: waitAnchors, vendor: market.vendor, browse: market.browse };
    amb.lifeAnchorIds = new Set([
      ...waitAnchors.map(a => a.id),
      ...market.vendor.map(a => a.id),
      ...market.browse.map(a => a.id),
    ]);
    this.stops = stops;
    this.marketSite = market.site;
    if (amb.fillLifeRoles) amb.fillLifeRoles(focus);
    let calls = 0;
    this.group.traverse(o => { if (o.isMesh && o.visible) calls++; });
    this.stats = { ...this.stats, stops: stops.length, neon: neonCount,
      stalls: market.stalls, lanterns: market.lanterns,
      market: market.site ? market.site.name : null, drawCalls: calls };
    this.applyNight();
  }

  buildStops(focus) {
    const amb = this.ambient, cands = [];
    for (const e of amb.carEdges) {
      if (e.rank < 2 || e.w < 7 || e.bridge || e.link || e.len < 45) continue;
      const seed = hash2(Math.round(e.ax * 2), Math.round(e.az * 2));
      for (const dir of e.oneway ? [1] : [1, -1]) {
        const phase = (seed + (dir > 0 ? 0 : 0.37)) % 1;
        for (let s = 38 + phase * LIFE.bus.stopSpacing; s < e.len - 30;
             s += LIFE.bus.stopSpacing) {
          // bus centre stops at s; its front door (4 m ahead) meets the shelter
          const doorS = s + dir * 4.0;
          if (doorS < 12 || doorS > e.len - 12) continue;
          const p = amb.pointAt(e, doorS);
          const hx = p.dx * dir, hz = p.dz * dir;
          const rx = -hz, rz = hx;                    // right of travel = kerb
          const off = e.w / 2 + 1.85;
          const x = p.x + rx * off, z = p.z + rz * off;
          const dFocus = Math.hypot(x - focus.x, z - focus.z);
          if (dFocus > LIFE.bus.stopRadius) continue;
          if (this.exclude(x, z)) continue;
          if (amb.coverAt(x, z) === 2) continue;      // inside a building
          cands.push({
            id: `stop:${Math.round(e.ax)},${Math.round(e.az)},${Math.round(e.bx)},${Math.round(e.bz)}:${Math.round(s)}:${dir}`,
            edge: e, dir, s, x, z, y: this.groundY(x, z),
            yaw: Math.atan2(hx, hz), rx, rz, off,
            name: e.name || '公車站', dFocus,
          });
        }
      }
    }
    cands.sort((a, b) => a.dFocus - b.dFocus);
    const stops = [];
    for (const c of cands) {
      if (stops.length >= this.caps.stops) break;
      if (stops.some(o => Math.hypot(o.x - c.x, o.z - c.z) < 58)) continue;
      stops.push(c);
    }
    if (!stops.length) return stops;
    // shelter parts, local axes: +z = travel direction, +x = toward road
    const merged = parts => mergeGeometries(parts.map(g => g.index ? g.toNonIndexed() : g), false);
    const box = (w, h, d, x, y, z) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g;
    };
    const cyl = (r, h, x, y, z) => {
      const g = new THREE.CylinderGeometry(r, r, h, 7); g.translate(x, y, z); return g;
    };
    const frameGeo = merged([
      cyl(0.055, 3.3, 0.95, 1.65, 2.75),                       // sign pole
      cyl(0.05, 2.55, 0.82, 1.27, 2.4), cyl(0.05, 2.55, 0.82, 1.27, -2.4),
      cyl(0.05, 2.55, -0.82, 1.27, 2.4), cyl(0.05, 2.55, -0.82, 1.27, -2.4),
      box(0.07, 0.07, 5.0, 0.82, 2.5, 0), box(0.07, 0.07, 5.0, -0.82, 2.5, 0),
    ]);
    const roofGeo = new THREE.BoxGeometry(2.05, 0.09, 5.5);
    roofGeo.rotateZ(0.055); roofGeo.translate(0, 2.66, 0);
    const benchGeo = merged([
      box(0.5, 0.09, 3.9, -0.5, 0.58, 0),
      box(0.08, 0.52, 3.9, -0.78, 0.95, 0),
      box(0.44, 0.55, 0.08, -0.5, 0.28, 1.7), box(0.44, 0.55, 0.08, -0.5, 0.28, -1.7),
    ]);
    const signGeo = new THREE.PlaneGeometry(0.98, 1.22);
    signGeo.rotateY(Math.PI / 2); signGeo.translate(0.95, 2.85, 2.75);
    const panelGeo = new THREE.PlaneGeometry(0.78, 1.1);
    panelGeo.rotateY(Math.PI / 2); panelGeo.translate(0.84, 1.62, -1.55);
    const glassGeo = new THREE.PlaneGeometry(4.9, 1.75);
    glassGeo.rotateY(Math.PI / 2); glassGeo.translate(-0.86, 1.32, 0);
    const adGeo = box(0.16, 1.75, 1.15, 0.72, 1.28, -2.75);
    const glowGeo = new THREE.CircleGeometry(3.6, 20);
    glowGeo.rotateX(-Math.PI / 2); glowGeo.translate(0, 0.07, 0);
    const adColors = [0xffd9a0, 0xa0d8ff, 0xffb0c8, 0xb8ffc8, 0xfff2a0];
    const at = (extra = {}) => stops.map((st, i) => ({
      x: st.x, y: st.y, z: st.z, yaw: st.yaw,
      ...(extra.color ? { color: adColors[i % adColors.length] } : {}),
    }));
    this.inst(frameGeo, this.mats.frame, at(), { shadow: true });
    this.inst(roofGeo, this.mats.roof, at(), { shadow: true });
    this.inst(benchGeo, this.mats.bench, at());
    this.inst(signGeo, this.mats.sign, at());
    this.inst(panelGeo, this.mats.panel, at());
    this.inst(glassGeo, this.mats.glass, at());
    this.inst(adGeo, this.mats.ad, at({ color: true }));
    this._stopGlow = this.inst(glowGeo, this.mats.glow, at());
    return stops;
  }

  buildNeon(focus) {
    const amb = this.ambient, vertical = [], horizontal = [];
    for (const e of amb.carEdges) {
      const density = LIFE.neon.density[e.hw];
      if (!density || e.w < 5.5 || e.bridge || e.link) continue;
      const seed = hash2(Math.round(e.bx * 2), Math.round(e.bz * 2));
      for (let s = 10 + seed * LIFE.neon.step; s < e.len - 6; s += LIFE.neon.step) {
        const h1 = hash2(Math.round(e.ax + s), Math.round(e.az - s));
        if (h1 > density) continue;
        const p = amb.pointAt(e, s);
        if (Math.hypot(p.x - focus.x, p.z - focus.z) > LIFE.neon.radius) continue;
        const side = h1 * 7 % 1 < 0.5 ? 1 : -1;
        const ox = -p.dz * side, oz = p.dx * side;      // outward from road
        const off = e.w / 2 + 2.7 + (h1 * 13 % 1) * 1.4;
        const x = p.x + ox * off, z = p.z + oz * off;
        if (this.exclude(x, z)) continue;
        // a shop sign needs a shop: building cover at some depth behind
        // the sign (facades sit at varying setbacks / arcades), or (cover
        // unknown) a built-up area at all. In the browser the cover raster
        // exists and a single-depth probe rejected most real shopfronts
        // (14 signs in 板橋 vs 91 in the node test where cover is null).
        let cover = null, hasBuilding = false;
        for (const depth of [0, 1.6, 3.2, 5]) {
          const c = amb.coverAt(x + ox * depth, z + oz * depth);
          if (c !== null) cover = c;
          if (c === 2) { hasBuilding = true; break; }
        }
        if (!hasBuilding) {
          if (cover === null && amb.buildingsNear < 15) continue;
          // setback shopfront in a dense district: some signs still stand
          if (cover !== null && !(amb.buildingsNear > 40 && h1 * 11 % 1 < 0.4)) continue;
        }
        const color = LIFE.neon.palette[Math.floor(h1 * 997) % LIFE.neon.palette.length];
        const gy = this.groundY(x, z);
        if (h1 * 3 % 1 < 0.62) {
          // vertical blade sign protruding from the facade, faces along street
          vertical.push({ x, y: gy + 3.6 + (h1 * 17 % 1) * 3.4, z, ox, oz,
            dx: p.dx, dz: p.dz, vertical: true,
            yaw: Math.atan2(p.dx, p.dz), color,
            scaleY: 0.85 + (h1 * 19 % 1) * 0.7,
            d: Math.hypot(x - focus.x, z - focus.z) });
        } else {
          horizontal.push({ x, y: gy + 3.0 + (h1 * 23 % 1) * 0.9, z, ox, oz,
            dx: p.dx, dz: p.dz, vertical: false,
            yaw: Math.atan2(-ox, -oz), color,
            d: Math.hypot(x - focus.x, z - focus.z) });
        }
      }
    }
    const byDist = (a, b) => a.d - b.d;
    vertical.sort(byDist); horizontal.sort(byDist);
    const vCap = Math.round(this.caps.neon * 0.62);
    const vList = vertical.slice(0, vCap);
    const hList = horizontal.slice(0, this.caps.neon - vList.length);
    const vGeo = new THREE.BoxGeometry(0.82, 2.3, 0.16);
    const hGeo = new THREE.BoxGeometry(2.9, 0.74, 0.16);
    this.inst(vGeo, this.mats.neon, vList);
    this.inst(hGeo, this.mats.neon, hList);
    // additive halo planes behind the signs, night only
    const glowList = [
      ...vList.map(p => ({ ...p, scaleX: 2.4, scaleY: p.scaleY * 1.45 })),
      ...hList.map(p => ({ ...p, scaleX: 2.8, scaleY: 0.55 })),
    ];
    const glowGeo = new THREE.PlaneGeometry(1.15, 2.5);
    this._neonGlow = this.inst(glowGeo, this.mats.neonGlow, glowList);
    this.neonSigns = [...vList, ...hList];   // for debug / screenshots
    return vList.length + hList.length;
  }

  buildMarket(focus) {
    const amb = this.ambient;
    const empty = { site: null, stalls: 0, lanterns: 0, vendor: [], browse: [] };
    this.marketRow = null;
    let site = null, siteD = Infinity;
    for (const s of LIFE.market.sites) {
      const p = projectLL(s.lat, s.lon);
      const d = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (d < siteD) { siteD = d; site = { ...s, x: p.x, z: p.z }; }
    }
    if (!site || siteD > LIFE.market.radius) return empty;
    // the market street: nearest usable edge to the verified centre,
    // preferring the small streets night markets actually occupy
    let best = null, bestScore = Infinity, bestS = 0;
    for (const e of amb.edges) {
      if (e.bridge || e.link || e.len < 55 || e.w < 3.4 || e.w > 17) continue;
      if (e.hw === 'motorway' || e.hw === 'trunk' || e.hw === 'primary') continue;
      const c = amb.edgeClosest(e, site);
      if (c.d > 130) continue;
      const score = c.d + (e.rank >= 3 ? 45 : 0) +
        (['pedestrian', 'residential', 'tertiary', 'living_street'].includes(e.hw) ? 0 : 18);
      if (score < bestScore) { bestScore = score; best = e; bestS = c.s; }
    }
    if (!best) return empty;
    const e = best;
    const s0 = clamp(bestS, 20, Math.max(20, e.len - 20));
    const stalls = [];
    for (let s = Math.max(9, s0 - LIFE.market.rowLength / 2);
         s < Math.min(e.len - 9, s0 + LIFE.market.rowLength / 2);
         s += LIFE.market.stallPitch) {
      for (const side of [1, -1]) {
        const p = amb.pointAt(e, s + (side > 0 ? 0 : LIFE.market.stallPitch / 2));
        const ox = -p.dz * side, oz = p.dx * side;
        const off = e.w / 2 + 1.6;
        const x = p.x + ox * off, z = p.z + oz * off;
        if (this.exclude(x, z) || amb.coverAt(x, z) === 2) continue;
        stalls.push({ s, side, x, z, y: this.groundY(x, z), ox, oz, off,
          yaw: Math.atan2(-ox, -oz),        // stall front faces the street
          d: Math.abs(s - s0) });
      }
    }
    stalls.sort((a, b) => a.d - b.d);
    const kept = stalls.slice(0, this.caps.stalls).sort((a, b) => a.s - b.s || a.side - b.side);
    if (!kept.length) return empty;
    const canopyColors = [0xc23a2a, 0x2456a8, 0x2f8a4a, 0xe0a83a, 0x7a3a9a, 0xd86a2a];
    const counterColors = [0x9a7a5a, 0xb84a3a, 0x5a7a8a, 0xc8b89a, 0x7a5a8a];
    const at = (colors) => kept.map((st, i) => ({
      x: st.x, y: st.y, z: st.z, yaw: st.yaw,
      color: colors[Math.floor(hash2(i * 31, st.side * 7 + Math.round(st.s)) * colors.length) % colors.length],
    }));
    const counterGeo = new THREE.BoxGeometry(2.65, 1.05, 0.95);
    counterGeo.translate(0, 0.55, 0);
    const canopyGeo = new THREE.BoxGeometry(3.05, 0.08, 2.1);
    canopyGeo.rotateX(-0.17); canopyGeo.translate(0, 2.5, 0.18);
    const postParts = [];
    for (const [px, pz] of [[-1.38, 0.85], [1.38, 0.85], [-1.38, -0.85], [1.38, -0.85]]) {
      const g = new THREE.CylinderGeometry(0.04, 0.04, 2.45, 6);
      g.translate(px, 1.22, pz); postParts.push(g.toNonIndexed());
    }
    const signGeo = new THREE.BoxGeometry(2.45, 0.56, 0.1);
    signGeo.translate(0, 2.08, 0.95);
    const glowGeo = new THREE.CircleGeometry(2.5, 18);
    glowGeo.rotateX(-Math.PI / 2); glowGeo.translate(0, 0.07, 0.6);
    this.inst(counterGeo, this.mats.counter, at(counterColors), { shadow: true });
    this.inst(canopyGeo, this.mats.canopy, at(canopyColors), { shadow: true });
    this.inst(mergeGeometries(postParts, false), this.mats.frame,
      kept.map(st => ({ x: st.x, y: st.y, z: st.z, yaw: st.yaw })));
    this.inst(signGeo, this.mats.neon, at(LIFE.neon.palette));
    this._stallGlow = this.inst(glowGeo, this.mats.glow,
      kept.map(st => ({ x: st.x, y: st.y, z: st.z, yaw: st.yaw })));
    // lantern strings across the street + a row along each stall front
    const bulbs = [];
    const bulbColors = [0xffc978, 0xff8a5a, 0xff5a4a, 0xffe9a0];
    const sMin = Math.min(...kept.map(st => st.s));
    const sMax = Math.max(...kept.map(st => st.s));
    for (let s = sMin; s <= sMax; s += 7) {
      const p = amb.pointAt(e, s);
      const half = e.w / 2 + 1.6;
      for (let i = 0; i <= 8; i++) {
        const t = i / 8, off = -half + t * half * 2;
        bulbs.push({
          x: p.x - p.dz * off, z: p.z + p.dx * off,
          y: this.groundY(p.x, p.z) + 3.9 - Math.sin(t * Math.PI) * 0.55,
          color: bulbColors[(i + Math.round(s)) % bulbColors.length],
        });
      }
    }
    for (const st of kept) {
      const fx = Math.sin(st.yaw), fz = Math.cos(st.yaw);   // toward street
      const sx = fz, sz = -fx;                              // along the stall
      for (let i = -1.5; i <= 1.5; i++) {
        bulbs.push({
          x: st.x + fx * 1.05 + sx * i * 0.8,
          z: st.z + fz * 1.05 + sz * i * 0.8,
          y: st.y + 2.32, color: bulbColors[Math.abs(Math.round(i * 2)) % bulbColors.length],
        });
      }
    }
    const bulbGeo = new THREE.SphereGeometry(0.11, 7, 6);
    this.inst(bulbGeo, this.mats.lantern, bulbs);
    // market name arch at the row entrance
    this.buildMarketArch(site, e, sMin);
    const vendor = kept.map((st, i) => ({
      id: `stall:${site.name}:${i}`,
      x: st.x + st.ox * 1.1, z: st.z + st.oz * 1.1, y: st.y,
      yaw: st.yaw, edge: e, s: st.s, off: (st.off + 1.1) * st.side, dir: st.side,
    }));
    const browse = kept.filter((_, i) => i % 2 === 0).map((st, i) => ({
      id: `browse:${site.name}:${i}`,
      x: st.x - st.ox * 1.45, z: st.z - st.oz * 1.45, y: st.y,
      yaw: Math.atan2(st.ox, st.oz), edge: e, s: st.s,
      off: Math.max(0.4, st.off - 1.45) * st.side, dir: st.side,
    }));
    const mid = amb.pointAt(e, (sMin + sMax) / 2);
    this.marketRow = { x: mid.x, z: mid.z, dx: mid.dx, dz: mid.dz,
      y: this.groundY(mid.x, mid.z), name: site.name };
    return { site, stalls: kept.length, lanterns: bulbs.length, vendor, browse };
  }

  buildMarketArch(site, e, sStart) {
    const amb = this.ambient;
    const p = amb.pointAt(e, clamp(sStart - 2, 2, e.len - 2));
    const yaw = Math.atan2(p.dx, p.dz);
    const gy = this.groundY(p.x, p.z);
    const half = e.w / 2 + 1.7;
    const tex = canvasTexture(640, 160, (g, w, h) => {
      g.fillStyle = '#a01818'; g.fillRect(0, 0, w, h);
      g.strokeStyle = '#ffd83d'; g.lineWidth = 8; g.strokeRect(10, 10, w - 20, h - 20);
      g.fillStyle = '#ffd83d'; g.font = `bold 92px ${FONT}`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(site.name, w / 2, h / 2 + 4);
    });
    const arch = new THREE.Group();
    arch.position.set(p.x, gy, p.z);
    arch.rotation.y = yaw;
    const board = new THREE.Mesh(new THREE.BoxGeometry(half * 2, 1.15, 0.18),
      new THREE.MeshStandardMaterial({
        ...(tex ? { map: tex, emissiveMap: tex } : {}),
        color: tex ? 0xffffff : 0xa01818, emissive: 0xffffff,
        emissiveIntensity: 0.25, roughness: 0.6 }));
    board.position.y = 4.6;
    board.userData.ownTexture = true;
    const poleGeo = mergeGeometries([-half, half].map(px => {
      const g = new THREE.CylinderGeometry(0.09, 0.11, 5.2, 8);
      g.translate(px, 2.6, 0); return g.toNonIndexed();
    }), false);
    const poles = new THREE.Mesh(poleGeo, this.mats.frame);
    poles.castShadow = true;
    arch.add(board, poles);
    this.group.add(arch);
    this._archBoard = board;
  }

  applyNight() {
    const n = this.night;
    const k = 0.42 + n * 1.5;
    this.mats.neon.color.setRGB(k, k, k);
    const ka = 0.72 + n * 1.0;
    this.mats.ad.color.setRGB(ka, ka, ka);
    const kl = 0.5 + n * 1.7;
    this.mats.lantern.color.setRGB(kl, kl, kl);
    this.mats.glow.opacity = n * 0.34;
    this.mats.neonGlow.opacity = n * 0.30;
    this.mats.sign.emissiveIntensity = n * 0.6;
    this.mats.panel.emissiveIntensity = n * 0.38;
    if (this._archBoard) this._archBoard.material.emissiveIntensity = 0.25 + n * 0.75;
    for (const m of [this._stopGlow, this._neonGlow, this._stallGlow])
      if (m) m.visible = n > 0.03;
    this.stats.night = Math.round(n * 100) / 100;
  }

  update(dt, focus, opts = {}) {
    if (!focus) return;
    if (opts.hour !== undefined) this.nightTarget = nightFactorForHour(opts.hour);
    else if (opts.night !== undefined)
      this.nightTarget = typeof opts.night === 'number' ? clamp(opts.night, 0, 1) : opts.night ? 1 : 0;
    if (this.night !== this.nightTarget) {
      const step = clamp(this.nightTarget - this.night, -dt * 0.5, dt * 0.5);
      this.night = clamp(this.night + step, 0, 1);
      this.applyNight();
    }
    // keep wait/vendor/browse roles filled as people finish and walk off
    this.fillT = (this.fillT || 0) - dt;
    if (this.fillT <= 0) {
      this.fillT = 5;
      if (this.ambient && this.ambient.fillLifeRoles &&
          (this.stops.length || this.marketSite))
        this.ambient.fillLifeRoles(focus);
    }
    this.checkT -= dt;
    if (this.checkT <= 0) {
      this.checkT = 0.4;
      const amb = this.ambient;
      const sig = amb && amb.indexAt
        ? `${Math.round(amb.indexAt.x)},${Math.round(amb.indexAt.z)}:${amb.edges.length}` : 'none';
      const moved = !this.centre ||
        Math.hypot(focus.x - this.centre.x, focus.z - this.centre.z) > LIFE.rebuildMove;
      if (moved || sig !== this.edgeSig) {
        this.edgeSig = sig;
        this.rebuild(focus);
      }
    }
    // night-market crowd: more pedestrians, and they stay later
    if (this.ambient) {
      this.ambient.crowdBoost = this.marketSite
        ? (this.night > 0.25 ? LIFE.market.crowdBoost : 1.15) : 1;
      // player waiting at a stop: route the service bus there
      if (this.ambient.playerRidingBus) this.ambient.busTargetStop = null;
      else {
        let near = null, nd = 20;
        for (const stop of this.stops) {
          const d = Math.hypot(stop.x - focus.x, stop.z - focus.z);
          if (d < nd) { nd = d; near = stop; }
        }
        this.ambient.busTargetStop = near;
      }
    }
  }

  prompt(focus, riding) {
    const amb = this.ambient;
    if (!amb) return null;
    const car = amb.busCar();
    if (riding) {
      return car && car.bus && car.bus.state === 'dwell' && car.bus.door > 0.55
        ? '按 E 下公車' : '公車行駛中，下一站停妥後按 E 下車';
    }
    const b = amb.boardableBus(focus);
    if (b) return `按 E 上公車（${b.stop ? b.stop.name : '公車站'}）`;
    return null;
  }
  waitingPrompt(focus) {
    const amb = this.ambient;
    if (!amb || !amb.busTargetStop) return null;
    const car = amb.busCar();
    const name = amb.busTargetStop.name;
    if (!car || car.gone) return `公車站：${name}（等公車）`;
    const d = Math.round(Math.hypot(car.x - focus.x, car.z - focus.z));
    return `公車站：${name}・公車約 ${d} m`;
  }

  dispose() {
    this.clearGroup();
    if (this.group.parent) this.group.parent.remove(this.group);
    for (const m of Object.values(this.mats)) {
      if (m.map) m.map.dispose();
      m.dispose();
    }
  }
}
