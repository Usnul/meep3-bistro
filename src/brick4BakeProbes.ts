// The engine's Brick4 probe bake (shade/renderer/global_illumination/brick4/gpu/bake/brick4_bake_basic.js, meep-engine
// 3.93.0), copied with its sample count and path depth as arguments: the engine's own fixes them at its ULTRA profile
// (32768 samples, 7 bounces). Otherwise unchanged.
// @ts-nocheck
import { assert } from "@woosh/meep-engine/src/core/assert.js";
import { randomIntegerBetween } from "@woosh/meep-engine/src/core/math/random/randomIntegerBetween.js";
import { seededRandom } from "@woosh/meep-engine/src/core/math/random/seededRandom.js";
import { number_format_by_thousands } from "@woosh/meep-engine/src/core/primitives/numbers/number_format_by_thousands.js";
import { FrameGraph } from "@woosh/meep-engine/src/engine/graphics/render/frame_graph/FrameGraph.js";
import { BufferResourceDescriptor } from "@woosh/meep-engine/src/shade/device/graph/BufferResourceDescriptor.js";
import { ShadeGPUCommandContext } from "@woosh/meep-engine/src/shade/device/ShadeGPUCommandContext.js";
import { f32, u32 } from "@woosh/meep-engine/src/shade/renderer/shader/type/WEBGPU_WGSL_PRIMITIVE_TYPES.js";
import { inspect_gpu_buffer } from "@woosh/meep-engine/src/shade/renderer/buffer/inspect_gpu_buffer.js";
import { graph_compute_pass } from "@woosh/meep-engine/src/shade/renderer/shader/graph/compute/graph_compute_pass.js";
import { graph_import_buffer } from "@woosh/meep-engine/src/shade/renderer/shader/graph/graph_import_buffer.js";
import { BRICK4_PROBE_ENCODED_SIZE } from "@woosh/meep-engine/src/shade/renderer/global_illumination/brick4/BRICK4_PROBE_ENCODED_SIZE.js";
import { brick4_extract_probe_locations } from "@woosh/meep-engine/src/shade/renderer/global_illumination/brick4/cpu/brick4_extract_probe_locations.js";
import { brick4_optimize_probe_placement } from "@woosh/meep-engine/src/shade/renderer/global_illumination/brick4/cpu/brick4_optimize_probe_placement.js";
import { shader_brick4_bake_probes } from "@woosh/meep-engine/src/shade/renderer/global_illumination/brick4/gpu/bake/shader_brick4_bake_probes.js";
import { PARTICIPATING_MEDIA_NOISE_SAMPLER_DESCRIPTOR } from "@woosh/meep-engine/src/shade/renderer/volumetrics/noise/PARTICIPATING_MEDIA_NOISE.js";
import { shader_brick4_bake_resolve_probes } from "@woosh/meep-engine/src/shade/renderer/global_illumination/brick4/gpu/bake/shader_brick4_bake_resolve_probes.js";

/**
 *
 * @param {Object} options
 * @param {Brick4IntermediateNode} options.brick4
 * @param {GraphicsContext} options.graphics
 * @param {StaticSceneBVH} options.bvh
 * @param {GPUSceneContext} options.scene
 */
export async function brick4BakeProbes({ brick4, graphics, bvh, scene, samples, bounces }: {
  brick4: any; graphics: any; bvh: any; scene: any; samples: number; bounces: number;
}): Promise<Uint32Array> {

    const BOUNCE_COUNT = bounces;
    const SAMPLES_PER_PROBE = samples;

    // this can be anything, but should be larger than the number of GPU cores to get decent utilization.
    const SAMPLES_PER_CYCLE = 4_194_304;

    assert.equal(SAMPLES_PER_CYCLE % SAMPLES_PER_PROBE, 0, 'SAMPLES_PER_CYCLE must be a multiple of SAMPLES_PER_PROBE');


    let probe_locations = new Float32Array(brick4_extract_probe_locations(brick4));

    // move probes to better locations
    probe_locations = brick4_optimize_probe_placement(brick4, probe_locations, bvh);

    const probe_count = probe_locations.length / 3;

    assert.isNonNegativeInteger(probe_count, 'probe_count');

    const PROBES_PER_CYCLE = Math.ceil(SAMPLES_PER_CYCLE / SAMPLES_PER_PROBE);

    let time_start_ms = performance.now();
    let last_report_ms = time_start_ms;

    const report_interval_ms = 200;

    const r_materials = graphics.materials_resident;

    {
        // update
        graphics.update();

        scene.update(graphics);

        graphics.update();

        r_materials.ensure_scene_materials(scene);
        r_materials.update();
    }

    const geometries = scene.geometries;

    // allocate bake buffers
    const b_encoded_probe_data = graphics.buffer_allocator_main.get(BufferResourceDescriptor.from(
        probe_count * BRICK4_PROBE_ENCODED_SIZE * u32.size,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    ));

    /**
     * The word of {@link b_cycle_results} the cycle's probe positions start at.
     * @type {number}
     */
    const positions_at = SAMPLES_PER_CYCLE * 2;

    /**
     * [direction, irradiance] pairs, encoded to u32, then the cycle's probe positions, three floats a probe.
     * @type {GPUBuffer}
     */
    const b_cycle_results = graphics.buffer_allocator_main.get(BufferResourceDescriptor.from(
        (positions_at + PROBES_PER_CYCLE * 3) * u32.size,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    ));

    // virtual geometry, asked no finer than the angle between a probe's samples
    const vg_slope = Math.sqrt(4 * Math.PI / SAMPLES_PER_PROBE);

    // TODO bin lights to voxel grid to accelerate light sampling

    // TODO add secondary cycles that would sample already-baked volume

    const random = seededRandom(1337 + probe_count);

    for (let i = 0; i < probe_count; i += PROBES_PER_CYCLE) {

        const graph = new FrameGraph("Brick4 Bake Probes");

        const cmd = ShadeGPUCommandContext.create(graphics, "Brick4 Bake Probes");

        const probes_this_cycle = Math.min(PROBES_PER_CYCLE, probe_count - i);

        const dispatch_x = Math.ceil((probes_this_cycle * SAMPLES_PER_PROBE) / 256);

        const gr_cycle_trace_data = graph_import_buffer(graph, b_cycle_results, "encoded probe data");
        const gr_encoded_probe_results = graph_import_buffer(graph, b_encoded_probe_data, "encoded probe results");

        // push positions
        cmd.writeBuffer(
            b_cycle_results,
            positions_at * u32.size,
            probe_locations.buffer,
            i * 3 * f32.size,
            probes_this_cycle * 3 * f32.size
        );

        const cycle_seed = randomIntegerBetween(random, 0, 0xFFFFFFFF) >>> 0;

        const bake_pass_outputs = graph_compute_pass({
            graph,
            shader: shader_brick4_bake_probes,
            group_count: [dispatch_x],
            bindings: {
                settings: {
                    sample_count: SAMPLES_PER_PROBE,
                    path_depth: BOUNCE_COUNT,
                    probe_count: probes_this_cycle,
                    random_seed: cycle_seed,
                    positions_at,
                    vg_slope,
                },

                textures: r_materials.color_atlas.view,
                normal_textures: r_materials.normal_atlas.view,

                //
                tlas: scene.tlas.buffer,
                blas_data: geometries.blas.buffer_data,
                scene_database: scene.scene_database_buffer,
                asset_database: geometries.asset_database.buffer,

                meshlet_data: geometries.meshlets.buffer_data,
                meshlet_metadata: geometries.meshlets.buffer_metadata,

                //
                light_data: scene.lights.buffer_data,
                vg_arena: scene.virtual_geometry_arena,
                tEnvironment: scene.lights.environment.obtainView(),
                tParticipatingMediaNoise: scene.volumetrics.noise_atlas.texture.obtainView(),
                sParticipatingMediaNoise: graphics.samplers.obtain(PARTICIPATING_MEDIA_NOISE_SAMPLER_DESCRIPTOR),
                wind_field: scene.wind.uniform,
                wind_field_atlas: scene.wind.atlas.texture,
                fluid_turbulence: scene.wind.turbulence,
                //
                output: gr_cycle_trace_data,
            }
        });

        graph_compute_pass({
            graph,
            shader: shader_brick4_bake_resolve_probes,
            group_count: [Math.ceil(probes_this_cycle / 256)],
            bindings: {
                settings: {
                    probe_count: probes_this_cycle,
                    sample_count: SAMPLES_PER_PROBE,
                    output_offset: i,
                },
                input: bake_pass_outputs.output,
                output: gr_encoded_probe_results,
            }
        })

        // assemble baked samples

        cmd.encodeGraph(graph);

        cmd.finish();

        // wait for the cycle to complete
        await graphics.device.queue.onSubmittedWorkDone();

        const time = performance.now();

        if (time - last_report_ms > report_interval_ms) {
            last_report_ms = time;

            const time_elapsed_seconds = (time - time_start_ms) / 1000;

            const fraction_complete = i / probe_count;

            const throughput_probes_per_second = i > 0 ? (time_elapsed_seconds  / i): 0;

            const remaining_probes = probe_count - i;

            const time_remaining_seconds = remaining_probes * throughput_probes_per_second;

            console.log(`Baked ${number_format_by_thousands(i)}/${number_format_by_thousands(probe_count)} (${(fraction_complete * 100).toFixed(2)}%) probes in ${time_elapsed_seconds.toFixed(1)}s. ETA: ${time_remaining_seconds.toFixed(1)}s.`);
        }

    }

    // TODO perform filtering across the probes

    const gpu_buffer_data: ArrayBuffer = await new Promise((resolve => inspect_gpu_buffer({
        buffer: b_encoded_probe_data,
        device: graphics.device,
        callback: resolve,
    })));

    graphics.buffer_allocator_main.release(b_encoded_probe_data);
    graphics.buffer_allocator_main.release(b_cycle_results);

    return new Uint32Array(gpu_buffer_data);
}