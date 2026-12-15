// Full-screen map (M key), spec section 15: "按 M 開全台灣地圖，可設導航點".
// Draws the OSM street network, rail lines (underground dashed), water and
// parks from data/network.json, the landmarks of the whole island at their
// real coordinates, the player and the waypoint. Wheel zooms (down to the
// whole island), drag pans, click sets the waypoint, click on it clears it.
// The game is paused while the map is open (main.js).
//
// The whole island (setIsland, src/ui/islandMap.js): relief and land cover,
// main roads, rail and place names everywhere; zoomed in, every road of the
// 1 km tiles in view. Taipei's own street data is drawn over it.
//
// MRT (setMetro): the tracks the game's trains run on, in each line's
// colour, the stations and, zoomed in, the numbered exits.
import { drawAirport } from './airportMap.js';
import { relief, drawIslandMap } from './islandMap.js';
const COLORS = {
  sea: '#1d3a4f', land: '#2e3236', dataArea: '#34383c', green: '#36503a', water: '#3f7ea6',
  road: '#9ea3a7', main: '#e8e4d8', bridge: '#b9ab84', walk: '#4c5156', subway: '#e0503c', rail: '#d8d8d8',
  route: '#c84cff', you: '#ffffff', waypoint: '#c84cff', text: '#f2f2f2',
};

export class BigMap {
  constructor({ getNetwork, landmarks, project, area }) {
    this.area = area; this.getNetwork = getNetwork; this.landmarks = landmarks; this.project = project;
    this.open = false; this.scale = 0.45; this.cx = 0; this.cz = 0;
    this.waypoint = null; this.route = null; this.metro = null;
    const cv = document.createElement('canvas');
    cv.id = 'bigmap';
    Object.assign(cv.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh', display: 'none',
      zIndex: '50', cursor: 'crosshair', background: COLORS.sea });
    document.body.appendChild(cv);
    this.cv = cv;
    let down = null;
    cv.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, cx: this.cx, cz: this.cz, moved: false }; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', e => {
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) down.moved = true;
      this.cx = down.cx - dx / this.scale; this.cz = down.cz - dy / this.scale;
    });
    cv.addEventListener('pointerup', e => {
      if (down && !down.moved) this.clickAt(e.clientX, e.clientY);
      down = null;
    });
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      const [wx, wz] = this.toWorld(e.clientX, e.clientY);
      this.scale = Math.min(6, Math.max(0.0015, this.scale * Math.exp(-e.deltaY * 0.0015)));
      // keep the point under the cursor in place
      const [sx, sy] = this.toScreen(wx, wz);
      this.cx += (sx - e.clientX) / this.scale; this.cz += (sy - e.clientY) / this.scale;
    }, { passive: false });
  }
  // info: { lines: {code: {name, color}}, tracks: [{line, pts}], stations: [{name, c, lines}], exits: [{ref, c}] }
  setMetro(info) { this.metro = info; }
  // the island's MRT and light rail lines (src/mrt.js): line paths, one dot per station
  setMrt(lines) {
    const o = { x: 0, z: 0 }, seen = new Map();
    this.mrt = lines.map(L => {
      const pts = [];
      for (let i = 0; i < L.n; i += 4) pts.push(L.x[i], L.z[i]);
      pts.push(L.x[L.n - 1], L.z[L.n - 1]);
      let bb = [1e9, -1e9, 1e9, -1e9];
      for (let i = 0; i < pts.length; i += 2) bb = [Math.min(bb[0], pts[i]), Math.max(bb[1], pts[i]), Math.min(bb[2], pts[i + 1]), Math.max(bb[3], pts[i + 1])];
      const stations = L.stations.map(st => {
        L.at(st.s, 0, o);
        const key = st.name, prev = seen.get(key), here = { x: o.x, z: o.z, name: st.name, label: true };
        if (prev && Math.hypot(prev.x - o.x, prev.z - o.z) < 400) here.label = false; else seen.set(key, here);
        return here;
      });
      return { name: L.name, color: '#' + L.color.toString(16).padStart(6, '0'), pts, bb, stations, light: L.light };
    });
  }
  drawMrt(g, s, x0, z0, x1, z1) {
    if (!this.mrt) return;
    g.lineCap = 'round'; g.lineJoin = 'round';
    const vis = L => L.bb[1] >= x0 && L.bb[0] <= x1 && L.bb[3] >= z0 && L.bb[2] <= z1;
    for (const pass of [0, 1]) for (const L of this.mrt) {
      if (!vis(L)) continue;
      g.strokeStyle = pass ? L.color : '#15181b';
      g.lineWidth = pass ? Math.max(2, 5 * s) : Math.max(4, 9 * s);
      g.beginPath();
      for (let i = 0; i < L.pts.length; i += 2) { const [X, Y] = this.toScreen(L.pts[i], L.pts[i + 1]); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }
      g.stroke();
    }
    if (s < 0.012) return;
    const r = Math.max(2.5, Math.min(7, 10 * s));
    g.font = 'bold 12px sans-serif'; g.textAlign = 'left';
    for (const L of this.mrt) {
      if (!vis(L)) continue;
      for (const st of L.stations) {
        const [X, Y] = this.toScreen(st.x, st.z);
        if (X < -20 || Y < -20 || X > this.W + 20 || Y > this.H + 20) continue;
        g.fillStyle = '#ffffff'; g.strokeStyle = L.color; g.lineWidth = 2;
        g.beginPath(); g.arc(X, Y, r, 0, 7); g.fill(); g.stroke();
        if (st.label && s > 0.05) {
          g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.strokeText(st.name, X + r + 4, Y + 4);
          g.fillStyle = '#ffffff'; g.fillText(st.name, X + r + 4, Y + 4);
        }
      }
    }
  }
  // airport: info = Airport.mapInfo(); live() -> { airliners, aircraft } for the markers
  setAirport(info, live) { this.airport = info; this.airportLive = live; }
  // economy markers: points() -> [{x,z,kind,label,color,icon}] (spray shops,
  // mission objective, nearby pickups), drawn live each frame
  setEconomy(points) { this.economyPoints = points; }
  setIsland(data) { this.island = data; this.relief = relief(data); this.layerKey = ''; data.onMapTile = () => { this.layerKey = ''; }; }
  // island layer cached in its own canvas until the view changes
  drawIsland(g, W, H, dpr) {
    const D = this.island, s = this.scale;
    const key = [this.cx, this.cz, s, W, H, dpr, D.tiles.size].join(',');
    if (!this.layer) this.layer = document.createElement('canvas');
    const L = this.layer;
    if (key !== this.layerKey) {
      this.layerKey = key;
      L.width = Math.round(W * dpr); L.height = Math.round(H * dpr);
      const lg = L.getContext('2d'); lg.setTransform(dpr, 0, 0, dpr, 0, 0);
      const R = this.relief, [rx, ry] = this.toScreen(R.minX, R.minZ);
      lg.imageSmoothingEnabled = true;
      lg.drawImage(R.canvas, rx, ry, R.canvas.width * R.cell * s, R.canvas.height * R.cell * s);
      const [x0, z0] = this.toWorld(0, 0), [x1, z1] = this.toWorld(W, H);
      drawIslandMap(lg, D, (x, z) => this.toScreen(x, z), s, [x0, z0, x1, z1], { W, H, request: (tx, tz) => D.requestForMap(tx, tz) });
    }
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(L, 0, 0); g.restore();
  }
  drawMetro(g, s) {
    const M = this.metro; if (!M) return;
    const hex = c => '#' + c.toString(16).padStart(6, '0');
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const pass of [0, 1]) for (const t of M.tracks) {
      g.strokeStyle = pass ? hex(M.lines[t.line].color) : '#15181b';
      g.lineWidth = Math.max(pass ? 3 : 5.5, (pass ? 7 : 11) * s);
      g.beginPath(); t.pts.forEach(([x, z], i) => { const [X, Y] = this.toScreen(x, z); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
    }
    if (s > 0.9) {
      g.font = 'bold 10px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      for (const e of M.exits) {
        const [X, Y] = this.toScreen(e.c[0], e.c[1]);
        g.fillStyle = '#1b6e3a'; g.strokeStyle = '#fff'; g.lineWidth = 1.5;
        g.beginPath(); g.rect(X - 8, Y - 8, 16, 16); g.fill(); g.stroke();
        g.fillStyle = '#fff'; g.fillText(e.ref || '', X, Y + 0.5);
      }
      g.textBaseline = 'alphabetic';
    }
    const r = Math.max(6, 16 * s);
    for (const st of M.stations) {
      const [X, Y] = this.toScreen(st.c[0], st.c[1]);
      g.fillStyle = '#ffffff'; g.beginPath(); g.arc(X, Y, r, 0, 7); g.fill();
      st.lines.forEach((l, i) => {
        g.strokeStyle = hex(M.lines[l].color); g.lineWidth = Math.max(2.5, 4 * s);
        g.beginPath(); g.arc(X, Y, r + (i + 0.5) * g.lineWidth, 0, 7); g.stroke();
      });
      if (s > 0.08) {
        g.font = 'bold 13px sans-serif'; g.textAlign = 'left';
        g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.strokeText(`捷運${st.name}站`, X + r + 8, Y + 4);
        g.fillStyle = '#ffffff'; g.fillText(`捷運${st.name}站`, X + r + 8, Y + 4);
      }
    }
  }
  toScreen(x, z) { return [(x - this.cx) * this.scale + this.W / 2, (z - this.cz) * this.scale + this.H / 2]; }
  toWorld(sx, sy) { return [(sx - this.W / 2) / this.scale + this.cx, (sy - this.H / 2) / this.scale + this.cz]; }
  toggle(px, pz) {
    this.open = !this.open;
    this.cv.style.display = this.open ? 'block' : 'none';
    if (this.open) { this.cx = px; this.cz = pz; }
    return this.open;
  }
  clickAt(sx, sy) {
    if (this.waypoint) {
      const [wx, wy] = this.toScreen(this.waypoint.x, this.waypoint.z);
      if (Math.hypot(wx - sx, wy - sy) < 14) { this.waypoint = null; this.route = null; return; }
    }
    const [x, z] = this.toWorld(sx, sy);
    this.waypoint = { x, z }; this.route = null; this.routeAt = null;
  }
  draw(player, yaw) {
    const cv = this.cv, dpr = Math.min(devicePixelRatio || 1, 2);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    this.W = W; this.H = H;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = COLORS.sea; g.fillRect(0, 0, W, H);
    if (this.island) this.drawIsland(g, W, H, dpr);
    const net = this.getNetwork(), s = this.scale;
    const [x0, z0] = this.toWorld(0, 0), [x1, z1] = this.toWorld(W, H);
    const poly = (flat, close) => {
      g.beginPath();
      for (let i = 0; i < flat.length; i += 2) { const [X, Y] = this.toScreen(flat[i], flat[i + 1]); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }
      if (close) g.closePath();
    };
    if (net) {
      const b = this.area || net.bounds;   // only where the street data is; outside it the island map shows
      const [ax, ay] = this.toScreen(b.minX, b.minZ), [bx, by] = this.toScreen(b.maxX, b.maxZ);
      g.fillStyle = COLORS.dataArea; g.fillRect(ax, ay, bx - ax, by - ay);
      const m = net.data.map || {};
      g.fillStyle = COLORS.green; for (const p of m.green || []) { poly(p, true); g.fill(); }
      g.fillStyle = COLORS.water; for (const p of m.water || []) { poly(p, true); g.fill(); }
      g.strokeStyle = COLORS.water; g.lineWidth = Math.max(1.5, 6 * s); for (const p of m.rivers || []) { poly(p, false); g.stroke(); }
      g.lineCap = 'round'; g.lineJoin = 'round';
      const visible = r => {
        if (!r.bb) { let a = 1e9, c = -1e9, d = 1e9, e = -1e9; for (const [x, z] of r.pts) { a = Math.min(a, x); c = Math.max(c, x); d = Math.min(d, z); e = Math.max(e, z); } r.bb = [a, c, d, e]; }
        return r.bb[1] >= x0 && r.bb[0] <= x1 && r.bb[3] >= z0 && r.bb[2] <= z1;
      };
      const line = r => { g.beginPath(); r.pts.forEach(([x, z], i) => { const [X, Y] = this.toScreen(x, z); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke(); };
      if (s > 0.25) { g.strokeStyle = COLORS.walk; g.lineWidth = Math.max(1, 1.5 * s); for (const r of net.roads) if (!r.drivable && visible(r)) line(r); }
      for (const pass of [0, 1, 2]) for (const r of net.roads) {
        if (!r.drivable || (pass === 0) !== (!r.main && !r.bridge) || (pass === 2) !== r.bridge || !visible(r)) continue;
        g.strokeStyle = r.bridge ? COLORS.bridge : r.main ? COLORS.main : COLORS.road;
        g.lineWidth = Math.max(r.main ? 1.6 : 0.8, r.w * s); line(r);
      }
      for (const r of net.data.rails || []) {
        g.strokeStyle = r.t === 'subway' ? COLORS.subway : COLORS.rail; g.lineWidth = Math.max(1.5, 3 * s);
        g.setLineDash(r.u ? [6, 5] : []); poly(r.p, false); g.stroke();
      }
      g.setLineDash([]);
      if (s > 0.7) {
        g.font = '12px sans-serif'; g.fillStyle = COLORS.text; g.textAlign = 'center';
        const done = new Set();
        for (const r of net.roads) {
          if (!r.main || !r.name || done.has(r.name) || r.pts.length < 2 || !visible(r)) continue;
          const p = r.pts[Math.floor(r.pts.length / 2)], [X, Y] = this.toScreen(p[0], p[1]);
          if (X < 0 || Y < 0 || X > W || Y > H) continue;
          done.add(r.name); g.fillText(r.name, X, Y - 4);
        }
      }
      if (s < 0.25 && !this.island) {
        g.font = '12px sans-serif'; g.fillStyle = '#c9c9c9'; g.textAlign = 'center';
        g.fillText('目前只有這一塊有街道資料', (ax + bx) / 2, by + 16);
      }
    }
    this.drawMrt(g, s, x0, z0, x1, z1);
    this.drawMetro(g, s);
    if (this.airport) drawAirport(g, this.airport, (x, z) => this.toScreen(x, z), s, this.airportLive ? this.airportLive() : {});
    // route
    if (this.route) {
      g.strokeStyle = COLORS.route; g.lineWidth = Math.max(3, 4 * s); g.globalAlpha = 0.9;
      g.beginPath(); this.route.path.forEach(([x, z], i) => { const [X, Y] = this.toScreen(x, z); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
      g.globalAlpha = 1;
    }
    // landmarks (real coordinates, whole island)
    g.font = 'bold 13px sans-serif'; g.textAlign = 'left';
    for (const [name, lat, lon] of this.landmarks) {
      const [x, z] = this.project(lat, lon), [X, Y] = this.toScreen(x, z);
      if (X < -40 || Y < -20 || X > W + 40 || Y > H + 20) continue;
      g.fillStyle = '#ffd83d'; g.beginPath(); g.arc(X, Y, 5, 0, 7); g.fill();
      g.fillStyle = COLORS.text; g.fillText(name, X + 8, Y + 4);
    }
    // economy markers (Pay 'n' Spray, mission target, pickups)
    if (this.economyPoints) {
      g.font = 'bold 12px sans-serif'; g.textAlign = 'left';
      for (const p of this.economyPoints()) {
        const [X, Y] = this.toScreen(p.x, p.z);
        if (X < -60 || Y < -30 || X > W + 60 || Y > H + 30) continue;
        const col = typeof p.color === 'number' ? '#' + p.color.toString(16).padStart(6, '0') : (p.color || '#ffd83d');
        g.fillStyle = col; g.strokeStyle = '#000'; g.lineWidth = 1.5;
        g.beginPath(); g.arc(X, Y, p.kind === 'spray' ? 8 : 6, 0, 7); g.fill(); g.stroke();
        if (p.icon) { g.fillStyle = '#000'; g.textAlign = 'center'; g.fillText(p.icon, X, Y + 4); g.textAlign = 'left'; }
        if (p.label && (p.kind === 'spray' || p.kind === 'objective')) {
          g.fillStyle = COLORS.text; g.fillText(p.label, X + 11, Y + 4);
        }
      }
    }
    // waypoint
    if (this.waypoint) {
      const [X, Y] = this.toScreen(this.waypoint.x, this.waypoint.z);
      g.fillStyle = COLORS.waypoint; g.strokeStyle = '#fff'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(X, Y); g.lineTo(X - 9, Y - 20); g.lineTo(X + 9, Y - 20); g.closePath(); g.fill(); g.stroke();
    }
    // player arrow
    const [PX, PY] = this.toScreen(player.x, player.z);
    g.save(); g.translate(PX, PY); g.rotate(-yaw);
    g.fillStyle = COLORS.you; g.strokeStyle = '#000'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(0, 12); g.lineTo(-8, -9); g.lineTo(0, -4); g.lineTo(8, -9); g.closePath(); g.fill(); g.stroke();
    g.restore();
    // legend, scale bar
    const legendH = (this.metro ? 162 : 118) + (this.airport ? 22 : 0) + (this.island ? 22 : 0) + (this.mrt ? 22 : 0) + (this.economyPoints ? 22 : 0);
    g.textAlign = 'left'; g.font = '14px sans-serif'; g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillRect(12, 12, 440, legendH);
    g.fillStyle = COLORS.text;
    g.fillText('地圖（M 或 Esc 關閉，遊戲暫停中）', 22, 34);
    g.fillText('滾輪縮放、拖曳移動、點一下設導航點', 22, 56);
    g.fillText('再點導航點取消；紫線是 GPS 路線', 22, 78);
    const dist = this.waypoint ? (this.route ? this.route.metres : Math.hypot(this.waypoint.x - player.x, this.waypoint.z - player.z)) : null;
    g.fillText(dist === null ? '還沒設導航點' : `導航點距離 ${dist >= 1000 ? (dist / 1000).toFixed(1) + ' km' : Math.round(dist) + ' m'}${this.route ? '（沿道路）' : '（直線）'}`, 22, 100);
    let ly = 122;
    if (this.metro) {
      const hex = c => '#' + c.toString(16).padStart(6, '0');
      let lx = 22;
      for (const [code, L] of Object.entries(this.metro.lines)) {
        if (!this.metro.tracks.some(t => t.line === code)) continue;
        g.fillStyle = hex(L.color); g.fillRect(lx, ly - 9, 22, 6);
        g.fillStyle = COLORS.text; g.fillText(L.name, lx + 28, ly); lx += 28 + g.measureText(L.name).width + 16;
      }
      g.fillText('捷運：彩色線可搭乘，在月台按 E 上車', 22, ly + 22);
      ly += 44;
    }
    if (this.mrt) { g.fillText(`捷運與輕軌 ${this.mrt.length} 條線：車站入口搭電扶梯進站，月台候車按 E 上車`, 22, ly); ly += 22; }
    if (this.airport) { g.fillText('藍圈 H 直升機、綠圈 ✈ 戰鬥機、停機坪上的民航機：走近按 E 駕駛', 22, ly); ly += 22; }
    if (this.island) { g.fillText('設好導航點後按 F：快速移動過去', 22, ly); ly += 22; }
    if (this.economyPoints) { g.fillText('噴漆廠消星修車；計程車/救護/消防/警車按 V 任務賺錢', 22, ly); ly += 22; }
    g.fillStyle = COLORS.text; g.fillText('© OpenStreetMap contributors', 22, ly);
    const nice = [1, 2, 5]; let len = 1;
    for (let e = 0; e < 7; e++) for (const n of nice) { const L = n * 10 ** e; if (L * s <= 160) len = L; }
    g.fillStyle = '#fff'; g.fillRect(W - 30 - len * s, H - 30, len * s, 4);
    g.textAlign = 'right'; g.fillText(len >= 1000 ? len / 1000 + ' km' : len + ' m', W - 30, H - 38);
  }
}
