import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CONTENT, SOURCE, fresh } from './common.ts';
import { loadGltf, walk, worldTriangles, type GltfLight } from './gltf.ts';
import { TriangleBVH } from './raycast.ts';
import { PACKAGE } from './mtf.ts';

export const MANIFEST = join(CONTENT, 'manifest.json');

/** What the app reads (src/manifest.ts mirrors it). */
interface LocalLight {
  name: string;
  type: 'point' | 'spot';
  /** Metres, world (+Y up). */
  position: number[];
  /** Spot: the direction the light travels, unit. */
  direction?: number[];
  /** Linear RGB, as the glTF has it. */
  color: number[];
  /** Candela, as the glTF has it. */
  intensity: number;
  /** Reach, metres (glTF range). */
  range: number;
  /** Source radius, metres (extras.radius). */
  radius: number;
  /** Shadow near plane, metres (extras.near_clip_distance; the source radius where none is given). */
  near_clip: number;
  /** Spot: outer cone half-angle (radians) and the share of it that is penumbra. */
  angle?: number;
  penumbra?: number;
  /** Texels a side of the light's patch of the shadow atlas (pinned). */
  shadow_resolution: number;
  /** The distance the resolution was chosen for: the median distance from the light to what it lights, metres. */
  receiver_distance: number;
}

/**
 * Shadow resolution. Every local light's shadow is pinned at a fixed side and drawn once (no automatic refresh: the
 * scene is static). The side is chosen so that a shadow texel covers about the same width on the surfaces the light
 * lights, whichever light it is: side = k · d / τ, where d is the light's receiver distance, k the width of its
 * projection at unit distance in texel-side units (a spot's square patch spans 2·tan(angle); a point light's
 * octahedral patch spreads the whole sphere, 4π sr, over side² texels, so one side spans √(4π)), and τ the texel
 * width the whole scene gets: the smallest whose patches, all of them, fill no more than ATLAS_FILL of the atlas.
 */
const ATLAS_SIDE = 8192; // the largest texture a WebGPU device must allow, and what the atlas grows to
const ATLAS_FILL = 0.5; // packing slack: square patches of mixed sides
const SIDE_STEP = 32;
const SIDE_MIN = 64;
const SIDE_MAX = 2048;
const RAYS = 4096;
/** Rays start this far out (or at the near clip, if further): the light's own fixture (bulb, lantern glass, housing) is not what it lights. */
const FIXTURE = 0.5;

function sideFor(k: number, d: number, texel: number): number {
  const raw = (k * d) / texel;
  return Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(raw / SIDE_STEP) * SIDE_STEP));
}

/** Directions spread evenly over the cap of half-angle `angle` around +Z (the whole sphere at π). */
function capDirections(angle: number, count: number): Float64Array {
  const out = new Float64Array(count * 3);
  const c0 = Math.cos(angle);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const z = 1 - (1 - c0) * ((i + 0.5) / count);
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const phi = i * golden;
    out[i * 3] = r * Math.cos(phi); out[i * 3 + 1] = r * Math.sin(phi); out[i * 3 + 2] = z;
  }
  return out;
}

/** Rotate +Z onto unit `d`. */
function basis(d: number[]): (x: number, y: number, z: number) => number[] {
  const [dx, dy, dz] = d as [number, number, number];
  const up = Math.abs(dy) < 0.99 ? [0, 1, 0] : [1, 0, 0];
  let tx = up[1]! * dz - up[2]! * dy, ty = up[2]! * dx - up[0]! * dz, tz = up[0]! * dy - up[1]! * dx;
  const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
  const bx = dy * tz - dz * ty, by = dz * tx - dx * tz, bz = dx * ty - dy * tx;
  return (x, y, z) => [tx * x + bx * y + dx * z, ty * x + by * y + dy * z, tz * x + bz * y + dz * z];
}

/**
 * The GPU sky's directional light: blue hour. The sun is 4° under the horizon, so it lights the street only through
 * the sky (the renderer's transmittance is zero below the horizon); its afterglow sits down the lane, behind the
 * Lane view's archway. 8 lx above the atmosphere keeps the lamps the main light: 5 lx leaves unlit corners black,
 * 15 lx lifts the street to an overcast day (auto exposure has no floor to hold it down). The cool tint is the source
 * moon's. Chosen by eye: see README, "Sky".
 */
const SKY = {
  sun: { elevation: -4, azimuth: -52, color: [0.517, 0.631, 1], illuminance: 8, angular_radius: 0.00465 },
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** A glTF light shines along its node's -Z. */
function forward(world: number[]): number[] {
  const x = -world[8]!, y = -world[9]!, z = -world[10]!;
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

/**
 * The lights: KHR_lights_punctual converted as the engine's own glTF loader converts them (load_gltf: colour and
 * intensity as given, a spot's angle the outer cone and its penumbra 1 − inner/outer, radius and near clip from the
 * extras, near clip falling back to the radius), placed at their nodes' world poses; each local light with the shadow
 * resolution chosen above. Written with the sky and the views to content/manifest.json, with how many textures the
 * package names (for the loading bar).
 */
export async function bakeManifest(): Promise<void> {
  if (fresh(MANIFEST, SOURCE, PACKAGE, fileURLToPath(import.meta.url))) { console.log(`lights: ${MANIFEST} is current`); return; }
  const t0 = performance.now();
  const { gltf, buffers } = loadGltf(SOURCE);
  const defs = gltf.extensions?.KHR_lights_punctual?.lights ?? [];

  const placed: { def: GltfLight; position: number[]; direction: number[] }[] = [];
  walk(gltf, (_i, n, w) => {
    const ref = n.extensions?.KHR_lights_punctual;
    if (ref) placed.push({ def: defs[ref.light]!, position: [w[12]!, w[13]!, w[14]!], direction: forward(w) });
  });

  console.log(`lights: ${placed.length} lights; building the ray-cast hierarchy`);
  const tris = worldTriangles(gltf, buffers);
  const bvh = new TriangleBVH(tris);
  console.log(`lights: ${(tris.length / 9).toLocaleString()} triangles, ${((performance.now() - t0) / 1000).toFixed(0)} s`);

  const locals: (LocalLight & { k: number })[] = [];
  for (const { def, position, direction } of placed) {
    const color = def.color ?? [1, 1, 1];
    const intensity = def.intensity ?? 1;
    const radius = def.extras?.radius ?? 0;
    // the source's directional light (a 0.03 lx moon) gives way to the sky's own: see SKY
    if (def.type === 'directional') continue;
    const range = def.range ?? 0;
    const near_clip = def.extras?.near_clip_distance ?? radius;
    let angle: number | undefined, penumbra: number | undefined;
    if (def.type === 'spot') {
      angle = Math.min(Math.PI / 2, Math.max(0, def.spot?.outerConeAngle ?? Math.PI / 4));
      penumbra = clamp01(1 - (def.spot?.innerConeAngle ?? 0) / angle);
    }
    // the receivers: where rays from the light first meet the scene, past the near clip and within reach
    const dirs = capDirections(def.type === 'spot' ? angle! : Math.PI, RAYS);
    const toWorld = basis(direction);
    const far = range > 0 ? range : 100;
    const hits: number[] = [];
    for (let i = 0; i < RAYS; i++) {
      const [dx, dy, dz] = toWorld(dirs[i * 3]!, dirs[i * 3 + 1]!, dirs[i * 3 + 2]!) as [number, number, number];
      const s = Math.max(near_clip, FIXTURE);
      const t = bvh.cast(position[0]! + dx * s, position[1]! + dy * s, position[2]! + dz * s, dx, dy, dz, far - s);
      if (Number.isFinite(t)) hits.push(t + s);
    }
    hits.sort((a, b) => a - b);
    const receiver_distance = hits.length >= 32 ? hits[hits.length >> 1]! : far / 2;
    const k = def.type === 'spot' ? 2 * Math.tan(angle!) : Math.sqrt(4 * Math.PI);
    locals.push({
      name: def.name ?? '', type: def.type, position, ...(def.type === 'spot' ? { direction } : {}),
      color, intensity, range, radius, near_clip, angle, penumbra,
      shadow_resolution: 0, receiver_distance: +receiver_distance.toFixed(3), k,
    });
  }

  // τ: the finest texel whose patches fit the atlas share
  const area = (texel: number) => locals.reduce((s, l) => s + sideFor(l.k, l.receiver_distance, texel) ** 2, 0);
  const budget = ATLAS_FILL * ATLAS_SIDE * ATLAS_SIDE;
  let lo = 1e-4, hi = 1;
  for (let i = 0; i < 60; i++) { const mid = Math.sqrt(lo * hi); if (area(mid) > budget) lo = mid; else hi = mid; }
  const texel = hi;
  for (const l of locals) l.shadow_resolution = sideFor(l.k, l.receiver_distance, texel);

  // the table, by kind of light
  const kinds = new Map<string, LocalLight[]>();
  for (const l of locals) (kinds.get(l.name) ?? kinds.set(l.name, []).get(l.name)!).push(l);
  console.log(`lights: shadow texel ${(texel * 100).toFixed(2)} cm, ${(area(texel) / 1e6).toFixed(1)} M texels of ${(budget / 1e6).toFixed(1)} M`);
  for (const [name, ls] of kinds) {
    const d = ls.map(l => l.receiver_distance), s = ls.map(l => l.shadow_resolution);
    console.log(`  ${name.padEnd(24)} ${String(ls.length).padStart(3)} × ${ls[0]!.type.padEnd(5)} d ${Math.min(...d).toFixed(1)}–${Math.max(...d).toFixed(1)} m  side ${Math.min(...s)}–${Math.max(...s)}`);
  }

  const manifest = {
    format: 1,
    package: basename(PACKAGE),
    sky: SKY,
    lights: locals.map(({ k: _k, ...l }) => l),
    shadow_texel: +texel.toFixed(5),
    // one block file a texture (BC and ASTC of each are written): what the app fetches at load
    textures: existsSync(join(CONTENT, 'textures')) ? Math.ceil(readdirSync(join(CONTENT, 'textures')).filter(f => f.endsWith('.mtt')).length / 2) : 0,
    // the source project's own camera for the scene, and one down the lane under the string lights
    views: [
      view('Terrace', [-15.178634475900287, 8.19487549774558, 2.082348334498482], [0.086751267628722, 0.7637693518798772, -0.10501233847843479, 0.63095404227336]),
      { name: 'Lane', position: [30, 2.2, 25], yaw: -52 * Math.PI / 180, pitch: -2 * Math.PI / 180, fov: 60 },
    ],
  };
  mkdirSync(CONTENT, { recursive: true });
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 1));
  console.log(`lights: wrote ${MANIFEST}, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
}

/** An engine camera pose (looking along its rotation's +Z) as the app's view: yaw 0 looks along -Z, positive toward +X. */
function view(name: string, position: number[], [x, y, z, w]: number[]) {
  const fx = 2 * (x! * z! + y! * w!), fy = 2 * (y! * z! - x! * w!), fz = 1 - 2 * (x! * x! + y! * y!);
  return { name, position, yaw: Math.atan2(fx, -fz), pitch: Math.asin(Math.max(-1, Math.min(1, fy))), fov: 60 };
}
