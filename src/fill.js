// A share of a material's own colour added as light. Lambert and Standard
// surfaces turned away from the sun otherwise fall to near black under this
// game's lighting (concrete viaducts, MRT stations and cars); with the fill
// they keep their colour on every side. k: the share (0..1).
export function withFill(mat, k){
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += diffuseColor.rgb * ${k.toFixed(3)};`);
  };
  const key = mat.customProgramCacheKey ? mat.customProgramCacheKey.bind(mat) : () => '';
  mat.customProgramCacheKey = () => key() + '|fill-' + k.toFixed(3);
  return mat;
}
