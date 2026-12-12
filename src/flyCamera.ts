import type Engine from '@woosh/meep-engine/src/engine/Engine.js';
import Entity from '@woosh/meep-engine/src/engine/ecs/Entity.js';
import { Transform64 } from '@woosh/meep-engine/src/engine/ecs/transform/Transform64.js';
import { t64_look_rotation } from '@woosh/meep-engine/src/engine/ecs/transform/t64_look_rotation.js';
import { t64_announce_change } from '@woosh/meep-engine/src/engine/ecs/transform/t64_announce_change.js';
import { Camera } from '@woosh/meep-engine/src/engine/graphics/ecs/camera/Camera.js';

export interface View {
  name: string;
  /** Eye, metres, Meep world (+Y up). */
  position: [number, number, number];
  /** Radians; yaw 0 looks along -Z, positive turns toward +X. */
  yaw: number;
  pitch: number;
  /** Vertical field of view, degrees. */
  fov: number;
}

/**
 * A free-flying camera: hold the left or right mouse button and drag to look, WASD to move, Q/E down/up,
 * Shift to go faster, Alt slower, the wheel scales speed. Views glide into place.
 */
export class FlyCamera {
  readonly entity: number;
  private readonly transform = new Transform64();
  private readonly camera = new Camera();
  private readonly keys = new Set<string>();
  private position = [0, 0, 0];
  private yaw = 0;
  private pitch = 0;
  private speed = 8;
  private dragging = false;
  private glide: { from: View; to: View; t: number } | null = null;

  constructor(private readonly engine: Engine, private readonly element: HTMLElement) {
    const ecd = engine.entityManager.dataset!;
    this.camera.active.set(true);
    this.camera.autoClip = false;
    this.camera.clip_near = 0.05;
    this.camera.clip_far = 30_000;
    this.camera.fov.set(60);
    this.entity = new Entity().add(this.transform).add(this.camera).build(ecd);

    element.addEventListener('contextmenu', e => e.preventDefault());
    element.addEventListener('pointerdown', e => {
      if (e.button === 0 || e.button === 2) { this.dragging = true; element.setPointerCapture(e.pointerId); this.glide = null; }
    });
    element.addEventListener('pointerup', e => { this.dragging = false; element.releasePointerCapture(e.pointerId); });
    element.addEventListener('pointermove', e => {
      if (!this.dragging) return;
      this.yaw += e.movementX * 0.0025;
      this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - e.movementY * 0.0025));
    });
    element.addEventListener('wheel', e => {
      this.speed = Math.max(0.5, Math.min(400, this.speed * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    }, { passive: true });
    window.addEventListener('keydown', e => { if (!(e.target instanceof HTMLInputElement)) this.keys.add(e.code); if (/Key[WASDQE]/.test(e.code)) this.glide = null; });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  view(): View {
    return { name: 'current', position: [this.position[0]!, this.position[1]!, this.position[2]!], yaw: this.yaw, pitch: this.pitch, fov: this.camera.fov.getValue() };
  }

  set(view: View): void {
    this.glide = null;
    this.position = [...view.position];
    this.yaw = view.yaw;
    this.pitch = view.pitch;
    this.camera.fov.set(view.fov);
    this.apply();
  }

  /** Move to a view over a couple of seconds. */
  goTo(view: View): void {
    this.glide = { from: this.view(), to: view, t: 0 };
  }

  update(dt: number): void {
    if (this.glide) {
      const g = this.glide;
      g.t = Math.min(1, g.t + dt / 2.5);
      const s = g.t * g.t * (3 - 2 * g.t);
      const lerp = (a: number, b: number) => a + (b - a) * s;
      let dyaw = g.to.yaw - g.from.yaw;
      dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
      this.position = g.from.position.map((v, i) => lerp(v, g.to.position[i]!));
      this.yaw = g.from.yaw + dyaw * s;
      this.pitch = lerp(g.from.pitch, g.to.pitch);
      this.camera.fov.set(lerp(g.from.fov, g.to.fov));
      if (g.t >= 1) this.glide = null;
    } else {
      const k = this.keys;
      const f = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
      const r = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
      const u = (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);
      if (f || r || u) {
        const mult = k.has('ShiftLeft') || k.has('ShiftRight') ? 4 : k.has('AltLeft') ? 0.25 : 1;
        const step = this.speed * mult * dt;
        const [dx, dy, dz] = this.direction();
        const rx = Math.cos(this.yaw), rz = Math.sin(this.yaw);
        this.position[0]! += (dx * f + rx * r) * step;
        this.position[1]! += (dy * f + u) * step;
        this.position[2]! += (dz * f + rz * r) * step;
      }
    }
    this.apply();
  }

  private direction(): [number, number, number] {
    const cp = Math.cos(this.pitch);
    return [Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp];
  }

  private apply(): void {
    const [x, y, z] = this.position as [number, number, number];
    const [dx, dy, dz] = this.direction();
    this.transform.setTranslation(x, y, z);
    t64_look_rotation(this.transform, dx, dy, dz, 0, 1, 0);
    this.transform.updateMatrix();
    t64_announce_change(this.engine.entityManager.dataset!, this.entity);
  }
}
