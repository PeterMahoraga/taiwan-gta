// Headless Rapier acceptance test: character controller + raycast vehicle.
import RAPIER from '@dimforge/rapier3d-compat';
await RAPIER.init();
const world=new RAPIER.World({x:0,y:-9.81,z:0}); world.timestep=1/60;
const ground=world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0,-0.5,0));
world.createCollider(RAPIER.ColliderDesc.cuboid(200,0.5,200).setFriction(1),ground);
// wall for character slide test
const wall=world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(3,2,0));
world.createCollider(RAPIER.ColliderDesc.cuboid(0.5,2,5),wall);
// character
const pBody=world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0,0.95,0));
const pCol=world.createCollider(RAPIER.ColliderDesc.capsule(0.55,0.34),pBody);
const cc=world.createCharacterController(0.02);
cc.setSlideEnabled(true);
cc.setMaxSlopeClimbAngle(45*Math.PI/180);
cc.enableAutostep(0.4,0.25,true);
cc.enableSnapToGround(0.45);
for(let i=0;i<180;i++){
  cc.computeColliderMovement(pCol,{x:3.6/60,y:-1.2/60,z:0});
  const mv=cc.computedMovement(), t=pBody.translation();
  pBody.setNextKinematicTranslation({x:t.x+mv.x,y:Math.max(0.95,t.y+mv.y),z:t.z+mv.z});
  world.step();
}
const pt=pBody.translation();
console.log('character final',pt,'grounded',cc.computedGrounded(),
  'blockedByWall',pt.x<2.6?'PASS':'FAIL');
// vehicle
const car=world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
  .setTranslation(0,1.0,20).setLinearDamping(0.08).setAngularDamping(0.55).setCanSleep(false));
world.createCollider(RAPIER.ColliderDesc.cuboid(0.88,0.42,2.25).setDensity(180).setFriction(0.55),car);
const vc=world.createVehicleController(car);
for(const p of [[-0.82,0.05,1.45],[0.82,0.05,1.45],[-0.82,0.05,-1.45],[0.82,0.05,-1.45]]){
  vc.addWheel({x:p[0],y:p[1],z:p[2]},{x:0,y:-1,z:0},{x:1,y:0,z:0},0.42,0.34);
  const i=vc.numWheels()-1;
  vc.setWheelSuspensionStiffness(i,32);
  vc.setWheelSuspensionCompression(i,2.4);
  vc.setWheelSuspensionRelaxation(i,3.2);
  vc.setWheelMaxSuspensionTravel(i,0.32);
  vc.setWheelFrictionSlip(i,2.6);
}
for(let i=0;i<60;i++){ vc.updateVehicle(1/60); world.step(); }
console.log('vehicle settled y',car.translation().y.toFixed(3),
  'wheelsInContact',[0,1,2,3].map(i=>vc.wheelIsInContact(i)).join(','));
for(let i=0;i<300;i++){
  for(let w=0;w<4;w++) vc.setWheelEngineForce(w,w>=2?-2600:-900);
  vc.updateVehicle(1/60); world.step();
}
const ct=car.translation();
console.log('vehicle after 5s throttle', {x:+ct.x.toFixed(2),y:+ct.y.toFixed(2),z:+ct.z.toFixed(2)},
  'speed',vc.currentVehicleSpeed().toFixed(2),'m/s',
  'moved',Math.abs(ct.z-20)>5?'PASS':'FAIL');
