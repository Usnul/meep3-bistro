import type { View } from './flyCamera.ts';

/** One of the scene's point or spot lights, as tools/bake/lights.ts converted it from the glTF. */
export interface LocalLightDescription {
  name: string;
  type: 'point' | 'spot';
  /** Metres, world (+Y up). */
  position: [number, number, number];
  /** Spot only: the direction its light travels, unit. */
  direction?: [number, number, number];
  /** Linear RGB, as the glTF has it. */
  color: [number, number, number];
  /** Candela. */
  intensity: number;
  /** How far it reaches, metres. */
  range: number;
  /** Source sphere radius, metres. */
  radius: number;
  /** Shadow near plane, metres: what is closer to the light (its bulb, its glass) casts no shadow. */
  near_clip: number;
  /** Spot only: outer cone half-angle (radians) and the share of it that is penumbra. */
  angle?: number;
  penumbra?: number;
  /** Texels a side of the light's shadow patch, fixed: about the same texel width on what each light lights. */
  shadow_resolution: number;
  /** The distance the resolution was chosen for, metres. */
  receiver_distance: number;
}

/** The GPU sky: the Earth's atmosphere as the engine has it, lit by the scene's one directional light. */
export interface SkyDescription {
  sun: {
    /** Degrees above the horizon (negative: below it) and from -Z toward +X. */
    elevation: number;
    azimuth: number;
    /** Linear RGB above the atmosphere. */
    color: [number, number, number];
    /** Lux above the atmosphere, on the scale the scene's lights were authored at. */
    illuminance: number;
    /** Radians. */
    angular_radius: number;
  };
}

/** What tools/bake/lights.ts writes as content/manifest.json. */
export interface Manifest {
  format: 1;
  /** The scene's MTF package, relative to content/. */
  package: string;
  sky: SkyDescription;
  lights: LocalLightDescription[];
  /** World width of a local light's shadow texel on its receivers, metres. */
  shadow_texel: number;
  views: View[];
  /** How many textures the package names: one block file each is fetched at load. */
  textures?: number;
}

export async function loadManifest(base: string): Promise<Manifest> {
  const response = await fetch(`${base}manifest.json`, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`no baked content at ${base}manifest.json (${response.status}). Run the bake: see README.`);
  return response.json();
}
