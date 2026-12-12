import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gltf2mtf } from '@woosh/gltf2mtf';
import { CONTENT, SOURCE, fresh } from './common.ts';

/** The package the app loads: content/<source name>.mtf. */
export const PACKAGE = join(CONTENT, basename(SOURCE).replace(/\.(gltf|glb)$/i, '.mtf'));

/**
 * The whole scene as one MTF package (gltf2mtf, its defaults): meshlets and materials as the engine builds them,
 * optimized (parts that repeat are stored once), and every texture as shared files in content/textures/: BC7/BC5
 * and ASTC 4×4 block files with their mips, beside an AVIF fallback. Lights are left out of the package; the
 * lights stage writes them to the manifest.
 */
export async function bakeMtf(): Promise<void> {
  if (fresh(PACKAGE, SOURCE)) { console.log(`mtf: ${PACKAGE} is current`); return; }
  mkdirSync(CONTENT, { recursive: true });
  const t0 = performance.now();
  console.log(`mtf: converting ${SOURCE}`);
  // the engine talks while it loads a model; the report below is what matters
  const log = console.log;
  console.log = () => {};
  let report: any;
  try {
    report = await gltf2mtf({ inputs: [SOURCE], out: CONTENT, textures: 'textures', optimize: true, images: 'avif' });
  } finally {
    console.log = log;
  }
  for (const p of report.packages) {
    console.log(`mtf: ${p.output}: ${p.textures} textures, ${p.textures_without_block_formats} in no block format, ${p.lights_left_out} lights left out, optimized ${p.optimized}`);
  }
  console.log(`mtf: ${report.texture_files.length} texture files written, ${report.texture_reuses} already there, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
}
