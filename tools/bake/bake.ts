// The bake: the source glTF → public/content.
//
//   npm run bake                 every stage
//   npm run bake -- mtf manifest   some stages (mtf, manifest, lightmap)
//
// Stages skip work whose output is newer than the source (BISTRO_FORCE=1 redoes it).
import { bakeMtf } from './mtf.ts';
import { bakeManifest } from './lights.ts';
import { bakeLightmap } from './lightmap.ts';

const stages: Record<string, () => Promise<void>> = { mtf: bakeMtf, manifest: bakeManifest, lightmap: bakeLightmap };
const asked = process.argv.slice(2);
const run = asked.length ? asked : Object.keys(stages);
for (const name of run) {
  const stage = stages[name];
  if (!stage) throw new Error(`no stage ${name}; stages: ${Object.keys(stages).join(', ')}`);
  await stage();
}
// encoders may leave workers waiting; the bake is done
process.exit(0);
