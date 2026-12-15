import * as THREE from 'three';
import { kenneyLoader, KENNEY_SCALE } from './playercar.js';
// CC0 assets (Kenney Car Kit). See CREDITS.md / docs/ASSETS.md.
// Parked Kenney cars (the drivable one is loaded by playercar.js).
// Parked along real OSM kerbs: main.js passes spots {x,z,ry} (curbSpots).
const CARS=['sedan.glb','taxi.glb','police.glb','suv.glb','delivery.glb',
  'hatchback-sports.glb','suv-luxury.glb','sedan-sports.glb','van.glb','delivery-flat.glb','truck.glb','taxi.glb','sedan.glb'];
export async function loadKenneyCars(scene,spots=[],onCar=null){
  const loader=kenneyLoader(); let loaded=0;
  for(let i=0;i<CARS.length&&i<spots.length;i++){
    const file=CARS[i], {x,z,ry}=spots[i];
    try{
      const gltf=await loader.loadAsync(
        'models/kenney-car-kit/Models/GLB format/'+file);
      const obj=gltf.scene;
      obj.scale.setScalar(KENNEY_SCALE);   // same scale as the drivable car
      const box2=new THREE.Box3().setFromObject(obj);
      obj.traverse(o=>{ if(o.isMesh){ o.castShadow=true; o.receiveShadow=true; }});
      // the car stands in a group at ground level, facing ry; the model
      // inside is lifted so its wheels touch the ground
      const g=new THREE.Group(); g.position.set(x,0.02,z); g.rotation.y=ry;
      obj.position.set(0,-box2.min.y,0); g.add(obj);
      scene.add(g); loaded++;
      const size=box2.getSize(new THREE.Vector3());
      if(onCar) onCar({group:g,model:obj,file,length:size.z,width:size.x,y0:-box2.min.y});
    }catch(e){ console.warn('Kenney car failed',file,e); }
  }
  return loaded;
}
