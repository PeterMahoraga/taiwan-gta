import * as THREE from 'three';
import { glowTexture } from './textures.js';
// Vehicle damage: vertex denting on the body mesh, detachable bumpers/doors
// (simple gravity debris), smoke -> fire particle sprites, health model.
// Impact input comes from Rapier velocity delta in main.js.
export class VehicleDamage{
  constructor(scene,visual){
    this.scene=scene; this.visual=visual;
    this.health=100; this.debris=[]; this.detached=new Set();
    this.body=visual.body===undefined?visual.group.getObjectByName('body'):visual.body;
    if(this.body){
      // segmented copy so dents have vertices to move
      const old=this.body.geometry;
      const p=old.parameters||{width:1.86,height:0.62,depth:4.7};
      this.body.geometry=new THREE.BoxGeometry(p.width,p.height,p.depth,6,3,10);
      old.dispose();
      this.origPos=this.body.geometry.attributes.position.array.slice();
      this.body.material=this.body.material.clone();
    }
    // smoke/fire sprites (pool)
    this.particles=[];
    const smokeTex=glowTexture();
    for(let i=0;i<26;i++){
      const m=new THREE.SpriteMaterial({map:smokeTex,color:0x555555,transparent:true,
        opacity:0,depthWrite:false});
      const sp=new THREE.Sprite(m); sp.visible=false; scene.add(sp);
      this.particles.push({sp,age:Math.random(),life:1.4+Math.random()});
    }
    this.emitAcc=0;
  }
  // amount: delta-v m/s; localDir: impact direction in car space (unit-ish)
  applyImpact(dv,localDir){
    if(dv<1.6) return 0;
    const dmg=Math.min(38,(dv-1.6)*4.2);
    this.health=Math.max(0,this.health-dmg);
    this.dent(Math.min(0.34,dv*0.028),localDir);
    if(this.body) this.body.material.roughness=Math.min(0.85,
      this.body.material.roughness+dmg*0.006);
    // detach parts on hard hits
    if(dv>5.5) this.detachBumper(localDir.z>=0?0:1);
    if(dv>8.5) this.detachDoor(localDir.x>=0?1:0);
    if(dv>11) this.detachBumper(localDir.z>=0?1:0);
    return dmg;
  }
  dent(depth,dir){
    if(!this.body) return;
    const pos=this.body.geometry.attributes.position;
    const p=this.body.geometry.parameters;
    const cx=dir.x*p.width/2, cy=0, cz=dir.z*p.depth/2;
    for(let i=0;i<pos.count;i++){
      const ox=this.origPos[i*3],oy=this.origPos[i*3+1],oz=this.origPos[i*3+2];
      const d=Math.hypot(ox-cx,(oy-cy)*1.6,oz-cz);
      const fall=Math.max(0,1-d/1.5);
      if(fall<=0) continue;
      const push=depth*fall*fall;
      pos.setXYZ(i,
        Math.min(pos.getX(i),ox)-dir.x*push*(dir.x!==0?1:0)+(dir.x===0?0:0),
        oy-push*0.18,
        oz-dir.z*push);
      // clamp inside original bounds (dent inward only)
      pos.setX(i,THREE.MathUtils.clamp(pos.getX(i),-p.width/2,p.width/2));
      pos.setZ(i,THREE.MathUtils.clamp(pos.getZ(i),-p.depth/2,p.depth/2));
    }
    pos.needsUpdate=true;
    this.body.geometry.computeVertexNormals();
  }
  detachBumper(i){
    const b=this.visual.bumpers&&this.visual.bumpers[i];
    if(!b||this.detached.has(b)) return;
    this.detached.add(b); this.dropPart(b);
  }
  detachDoor(i){
    const d=this.visual.doors&&this.visual.doors[i];
    if(!d||this.detached.has(d)) return;
    this.detached.add(d); this.dropPart(d);
  }
  dropPart(obj){
    const wp=new THREE.Vector3(),wq=new THREE.Quaternion();
    obj.getWorldPosition(wp); obj.getWorldQuaternion(wq);
    obj.parent.remove(obj);
    obj.position.copy(wp); obj.quaternion.copy(wq);
    this.scene.add(obj);
    this.debris.push({obj,vel:new THREE.Vector3((Math.random()-0.5)*3,2.2,(Math.random()-0.5)*3),
      angVel:new THREE.Vector3(Math.random()*4-2,Math.random()*4-2,Math.random()*4-2),rest:0});
  }
  get smoking(){ return this.health<55; }
  get burning(){ return this.health<22; }
  update(dt){
    for(const d of this.debris){
      if(d.rest>2) continue;
      d.vel.y-=9.81*dt;
      d.obj.position.addScaledVector(d.vel,dt);
      d.obj.rotation.x+=d.angVel.x*dt; d.obj.rotation.y+=d.angVel.y*dt;
      d.obj.rotation.z+=d.angVel.z*dt;
      if(d.obj.position.y<0.22){
        d.obj.position.y=0.22;
        if(Math.abs(d.vel.y)>1.2){ d.vel.y*=-0.32; d.vel.x*=0.6; d.vel.z*=0.6; }
        else { d.vel.set(0,0,0); d.angVel.set(0,0,0); d.rest+=dt; }
      }
    }
    // smoke / fire from engine bay (front of car)
    const rate=this.burning?22:this.smoking?9:0;
    if(rate>0){
      this.emitAcc+=dt*rate;
      const origin=new THREE.Vector3(0,0.95,this.visual.length/2-0.7)
        .applyQuaternion(this.visual.group.quaternion).add(this.visual.group.position);
      for(const p of this.particles){
        p.age+=dt;
        if(p.age>p.life){
          if(this.emitAcc<1){ p.sp.visible=false; continue; }
          this.emitAcc-=1; p.age=0; p.life=1.1+Math.random()*0.9;
          p.sp.position.copy(origin).add(new THREE.Vector3(
            (Math.random()-0.5)*0.5,0,(Math.random()-0.5)*0.5));
          p.sp.visible=true;
        }
        const t=p.age/p.life;
        p.sp.position.y+=dt*(this.burning?2.6:1.7);
        p.sp.position.x+=dt*0.5;
        const s=(this.burning?0.8:0.6)+t*2.1;
        p.sp.scale.set(s,s,1);
        p.sp.material.color.set(this.burning?(t<0.35?0xff7a26:0x3a3a3a):0x666666);
        p.sp.material.opacity=(this.burning?0.85:0.5)*(1-t);
      }
    }else{
      for(const p of this.particles) p.sp.visible=false;
    }
    if(this.burning) this.health=Math.max(0,this.health-dt*1.1);
  }
  repair(){
    this.health=100;
    if(this.body){
      const pos=this.body.geometry.attributes.position;
      pos.array.set(this.origPos); pos.needsUpdate=true;
      this.body.geometry.computeVertexNormals();
      this.body.material.roughness=0.32;
    }
  }
}
