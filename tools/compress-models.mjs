#!/usr/bin/env node
// Draco-compress every GLB under public/models in place (KHR_draco_mesh_compression).
// Decoder files are copied to public/draco/ for DRACOLoader at runtime.
// KTX2 note: procedural CanvasTextures cannot be KTX2-encoded offline without
// toktx/basisu (not available in this environment); CC0 JPG textures stay JPG.
// Usage: node tools/compress-models.mjs
import { NodeIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression, KHRTextureTransform } from '@gltf-transform/extensions';
import { draco } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { readdir, stat, mkdir, copyFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const io = new NodeIO()
  .registerExtensions([KHRDracoMeshCompression, KHRTextureTransform])
  .registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule(),
    'draco3d.encoder': await draco3d.createEncoderModule(),
  });

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else if (e.name.endsWith('.glb')) out.push(p);
  }
  return out;
}
const files = await walk(join(ROOT, 'public', 'models'));
let before = 0, after = 0, done = 0, skipped = 0;
for (const file of files) {
  const size0 = (await stat(file)).size;
  before += size0;
  try {
    const doc = await io.read(file);
    if (doc.getRoot().listExtensionsUsed()
        .some(e => e.extensionName === 'KHR_draco_mesh_compression')) {
      skipped++; after += size0; continue;
    }
    await doc.transform(draco({ method: 'edgebreaker' }));
    await io.write(file, doc);
    after += (await stat(file)).size; done++;
  } catch (err) {
    console.warn('[compress] skip', file, err.message);
    skipped++; after += size0;
  }
}
await mkdir(join(ROOT, 'public', 'draco'), { recursive: true });
const decoderDir = join(ROOT, 'node_modules', 'three', 'examples', 'jsm', 'libs', 'draco', 'gltf');
for (const f of ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js'])
  await copyFile(join(decoderDir, f), join(ROOT, 'public', 'draco', f));
console.log(`[compress] GLB ${files.length} 個：Draco 壓縮 ${done}、略過 ${skipped}`);
console.log(`[compress] 總大小 ${(before/1048576).toFixed(1)} MB -> ${(after/1048576).toFixed(1)} MB`);
