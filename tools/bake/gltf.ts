import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The parts of a glTF document the bake reads. */
export interface Gltf {
  scene?: number;
  scenes: { nodes: number[] }[];
  nodes: GltfNode[];
  meshes: { primitives: { attributes: Record<string, number>; indices?: number; mode?: number; material?: number }[] }[];
  accessors: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string }[];
  bufferViews: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers: { uri?: string; byteLength: number }[];
  materials?: { name?: string }[];
  extensions?: { KHR_lights_punctual?: { lights: GltfLight[] } };
}

export interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  extensions?: { KHR_lights_punctual?: { light: number } };
}

export interface GltfLight {
  name?: string;
  type: 'directional' | 'point' | 'spot';
  color?: number[];
  intensity?: number;
  range?: number;
  spot?: { innerConeAngle?: number; outerConeAngle?: number };
  extras?: { radius?: number; near_clip_distance?: number };
}

/** Column-major 4×4. */
export type Mat4 = number[];

export const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mul(a: Mat4, b: Mat4): Mat4 {
  const r = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) r[c * 4 + row]! += a[k * 4 + row]! * b[c * 4 + k]!;
  return r;
}

export function local(n: GltfNode): Mat4 {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = (n.rotation ?? [0, 0, 0, 1]) as [number, number, number, number];
  const [sx, sy, sz] = (n.scale ?? [1, 1, 1]) as [number, number, number];
  const [tx, ty, tz] = (n.translation ?? [0, 0, 0]) as [number, number, number];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

export function loadGltf(path: string): { gltf: Gltf; buffers: Buffer[] } {
  const gltf = JSON.parse(readFileSync(path, 'utf8')) as Gltf;
  const buffers = gltf.buffers.map(b => {
    if (!b.uri || b.uri.startsWith('data:')) throw new Error(`${path}: only external buffers are read`);
    return readFileSync(join(dirname(path), decodeURIComponent(b.uri)));
  });
  return { gltf, buffers };
}

/** Every node of the default scene with its world matrix, parents before children. */
export function walk(gltf: Gltf, visit: (index: number, node: GltfNode, world: Mat4) => void): void {
  const go = (i: number, parent: Mat4) => {
    const n = gltf.nodes[i]!;
    const world = mul(parent, local(n));
    visit(i, n, world);
    for (const c of n.children ?? []) go(c, world);
  };
  for (const i of gltf.scenes[gltf.scene ?? 0]!.nodes) go(i, IDENTITY);
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** An accessor's elements as numbers, `components` per element (float or unsigned integer data). */
export function readAccessor(gltf: Gltf, buffers: Buffer[], index: number): { data: Float64Array; components: number } {
  const a = gltf.accessors[index]!;
  const components = COMPONENTS[a.type]!;
  const data = new Float64Array(a.count * components);
  if (a.bufferView === undefined) return { data, components };
  const view = gltf.bufferViews[a.bufferView]!;
  const buf = buffers[view.buffer]!;
  const size = ({ 5126: 4, 5125: 4, 5123: 2, 5121: 1 } as Record<number, number>)[a.componentType];
  if (!size) throw new Error(`accessor ${index}: component type ${a.componentType} is not read`);
  const stride = view.byteStride ?? size * components;
  const base = buf.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const dv = new DataView(buf.buffer);
  for (let i = 0; i < a.count; i++) {
    for (let c = 0; c < components; c++) {
      const at = base + i * stride + c * size;
      data[i * components + c] = a.componentType === 5126 ? dv.getFloat32(at, true)
        : a.componentType === 5125 ? dv.getUint32(at, true)
        : a.componentType === 5123 ? dv.getUint16(at, true) : dv.getUint8(at);
    }
  }
  return { data, components };
}

/** Every triangle of the scene in world space: 9 floats a triangle. */
export function worldTriangles(gltf: Gltf, buffers: Buffer[]): Float32Array {
  const parts: Float32Array[] = [];
  let total = 0;
  walk(gltf, (_i, n, w) => {
    if (n.mesh === undefined) return;
    for (const p of gltf.meshes[n.mesh]!.primitives) {
      if ((p.mode ?? 4) !== 4) continue;
      const pos = readAccessor(gltf, buffers, p.attributes.POSITION!).data;
      const count = pos.length / 3;
      const idx = p.indices !== undefined ? readAccessor(gltf, buffers, p.indices).data : Float64Array.from({ length: count }, (_, i) => i);
      const world = new Float32Array(count * 3);
      for (let v = 0; v < count; v++) {
        const x = pos[v * 3]!, y = pos[v * 3 + 1]!, z = pos[v * 3 + 2]!;
        for (let k = 0; k < 3; k++) world[v * 3 + k] = w[k]! * x + w[4 + k]! * y + w[8 + k]! * z + w[12 + k]!;
      }
      const tris = new Float32Array((idx.length / 3) * 9);
      for (let t = 0; t < idx.length; t++) {
        const v = idx[t]!;
        tris[t * 3] = world[v * 3]!; tris[t * 3 + 1] = world[v * 3 + 1]!; tris[t * 3 + 2] = world[v * 3 + 2]!;
      }
      parts.push(tris);
      total += tris.length;
    }
  });
  const out = new Float32Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
