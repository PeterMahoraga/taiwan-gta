// Climbing onto walls, ledges and cars (GTA SA style: jump facing it).
// findLedge() looks in front of the walker for something to climb; climbStep()
// moves the walker's capsule over it. Shared by main.js and
// tools/test-climb.mjs, so the test runs the same code as the game.
import { CLIMB as C } from './config/climb.js';

function ray(world, RAPIER, from, dir, len, exclude){
  const r = new RAPIER.Ray(from, dir);
  const h = world.castRayAndGetNormal(r, len, true, undefined, undefined, exclude);
  return h ? { toi: h.timeOfImpact, n: h.normal, collider: h.collider } : null;
}

// pos: capsule centre {x,y,z}; dir: unit facing {x,z}.
// Returns { kind: 'climb'|'vault', top, h, x, z } with x,z,top where the feet
// end up, or null when there is nothing to climb.
export function findLedge(world, RAPIER, collider, pos, dir){
  const feet = pos.y - C.feet, f = { x: dir.x, y: 0, z: dir.z };
  // something in front at knee height
  let wall = null;
  for(const k of [0.3, 0.8]){
    const h = ray(world, RAPIER, { x: pos.x, y: feet + k, z: pos.z }, f, C.reach + C.radius, collider);
    if(h && Math.abs(h.n.y) < 0.6 && (!wall || h.toi < wall.toi)) wall = h;
  }
  if(!wall) return null;
  const d = wall.toi;
  // the top: look down just past the face
  const down = (s, from = feet + C.maxH + 0.4, len = C.maxH + 0.4 + C.vaultDrop) => {
    const x = pos.x + dir.x * s, z = pos.z + dir.z * s;
    const h = ray(world, RAPIER, { x, y: from, z }, { x: 0, y: -1, z: 0 }, len, collider);
    return h ? { x, z, y: from - h.toi, n: h.n } : { x, z, y: -Infinity, n: { y: 0 } };
  };
  // nothing over the route: above the top and along the way in at that height
  const clear = (top, s) => {
    for(const k of [0.25, 1.0, C.headroom - 0.1]){
      if(ray(world, RAPIER, { x: pos.x, y: top + k, z: pos.z }, f, s, collider)) return false;
    }
    const x = pos.x + dir.x * s, z = pos.z + dir.z * s;
    return !ray(world, RAPIER, { x, y: top + 0.05, z }, { x: 0, y: 1, z: 0 }, C.headroom, collider);
  };
  const t = down(d + C.inset), t2 = down(d + C.inset + C.radius);
  const h = t.y - feet;
  if(h >= C.minH && h <= C.maxH && t.n.y >= C.flatTop && Math.abs(t2.y - t.y) < 0.3 && clear(t.y, d + C.inset + C.radius))
    return { kind: 'climb', top: t.y, h, x: t.x, z: t.z, wall: d };
  // a thin wall: vault over it onto the ground on the far side
  const w = down(d + 0.12);
  const wh = w.y - feet;
  if(wh >= C.minH && wh <= C.vaultMaxH){
    const land = down(d + C.vaultLand, w.y + 0.3, w.y + 0.3 - feet + C.vaultDrop);
    if(Math.abs(land.y - feet) <= C.vaultDrop && land.n.y >= C.flatTop && clear(w.y, d + C.vaultLand))
      return { kind: 'vault', top: land.y, h: wh, over: w.y, x: land.x, z: land.z, wall: d };
  }
  return null;
}

// Start a climb from capsule centre pos, facing dir {x,z}.
// Three parts: reach (step against the wall, hands up to the edge, jumping
// up to hang from it when it is high), pull (body up until the feet clear
// the edge, still against the wall) and over (onto the top, or down the far
// side for a vault).
export function startClimb(ledge, pos, dir){
  const feet = pos.y - C.feet;
  const top = ledge.kind === 'vault' ? ledge.over : ledge.top;
  const d = ledge.wall ?? C.radius + 0.5;
  const hugS = Math.max(0, d - C.radius - C.hug);
  const hangY = Math.max(feet, top - C.hang) + C.feet;
  const reach = C.reachTime + C.reachPerM * (hangY - pos.y);
  const pull = C.pullTime + C.pullPerM * (top + C.feet - hangY);
  return { ledge, t: 0, reach, pull, over: C.overTime, from: { ...pos },
    hug: { x: pos.x + dir.x * hugS, y: hangY, z: pos.z + dir.z * hugS },
    peak: top + C.feet + 0.06 };
}

const ease = s => s * s * (3 - 2 * s);
// Advance; returns { pos, done, k, phase, p }: k is 0..1 through the whole
// move, phase is 'reach' | 'pull' | 'over' and p is 0..1 through that phase.
export function climbStep(c, dt){
  c.t += dt;
  const L = c.ledge, end = { x: L.x, y: L.top + C.feet, z: L.z };
  const T = c.reach + c.pull + c.over, k = Math.min(1, c.t / T);
  let pos, phase, p;
  if(c.t < c.reach){
    phase = 'reach'; p = c.t / c.reach; const e = ease(p);
    pos = { x: c.from.x + (c.hug.x - c.from.x) * e, y: c.from.y + (c.hug.y - c.from.y) * e, z: c.from.z + (c.hug.z - c.from.z) * e };
  } else if(c.t < c.reach + c.pull){
    phase = 'pull'; p = (c.t - c.reach) / c.pull; const e = ease(p);
    pos = { x: c.hug.x, y: c.hug.y + (c.peak - c.hug.y) * e, z: c.hug.z };
  } else {
    phase = 'over'; p = Math.min(1, (c.t - c.reach - c.pull) / c.over); const e = ease(p);
    const y = L.kind === 'vault' ? c.peak + (end.y - c.peak) * e * e : c.peak + (end.y - c.peak) * e;
    pos = { x: c.hug.x + (end.x - c.hug.x) * e, y, z: c.hug.z + (end.z - c.hug.z) * e };
  }
  return { pos, done: c.t >= T, k, phase, p, up: phase !== 'over' };
}
