/**
 * A bounding volume hierarchy over a triangle soup (9 floats a triangle), for casting rays into the scene at bake
 * time. Split at the middle of the longest axis of the centroids' bounds, 4 triangles a leaf; nothing faster is
 * needed for a few hundred thousand rays.
 */
export class TriangleBVH {
  private readonly tris: Float32Array;
  private readonly order: Uint32Array;
  /** Per node: min xyz, max xyz. */
  private bounds: Float32Array;
  /** Per node: left child (inner) or first triangle (leaf); right child (inner) or -count (leaf). */
  private links: Int32Array;
  private nodes = 0;

  constructor(tris: Float32Array) {
    this.tris = tris;
    const n = tris.length / 9;
    this.order = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.order[i] = i;
    const centroids = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) centroids[i * 3 + k] = (tris[i * 9 + k]! + tris[i * 9 + 3 + k]! + tris[i * 9 + 6 + k]!) / 3;
    }
    const capacity = Math.max(1, 2 * Math.ceil(n / 2));
    this.bounds = new Float32Array(capacity * 6);
    this.links = new Int32Array(capacity * 2);
    // iterative build: [node, start, end]
    const stack: [number, number, number][] = [[this.alloc(), 0, n]];
    while (stack.length) {
      const [node, start, end] = stack.pop()!;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity;
      for (let i = start; i < end; i++) {
        const t = this.order[i]!;
        for (let v = 0; v < 3; v++) {
          const x = tris[t * 9 + v * 3]!, y = tris[t * 9 + v * 3 + 1]!, z = tris[t * 9 + v * 3 + 2]!;
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
        }
        const cx = centroids[t * 3]!, cy = centroids[t * 3 + 1]!, cz = centroids[t * 3 + 2]!;
        if (cx < cx0) cx0 = cx; if (cx > cx1) cx1 = cx; if (cy < cy0) cy0 = cy; if (cy > cy1) cy1 = cy; if (cz < cz0) cz0 = cz; if (cz > cz1) cz1 = cz;
      }
      this.bounds.set([x0, y0, z0, x1, y1, z1], node * 6);
      const ex = cx1 - cx0, ey = cy1 - cy0, ez = cz1 - cz0;
      if (end - start <= 4 || Math.max(ex, ey, ez) <= 0) {
        this.links[node * 2] = start;
        this.links[node * 2 + 1] = -(end - start);
        continue;
      }
      const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
      const mid = [cx0 + ex / 2, cy0 + ey / 2, cz0 + ez / 2][axis]!;
      let i = start, j = end - 1;
      while (i <= j) {
        if (centroids[this.order[i]! * 3 + axis]! < mid) i++;
        else { const s = this.order[i]!; this.order[i] = this.order[j]!; this.order[j] = s; j--; }
      }
      if (i === start || i === end) i = (start + end) >> 1;
      const left = this.alloc(), right = this.alloc();
      this.links[node * 2] = left;
      this.links[node * 2 + 1] = right;
      stack.push([left, start, i], [right, i, end]);
    }
  }

  private alloc(): number {
    if (this.nodes * 6 >= this.bounds.length) {
      const b = new Float32Array(this.bounds.length * 2); b.set(this.bounds); this.bounds = b;
      const l = new Int32Array(this.links.length * 2); l.set(this.links); this.links = l;
    }
    return this.nodes++;
  }

  /** Distance along the unit direction to the nearest triangle (either side) within `far`, or Infinity. */
  cast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, far: number): number {
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    let best = far;
    const stack = [0];
    const b = this.bounds, links = this.links, tris = this.tris, order = this.order;
    while (stack.length) {
      const node = stack.pop()!;
      const o = node * 6;
      let tx0 = (b[o]! - ox) * ix, tx1 = (b[o + 3]! - ox) * ix; if (tx0 > tx1) { const s = tx0; tx0 = tx1; tx1 = s; }
      let ty0 = (b[o + 1]! - oy) * iy, ty1 = (b[o + 4]! - oy) * iy; if (ty0 > ty1) { const s = ty0; ty0 = ty1; ty1 = s; }
      let tz0 = (b[o + 2]! - oz) * iz, tz1 = (b[o + 5]! - oz) * iz; if (tz0 > tz1) { const s = tz0; tz0 = tz1; tz1 = s; }
      const enter = Math.max(tx0, ty0, tz0, 0), exit = Math.min(tx1, ty1, tz1, best);
      if (enter > exit) continue;
      const a = links[node * 2]!, c = links[node * 2 + 1]!;
      if (c >= 0) { stack.push(a, c); continue; }
      for (let i = a; i < a - c; i++) {
        const t = order[i]! * 9;
        // Möller–Trumbore
        const e1x = tris[t + 3]! - tris[t]!, e1y = tris[t + 4]! - tris[t + 1]!, e1z = tris[t + 5]! - tris[t + 2]!;
        const e2x = tris[t + 6]! - tris[t]!, e2y = tris[t + 7]! - tris[t + 1]!, e2z = tris[t + 8]! - tris[t + 2]!;
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const sx = ox - tris[t]!, sy = oy - tris[t + 1]!, sz = oz - tris[t + 2]!;
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (d > 1e-5 && d < best) best = d;
      }
    }
    return best < far ? best : Infinity;
  }
}
