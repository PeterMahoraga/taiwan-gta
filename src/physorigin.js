// Floating origin for the physics world.
// Rapier stores positions as 32-bit floats: 300 km from the projection origin
// (Kaohsiung) one step is about 3 cm, enough to make wheels and feet jitter.
// Game code keeps using island coordinates (metres from NTUT); this module
// wraps the Rapier calls that take or return positions so the physics world
// itself works around `origin`, which follows the player in whole kilometres.
// Directions, velocities, impulses and times of impact need no change.
const O = { x: 0, y: 0, z: 0 };
export const physicsOrigin = () => O;
let installed = false, RAPIER = null, WORLD = null;
const sub = v => ({ x: v.x - O.x, y: v.y - O.y, z: v.z - O.z });
const add = v => ({ x: v.x + O.x, y: v.y + O.y, z: v.z + O.z });
const zero = () => O.x === 0 && O.y === 0 && O.z === 0;

export function installPhysicsOrigin(R, world){
  if (installed) return; installed = true; RAPIER = R; WORLD = world;
  const RB = R.RigidBody.prototype, CO = R.Collider.prototype, W = R.World.prototype;
  const raw = {
    rbT: RB.translation, rbSetT: RB.setTranslation, rbNextT: RB.nextTranslation, rbKin: RB.setNextKinematicTranslation,
    rbImp: RB.applyImpulseAtPoint, rbForce: RB.addForceAtPoint, coT: CO.translation, coSetT: CO.setTranslation,
    create: W.createRigidBody, createCo: W.createCollider,
    castRay: W.castRay, castRayN: W.castRayAndGetNormal, rays: W.intersectionsWithRay,
    shape: W.intersectionWithShape, shapes: W.intersectionsWithShape, proj: W.projectPoint, castShape: W.castShape,
  };
  RB.translation = function(){ return add(raw.rbT.call(this)); };
  RB.setTranslation = function(v, w){ return raw.rbSetT.call(this, sub(v), w); };
  if (raw.rbNextT) RB.nextTranslation = function(){ return add(raw.rbNextT.call(this)); };
  RB.setNextKinematicTranslation = function(v){ return raw.rbKin.call(this, sub(v)); };
  RB.applyImpulseAtPoint = function(i, p, w){ return raw.rbImp.call(this, i, sub(p), w); };
  if (raw.rbForce) RB.addForceAtPoint = function(f, p, w){ return raw.rbForce.call(this, f, sub(p), w); };
  CO.translation = function(){ return add(raw.coT.call(this)); };
  CO.setTranslation = function(v){ return raw.coSetT.call(this, sub(v)); };
  // a body description holds its position until the body is made
  W.createRigidBody = function(desc){
    const t = desc.translation; desc.translation = sub(t);
    try { return raw.create.call(this, desc); } finally { desc.translation = t; }
  };
  // a collider without a parent body is placed in the world; with a parent
  // its translation is relative to that body and stays as it is
  W.createCollider = function(desc, parent){
    if (parent) return raw.createCo.call(this, desc, parent);
    const t = desc.translation; desc.translation = sub(t);
    try { return raw.createCo.call(this, desc); } finally { desc.translation = t; }
  };
  const withRay = (fn) => function(ray, ...a){
    if (zero()) return fn.call(this, ray, ...a);
    const o = ray.origin; ray.origin = sub(o);
    try { return fn.call(this, ray, ...a); } finally { ray.origin = o; }
  };
  W.castRay = withRay(raw.castRay);
  W.castRayAndGetNormal = withRay(raw.castRayAndGetNormal || raw.castRayN);
  if (raw.rays) W.intersectionsWithRay = withRay(raw.rays);
  if (raw.shape) W.intersectionWithShape = function(p, ...a){ return raw.shape.call(this, sub(p), ...a); };
  if (raw.shapes) W.intersectionsWithShape = function(p, ...a){ return raw.shapes.call(this, sub(p), ...a); };
  if (raw.castShape) W.castShape = function(p, ...a){ return raw.castShape.call(this, sub(p), ...a); };
  if (raw.proj) W.projectPoint = function(p, ...a){ const r = raw.proj.call(this, sub(p), ...a); if (r && r.point) r.point = add(r.point); return r; };
  installPhysicsOrigin.raw = raw;
}

// Move the physics origin so that (x, z) is near it. Every body, and every
// collider without a body, moves by the same amount in physics space, so
// nothing changes for the game. Returns true when it moved.
export function updatePhysicsOrigin(x, z, step = 1024, keep = 2048){
  if (!installed) return false;
  if (Math.abs(x - O.x) < keep && Math.abs(z - O.z) < keep) return false;
  const nx = Math.round(x / step) * step, nz = Math.round(z / step) * step;
  const dx = nx - O.x, dz = nz - O.z; if (!dx && !dz) return false;
  const raw = installPhysicsOrigin.raw, R = RAPIER, w = WORLD;
  w.forEachRigidBody(b => {
    const t = raw.rbT.call(b);
    raw.rbSetT.call(b, { x: t.x - dx, y: t.y, z: t.z - dz }, false);
    if (b.bodyType && b.bodyType() === R.RigidBodyType.KinematicPositionBased) raw.rbKin.call(b, { x: t.x - dx, y: t.y, z: t.z - dz });
  });
  w.forEachCollider(c => {
    if (c.parent()) return;
    const t = raw.coT.call(c);
    raw.coSetT.call(c, { x: t.x - dx, y: t.y, z: t.z - dz });
  });
  O.x = nx; O.z = nz;
  if (w.propagateModifiedBodyPositionsToColliders) w.propagateModifiedBodyPositionsToColliders();
  if (w.updateSceneQueries) w.updateSceneQueries();
  return true;
}
