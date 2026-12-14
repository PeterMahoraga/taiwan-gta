// The airport on the minimap and the M map: grass field, runway, aprons,
// taxiways, buildings, the airliners and the player's aircraft.
// info = Airport.mapInfo(); P(x, z) -> [X, Y] screen; px = screen px per metre.
export function drawAirport(g, info, P, px, opt = {}){
  if(!info) return;
  const poly = (pts, fill, stroke, lw) => {
    g.beginPath(); pts.forEach((p, i) => { const [X, Y] = P(p[0], p[1]); i ? g.lineTo(X, Y) : g.moveTo(X, Y); });
    g.closePath(); if(fill){ g.fillStyle = fill; g.fill(); } if(stroke){ g.strokeStyle = stroke; g.lineWidth = lw; g.stroke(); }
  };
  const line = (pts, color, w) => {
    g.strokeStyle = color; g.lineWidth = w; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); pts.forEach((p, i) => { const [X, Y] = P(p[0], p[1]); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
  };
  poly(info.field, '#3d5a3a');
  for(const t of info.taxi) line(t, '#6c7175', Math.max(1.5, 23 * px));
  for(const a of info.aprons) poly(a, '#6c7175');
  poly(info.runway, '#4a4e52', '#e8e4d8', Math.max(1, 2 * px));
  if(px > 0.08){ const [a, b, c, d] = info.runway; line([[(a[0] + d[0]) / 2, (a[1] + d[1]) / 2], [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2]], '#f2f2f2', Math.max(1, 1.5 * px)); }
  for(const b of info.buildings) poly(b, '#a7a39a', '#222', 1);
  if(opt.label !== false && px < 1.2){
    const [X, Y] = P(info.label[0], info.label[1]);
    g.font = 'bold 13px sans-serif'; g.textAlign = 'center'; g.fillStyle = '#f2f2f2'; g.strokeStyle = '#000'; g.lineWidth = 3;
    if(opt.upright){ g.save(); g.translate(X, Y); g.rotate(-opt.upright); g.strokeText(info.name, 0, 0); g.fillText(info.name, 0, 0); g.restore(); }
    else { g.strokeText(info.name, X, Y); g.fillText(info.name, X, Y); }
  }
  // airliners: small white planes pointing where they fly
  for(const m of opt.airliners || []){
    const [X, Y] = P(m.x, m.z); g.save(); g.translate(X, Y); g.rotate(-m.yaw + Math.PI);
    g.fillStyle = m.air ? '#ffffff' : '#d8d8d8'; g.strokeStyle = '#000'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, -7); g.lineTo(2, -2); g.lineTo(8, 1); g.lineTo(8, 3); g.lineTo(2, 2); g.lineTo(1.5, 6); g.lineTo(4, 8);
    g.lineTo(-4, 8); g.lineTo(-1.5, 6); g.lineTo(-2, 2); g.lineTo(-8, 3); g.lineTo(-8, 1); g.lineTo(-2, -2); g.closePath(); g.fill(); g.stroke();
    g.restore();
  }
  // the player's aircraft that stand waiting: a coloured disc with H or a jet mark
  for(const a of opt.aircraft || []){
    const [X, Y] = P(a.x, a.z);
    g.fillStyle = a.kind === 'heli' ? '#2f7fd0' : '#5d6b5a'; g.strokeStyle = '#fff'; g.lineWidth = 2;
    g.beginPath(); g.arc(X, Y, 9, 0, 7); g.fill(); g.stroke();
    g.fillStyle = '#fff'; g.font = 'bold 11px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    if(opt.upright){ g.save(); g.translate(X, Y); g.rotate(-opt.upright); g.fillText(a.kind === 'heli' ? 'H' : '✈', 0, 0.5); g.restore(); }
    else g.fillText(a.kind === 'heli' ? 'H' : '✈', X, Y + 0.5);
    g.textBaseline = 'alphabetic';
  }
}
