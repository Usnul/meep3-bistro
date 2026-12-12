// The Brick4 lightmap bake, run in the page (?bake=lightmap) by tools/bake/lightmap.ts: the scene is loaded exactly as
// the app loads it (the package, the sky, the local lights), then the engine's own Brick4 bake path-traces its probes
// on the GPU (src/brick4BakeProbes.ts, the engine's probe bake with its samples and bounces as arguments). The result waits on window.bistroBake for the bake tool to read out.
import type Engine from '@woosh/meep-engine/src/engine/Engine.js';
import type { Scene } from '@woosh/meep-engine/src/shade/renderer/scene/Scene.js';
import { StaticSceneBVH } from '@woosh/meep-engine/src/shade/renderer/scene/bvh/StaticSceneBVH.js';
import { brick4_generate_tree_from_scene } from '@woosh/meep-engine/src/shade/renderer/global_illumination/brick4/cpu/brick4_generate_tree_from_scene.js';
import { brick4BakeProbes } from './brick4BakeProbes.ts';
import { brick4_to_gpu_structure } from '@woosh/meep-engine/src/shade/renderer/global_illumination/brick4/cpu/brick4_to_gpu_structure.js';
import { brick4_count_probes } from '@woosh/meep-engine/src/shade/renderer/global_illumination/brick4/cpu/brick4_count_probes.js';

export interface BakeState {
  state: 'warming' | 'building' | 'tracing' | 'done' | 'failed';
  log: string[];
  error?: string;
  bytes?: Uint8Array;
  probes?: number;
  seconds?: number;
}

const MB = 1024 * 1024;

export async function bakeLightmap(engine: Engine, scene: Scene, params: URLSearchParams): Promise<void> {
  const out: BakeState = { state: 'warming', log: [] };
  (window as unknown as { bistroBake: BakeState }).bistroBake = out;
  // the engine's bake reports to the console: keep its lines for the tool
  const log = console.log.bind(console);
  console.log = (...a: unknown[]) => { out.log.push(a.map(String).join(' ')); log(...a); };
  try {
    const cell_size = Number(params.get('cell') ?? 0.5);
    const max_memory_usage_bytes = Number(params.get('mb') ?? 16) * MB;
    // paths a probe, and their depth (the engine's own bake fixes 32768 and 7)
    const samples = Number(params.get('samples') ?? 8192);
    const bounces = Number(params.get('bounces') ?? 5);

    // let the renderer draw a few frames first: the sky's environment (what escaping paths see) is made by a frame,
    // and the materials the bake samples become resident through one
    const frames = (n: number) => new Promise<void>(r => {
      let left = n;
      const tick = () => (--left <= 0 ? r() : requestAnimationFrame(tick));
      requestAnimationFrame(tick);
    });
    await frames(120);
    engine.renderingEnabled = false;
    await frames(2);

    const renderer = engine.graphics!.renderer;
    const context = renderer.scenes.obtain(scene);
    const started = performance.now();

    out.state = 'building';
    const bvh = new StaticSceneBVH();
    bvh.build(context);
    const tree = brick4_generate_tree_from_scene({ bvh, cell_size, max_memory_usage_bytes });
    out.probes = brick4_count_probes(tree);
    console.log(`lightmap: ${out.probes} probes, cell ${cell_size} m, budget ${max_memory_usage_bytes / MB} MB, ${samples} samples, ${bounces} bounces`);

    out.state = 'tracing';
    const probe_data = await brick4BakeProbes({ brick4: tree, graphics: renderer.graphics, bvh, scene: context, samples, bounces });
    const binary: ArrayBuffer = brick4_to_gpu_structure(tree, probe_data);

    out.seconds = (performance.now() - started) / 1000;
    out.bytes = new Uint8Array(binary);
    out.state = 'done';
    console.log(`lightmap: ${binary.byteLength} bytes in ${out.seconds.toFixed(0)} s`);
  } catch (e) {
    out.error = e instanceof Error ? `${e.message}\n${e.stack}` : String(e);
    out.state = 'failed';
  } finally {
    console.log = log;
  }
}
