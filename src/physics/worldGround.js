// Physics ground that follows the player, plus a guard that puts a vehicle
// back when it falls out of the world.
//
// Before this, the ground collider was one fixed 2.4 km box around NTUT
// (±1200 m), while the drawn concrete reaches further. Driving past 1.2 km
// (for example west to 台北車站) dropped the car through the drawn ground;
// the chase camera's "stay above y=0.55" clamp then left the camera lying on
// the paving, looking down at tiles.
//
// The map is flat (y = 0) everywhere, so one box that moves with the player
// is enough. It moves in whole snap steps (30 m) so the drawn concrete, whose
// texture repeats every 3 m, moves with it without visibly sliding.
export const GROUND = { half: 2000, snap: 30, thickness: 0.5, friction: 1 };

export function createFollowGround(RAPIER, world, opts = {}) {
  const g = { ...GROUND, ...opts };
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -g.thickness, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(g.half, g.thickness, g.half).setFriction(g.friction), body);
  let cx = 0, cz = 0;
  return {
    body,
    // call before world.step(); mesh (optional) is the drawn base ground
    follow(x, z, mesh) {
      const nx = Math.round(x / g.snap) * g.snap, nz = Math.round(z / g.snap) * g.snap;
      if (nx !== cx || nz !== cz) {
        cx = nx; cz = nz;
        body.setTranslation({ x: cx, y: -g.thickness, z: cz }, false);
      }
      if (mesh) { mesh.position.x = cx; mesh.position.z = cz; }
    },
    get center() { return { x: cx, z: cz }; },
  };
}

// Remembers the last pose where the body was resting on something (not
// falling) and puts it back there if it drops below fallY.
export class FallGuard {
  // groundAt(x,z): ground height there (0 on the flat city); fallY and the
  // 80 m "resting" ceiling are measured from it
  constructor({ fallY = -8, every = 0.5, groundAt = null } = {}) { this.fallY = fallY; this.every = every; this.groundAt = groundAt; this.poses = new Map(); }
  // returns true when the body was put back this frame
  update(body, dt, onRestore) {
    if (!body) return false;
    const t = body.translation(), lv = body.linvel(), q = body.rotation();
    let s = this.poses.get(body);
    if (!s) { s = { x: t.x, y: Math.max(t.y, (this.groundAt ? this.groundAt(t.x, t.z) : 0) + 0.5), z: t.z, yaw: yawOf(q), t: 0 }; this.poses.set(body, s); }
    s.t += dt;
    const g = this.groundAt ? this.groundAt(t.x, t.z) : 0;
    const upright = 1 - 2 * (q.x * q.x + q.z * q.z) > 0.7;
    if (s.t >= this.every && t.y > g - 1 && t.y < g + 80 && Math.abs(lv.y) < 2 && upright) {
      s.t = 0; s.x = t.x; s.y = t.y; s.z = t.z; s.yaw = yawOf(q);
    }
    if (t.y >= g + this.fallY) return false;
    body.setTranslation({ x: s.x, y: s.y + 1.2, z: s.z }, true);
    body.setRotation({ x: 0, y: Math.sin(s.yaw / 2), z: 0, w: Math.cos(s.yaw / 2) }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true); body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    if (onRestore) onRestore(s);
    return true;
  }
}
function yawOf(q) {
  // heading of the body's +z axis on the ground plane
  const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  return Math.atan2(fx, fz);
}
