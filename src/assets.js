import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
// CC0 assets (Kenney Car Kit). See CREDITS.md / docs/ASSETS.md.
// Procedural vehicles remain the drivable/fallback set; these add variety.
const CARS=[
  ['sedan.glb',-38,-11,Math.PI/2],['taxi.glb',38,11,-Math.PI/2],
  ['police.glb',74,-11,Math.PI/2],['suv.glb',-74,11,-Math.PI/2],
  ['delivery.glb',104,11,-Math.PI/2],['hatchback-sports.glb',-104,-11,Math.PI/2],
  ['suv-luxury.glb',140,-11,Math.PI/2],['sedan-sports.glb',-140,11,-Math.PI/2],
];
export async function loadKenneyCars(scene){
  const loader=new GLTFLoader(); let loaded=0;
  const draco=new DRACOLoader(); draco.setDecoderPath('draco/');
  loader.setDRACOLoader(draco);
  for(const [file,x,z,ry] of CARS){
    try{
      const gltf=await loader.loadAsync(
        'models/kenney-car-kit/Models/GLB format/'+file);
      const obj=gltf.scene;
      const box=new THREE.Box3().setFromObject(obj);
      const size=box.getSize(new THREE.Vector3());
      const scale=4.6/Math.max(size.x,size.z,0.001);
      obj.scale.setScalar(scale);
      const box2=new THREE.Box3().setFromObject(obj);
      obj.position.set(x,-box2.min.y,z);
      obj.rotation.y=ry;
      obj.traverse(o=>{ if(o.isMesh){ o.castShadow=true; o.receiveShadow=true; }});
      scene.add(obj); loaded++;
    }catch(e){ console.warn('Kenney car failed',file,e); }
  }
  return loaded;
}
