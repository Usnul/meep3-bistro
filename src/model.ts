import type Engine from '@woosh/meep-engine/src/engine/Engine.js';
import type { Scene } from '@woosh/meep-engine/src/shade/renderer/scene/Scene.js';
import type { GPUSceneContext } from '@woosh/meep-engine/src/shade/renderer/scene/GPUSceneContext.js';
import type { SceneBundle } from '@woosh/meep-engine/src/shade/renderer/loader/SceneBundle.js';
import { GameAssetType } from '@woosh/meep-engine/src/engine/asset/GameAssetType.js';
import { Transform64 } from '@woosh/meep-engine/src/engine/ecs/transform/Transform64.js';
import { prefab_compile } from '@woosh/meep-engine/src/engine/graphics3/prefab/prefab_compile.js';
import { prefab_place } from '@woosh/meep-engine/src/engine/graphics3/prefab/prefab_place.js';

/**
 * Load the scene's MTF package: its meshlets, materials and node tree, and for each texture it names one range
 * request for the coarse levels of the block file this device samples (BC7/BC5 or ASTC 4×4). Finer levels stream in
 * by range as the renderer samples them, with the picture up.
 *
 * `progress` follows the texture requests: `expected` is how many textures the bake counted.
 */
export async function loadModel(engine: Engine, url: string, expected: number, progress: (fraction: number, text: string) => void): Promise<SceneBundle> {
  let seen = 0;
  const observer = new PerformanceObserver(list => {
    for (const e of list.getEntries()) if (e.name.includes('/content/textures/')) seen++;
    progress(Math.min(0.98, seen / Math.max(1, expected)), `Loading textures ${Math.min(seen, expected)} / ${expected}`);
  });
  observer.observe({ type: 'resource', buffered: false });
  try {
    const asset = await engine.assetManager.promise(url, GameAssetType.ModelMTF);
    return asset.create() as SceneBundle;
  } finally {
    observer.disconnect();
    progress(1, '');
  }
}

/** The scene's GPU context: there once the renderer has seen the scene. */
export async function sceneContext(engine: Engine, scene: Scene): Promise<GPUSceneContext> {
  for (;;) {
    const context = engine.graphics!.scene_context(scene) as GPUSceneContext | null;
    if (context !== null) return context;
    await new Promise(resolve => requestAnimationFrame(resolve));
  }
}

/**
 * Put the model into the scene where its file has it: compiled once to a prefab, spawned as entities of the engine's
 * dataset, a row for every node and every primitive drawn.
 */
export function placeModel(engine: Engine, scene: Scene, context: GPUSceneContext, bundle: SceneBundle): number {
  const dataset = engine.entityManager.dataset!;
  if (scene.dataset === null) scene.dataset = dataset as unknown as typeof scene.dataset;
  const prefab = prefab_compile(bundle);
  const placement = new Transform64();
  const placed = prefab_place(context, dataset, prefab, placement);
  return placed.drawn;
}
