import Engine from '@woosh/meep-engine/src/engine/Engine.js';
import { EngineConfiguration } from '@woosh/meep-engine/src/engine/EngineConfiguration.js';
import { EngineHarness } from '@woosh/meep-engine/src/engine/EngineHarness.js';
import { WebEnginePlatform } from '@woosh/meep-engine/src/engine/platform/WebEnginePlatform.js';
import { CameraSystem } from '@woosh/meep-engine/src/engine/graphics3/CameraSystem.js';
import { LightSystem } from '@woosh/meep-engine/src/engine/graphics3/LightSystem.js';
import { GameAssetType } from '@woosh/meep-engine/src/engine/asset/GameAssetType.js';
import { MTFSceneBundleAssetLoader } from '@woosh/meep-engine/src/engine/asset/loaders/MTFSceneBundleAssetLoader.js';
import { gpu_texture_compression_support } from '@woosh/meep-engine/src/shade/renderer/texture/format/gpu_texture_compression_support.js';
import type { System } from '@woosh/meep-engine/src/engine/ecs/System.js';
import type { Scene } from '@woosh/meep-engine/src/shade/renderer/scene/Scene.js';

/** Meep's generated declarations type `System.link` too narrowly; registration only needs the instance. */
function asSystem(system: object): System<unknown> {
  return system as unknown as System<unknown>;
}

export interface Runtime {
  engine: Engine;
  scene: Scene;
  /** What this device samples directly (GPU texture formats), for picking each MTF texture's encoding. */
  textureSupport: Set<string>;
}

/**
 * The engine with only what this scene uses: cameras and the moonlight through the ECS; the model is placed straight
 * into the scene's rows (src/model.ts) and the local lights into its light collection (src/lights.ts), so no mesh
 * system runs.
 */
export async function bootEngine(): Promise<Runtime> {
  if (!('gpu' in navigator)) {
    throw new Error('This showcase needs WebGPU. Open it in a current Chrome or Edge with hardware acceleration enabled.');
  }
  const engine = new Engine(new WebEnginePlatform());
  const config = new EngineConfiguration();
  const graphics = engine.graphics!;
  const scene = EngineHarness.shadeScene(engine);

  config.addManySystems(...[new CameraSystem(graphics), new LightSystem(graphics, scene)].map(asSystem));
  await config.apply(engine);

  engine.sceneManager.create('main');
  engine.sceneManager.set('main');
  // Nothing is drawn until the scene is loaded (src/main.ts turns rendering on): a frame before that would show
  // a street still filling in, and spend the GPU the loading wants.
  engine.renderingEnabled = false;
  await engine.start();

  const textureSupport = gpu_texture_compression_support(graphics.renderer.device) as Set<string>;
  // the MTF package and the texture files it names: BC7/BC5 or ASTC, whichever this device samples.
  await engine.assetManager.registerLoader(GameAssetType.ModelMTF, new MTFSceneBundleAssetLoader(textureSupport));

  document.body.appendChild(engine.viewStack.el);
  engine.viewStack.link();

  return { engine, scene, textureSupport };
}
