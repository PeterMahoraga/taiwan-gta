// Water is polygon data only (OSM water polygons / river centrelines),
// never a global plane: land points outside every polygon have depth 0,
// so the city can never be flooded by a fixed-height water plane.
// Each body: {polygon:[[x,z],...], surfaceY} or {polyline, width, surfaceY}.
export function pointInPolygon(x, z, poly){
  let inside = false;
  for(let i = 0, j = poly.length - 1; i < poly.length; j = i++){
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if(((zi > z) !== (zj > z)) && x < (xj - xi) * (z - zi) / (zj - zi) + xi)
      inside = !inside;
  }
  return inside;
}
function distToSegment(x, z, a, b){
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len2));
  return Math.hypot(x - (a[0] + dx * t), z - (a[1] + dz * t));
}
export function inWaterBody(x, z, body){
  if(body.polygon && body.polygon.length >= 3)
    return pointInPolygon(x, z, body.polygon);
  if(body.polyline && body.polyline.length >= 2){
    const half = (body.width ?? 6) / 2;
    for(let i = 1; i < body.polyline.length; i++)
      if(distToSegment(x, z, body.polyline[i - 1], body.polyline[i]) <= half)
        return true;
  }
  return false;
}
// Depth at a point given the terrain surface height there. 0 on land.
export function waterDepthAt(x, z, groundY, bodies){
  let depth = 0;
  for(const b of bodies || []){
    if(inWaterBody(x, z, b))
      depth = Math.max(depth, (b.surfaceY ?? 0.05) - groundY);
  }
  return Math.max(0, depth);
}
export const surfaceTypeAt = (x, z, groundY, bodies, onRoad) =>
  waterDepthAt(x, z, groundY, bodies) > 0 ? 'water' : onRoad ? 'road' : 'grass/sidewalk';
