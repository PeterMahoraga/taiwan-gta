// Where build-chunks / build-streets read the OSM download from.
// fetch-osm.mjs writes a big area (--area / --bbox) to osm-cache/osm-raw.json
// (not deployed); the default NTUT area stays in public/data/osm-raw.json.
// OSM_RAW=<path> overrides both.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export function osmRawPath() {
  if (process.env.OSM_RAW) return process.env.OSM_RAW;
  const big = join(ROOT, 'osm-cache', 'osm-raw.json');
  return existsSync(big) ? big : join(ROOT, 'public', 'data', 'osm-raw.json');
}
