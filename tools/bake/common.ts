import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const CONTENT = join(ROOT, 'public', 'content');
export const BUILD = join(ROOT, 'build');

/**
 * The source: the Lumberyard Bistro exterior as a glTF with its lights (KHR_lights_punctual, each light's source
 * radius and shadow near clip in its extras). `BISTRO_SRC` points elsewhere.
 */
export const SOURCE = resolve(process.env.BISTRO_SRC ?? 'H:/git/meep-renderer-deferred-algo/public/Bistro_v5_2/exterior/v7/scene.gltf');

/** BISTRO_FORCE=1 redoes every stage even where its output is newer than its inputs. */
export const FORCE = process.env.BISTRO_FORCE === '1';

/** Whether `output` exists and is newer than every input. */
export function fresh(output: string, ...inputs: string[]): boolean {
  if (FORCE || !existsSync(output)) return false;
  const t = statSync(output).mtimeMs;
  return inputs.every(i => existsSync(i) && statSync(i).mtimeMs < t);
}
