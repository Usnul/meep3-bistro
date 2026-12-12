import type { Scene } from '@woosh/meep-engine/src/shade/renderer/scene/Scene.js';
import { Transform64 } from '@woosh/meep-engine/src/engine/ecs/transform/Transform64.js';
import { t64_look_rotation } from '@woosh/meep-engine/src/engine/ecs/transform/t64_look_rotation.js';
import { PointLight } from '@woosh/meep-engine/src/shade/renderer/light/model/PointLight.js';
import { SpotLight } from '@woosh/meep-engine/src/shade/renderer/light/model/SpotLight.js';
import { place_light } from '@woosh/meep-engine/src/shade/renderer/light/place_light.js';
import type { LocalLightDescription } from './manifest.ts';

/** Aim a transform along a unit direction; a vertical one needs an up that is not itself. */
function aim(t: Transform64, [x, y, z]: readonly number[]): void {
  const up: [number, number, number] = Math.abs(y!) > 0.99 ? [0, 0, 1] : [0, 1, 0];
  t64_look_rotation(t, x!, y!, z!, ...up);
}

/**
 * The point and spot lights, as Shade's own lights: the ECS light component has no shadow near clip, and the scene's
 * lanterns and bulbs need theirs (the light sits inside its glass). Every one casts a shadow that is drawn once and
 * kept (the scene is static: nothing moves under a light), into a patch of the atlas of the side the bake chose for
 * it.
 *
 * Place them after the geometry: a shadow that is not refreshed automatically is drawn from what is in the scene
 * when it is first drawn.
 */
export function addLocalLights(scene: Scene, lights: LocalLightDescription[]): (PointLight | SpotLight)[] {
  return lights.map(d => {
    const light = d.type === 'spot' ? new SpotLight() : new PointLight();
    light.name = d.name;
    light.color.setRGB(...d.color);
    light.intensity = d.intensity;
    light.distance = d.range;
    light.radius = d.radius;
    light.near_clip_distance = d.near_clip;
    if (light instanceof SpotLight) {
      light.angle = d.angle ?? Math.PI / 4;
      light.penumbra = d.penumbra ?? 0;
    }
    light.casts_shadow = true;
    light.shadow_refresh_automatic = false;
    light.shadow_resolution_pinned = true;
    light.shadow_resolution = d.shadow_resolution;

    const t = light.transform;
    t.setTranslation(...d.position);
    if (d.direction) aim(t, d.direction);
    t.updateMatrix();
    place_light(scene, light);
    return light;
  });
}
