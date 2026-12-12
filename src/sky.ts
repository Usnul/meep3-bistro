import type Engine from '@woosh/meep-engine/src/engine/Engine.js';
import type { Scene } from '@woosh/meep-engine/src/shade/renderer/scene/Scene.js';
import Entity from '@woosh/meep-engine/src/engine/ecs/Entity.js';
import { Transform64 } from '@woosh/meep-engine/src/engine/ecs/transform/Transform64.js';
import { t64_look_rotation } from '@woosh/meep-engine/src/engine/ecs/transform/t64_look_rotation.js';
import { t64_announce_change } from '@woosh/meep-engine/src/engine/ecs/transform/t64_announce_change.js';
import { Light } from '@woosh/meep-engine/src/engine/graphics/ecs/light/Light.js';
import type { SkyDescription } from './manifest.ts';

/** Unit vector the light travels along, from where it stands in the sky (degrees: elevation above the horizon, azimuth from -Z toward +X). */
export function sunDirection(elevation: number, azimuth: number): [number, number, number] {
  const e = elevation * Math.PI / 180, a = azimuth * Math.PI / 180;
  // toward the light, then reversed
  return [-Math.cos(e) * Math.sin(a), -Math.sin(e), Math.cos(e) * Math.cos(a)];
}

/**
 * The GPU sky (Hillaire 2020) is the only environment: no environment map is set, so the sky's own IBL lights the
 * scene indirectly and its sky-view LUT is the background. The directional light is the scene's first, which also
 * drives the scattering; the renderer dims it by the atmosphere's transmittance where the scene is, so a sun under
 * the horizon lights the sky and not the street.
 */
export class Sky {
  private readonly transform = new Transform64();
  private readonly light = new Light();
  private readonly entity: number;

  constructor(private readonly engine: Engine, private readonly scene: Scene, description: SkyDescription) {
    this.light.type.set(Light.Type.DIRECTION);
    this.entity = new Entity().add(this.light).add(this.transform).build(engine.entityManager.dataset!);
    this.configure(description);
  }

  configure(d: SkyDescription): void {
    const a = this.scene.atmosphere;
    a.enabled = true;
    a.invalidate();
    this.light.color.setRGB(...d.sun.color);
    this.light.intensity.set(d.sun.illuminance);
    this.light.radius.set(d.sun.angular_radius);
    // under the horizon the light reaches nothing, and its shadow would only cost
    this.light.castShadow.set(d.sun.elevation > 0);
    const [x, y, z] = sunDirection(d.sun.elevation, d.sun.azimuth);
    this.transform.setTranslation(0, 100, 0);
    t64_look_rotation(this.transform, x, y, z, 0, 1, 0);
    this.transform.updateMatrix();
    t64_announce_change(this.engine.entityManager.dataset!, this.entity);
  }
}
