// Shared by the hills (src/terrain.js) and the trees on them (src/trees.js).
// One haze rule for the near hills and the far backdrop, so a hill looks the
// same at 1.5 km and at 3 km. Low ground (city level) takes the scene fog and
// vanishes into it like the buildings; hills rise out of the fog with a light
// distance haze, the way SA shows mountains past the draw distance.
export const HAZE_GLSL = `float hazeFactor(float d, float h, float fNear, float fFar){
  float sceneF = smoothstep(fNear, fFar, d);
  float hill = smoothstep(4.0, 60.0, h);
  float far = clamp(1.0 - exp(-d / 14000.0), 0.0, 0.85);
  return mix(sceneF, far, hill);
}`;
// Patch a MeshStandardMaterial so its fog uses hazeFactor with the world
// height of each vertex. Instanced meshes (trees, props) use the height of
// the instance's base instead, so a tree takes the same haze as the ground it
// stands on and does not float as a dark crown over fogged low ground. depthScale divides the
// fog depth, for meshes drawn scaled down around the camera.
export function useHillHaze(mat, key, depthScale = 1, extra = null){
  mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vTerrH;')
      .replace('#include <project_vertex>', `#include <project_vertex>
#ifdef USE_INSTANCING
  vTerrH = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).y;
#else
  vTerrH = position.y;
#endif`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vTerrH;\n' + HAZE_GLSL)
      .replace('#include <fog_fragment>', `#ifdef USE_FOG
 gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, hazeFactor(vFogDepth / ${depthScale.toFixed(3)}, vTerrH, fogNear, fogFar));
#endif`);
    if (extra) extra(sh);
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}
