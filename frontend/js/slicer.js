// Exact cross-sections of convex N-D polytopes by 3-D coordinate subspaces.
//
// A polytope is stored as half-spaces {x : a_k . x <= b_k} (a_k unit, polytope centred on the origin, `circumradius` bounds
// |x|). The browser applies the same transform chain as the point pipeline (plane rotations, axis scales, Position) to the
// half-spaces instead of the points, then cuts with the subspace spanned by three coordinate axes (the rest set to 0):
//
//     a . (t, 0) <= b'   with   b' = b + a' . offset         (a' = transformed normal)
//
// i.e. an m x n problem collapses to m planes in 3-D whatever n is. Each plane's face of the section is that plane clipped by
// every other plane. Python mirror/oracle: tests/test_halfspaces.py (SciPy HalfspaceIntersection).

const EPS = 1e-9;
// Axis-scale rows pass through factor 0 (a deliberate collapse probe). Clamp so normals stay finite; the section there is a
// vanishingly thin sliver anyway.
const MIN_SCALE_FACTOR = 1e-4;
const VERTEX_TOLERANCE = 1e-7;
const PLANE_TOLERANCE = 1e-8;
// Planes whose unit normals have a larger dot product than this are clipped first (see computeSection).
const NEIGHBOUR_DOT = 0.3;

/** Plain {normals: number[][], offsets: number[], circumradius} -> flat typed arrays; null for missing/invalid input. */
export function flattenHalfspaces(raw) {
  if (!raw || !Array.isArray(raw.normals) || !Array.isArray(raw.offsets)) return null;
  const m = raw.offsets.length;
  const n = m ? raw.normals[0].length : 0;
  if (!m || !n || raw.normals.length !== m) return null;
  const a = new Float64Array(m * n);
  for (let k = 0; k < m; k++) a.set(raw.normals[k], k * n);
  return { n, m, a, b: Float64Array.from(raw.offsets), circumradius: Number(raw.circumradius) };
}

/**
 * Applies the object transforms to the half-spaces (the dual action of what applyRotations/translate do to points).
 * Rotations act on normals exactly as on points; an axis scale by f divides that normal component by f; a translation by
 * `offset` raises every bound by a . offset. `circumradius` grows with any scale above 1 so the bounding ball stays valid.
 */
export function transformHalfspaces(hs, rotations, offset) {
  const { n, m, circumradius } = hs;
  const a = Float64Array.from(hs.a);
  const b = Float64Array.from(hs.b);
  let radius = circumradius;
  for (const r of rotations) {
    const i = r.plane[0];
    const j = r.plane[1];
    const c = Math.cos(r.angle);
    const s = Math.sin(r.angle);
    if (i === j) {
      let factor = c + s;
      if (Math.abs(factor) < MIN_SCALE_FACTOR) factor = factor < 0 ? -MIN_SCALE_FACTOR : MIN_SCALE_FACTOR;
      for (let k = 0; k < m; k++) a[k * n + i] /= factor;
      radius *= Math.max(1, Math.abs(factor));
    } else {
      for (let k = 0; k < m; k++) {
        const xi = a[k * n + i];
        const xj = a[k * n + j];
        a[k * n + i] = xi * c - xj * s;
        a[k * n + j] = xi * s + xj * c;
      }
    }
  }
  for (let k = 0; k < m; k++) {
    let dot = 0;
    for (let d = 0; d < n; d++) dot += a[k * n + d] * (offset[d] || 0);
    b[k] += dot;
  }
  return { n, m, a, b, circumradius: radius };
}

// Every section, solid or curve, has the same shape so one renderer and one readout serve them all. `kind` is "solid"
// (convex polytope: faces, edges, vertices, volume), "curves" (a surface cut into polylines) or "points" (a curve cut into points).
const EMPTY_SECTION = (kind = "solid") => ({
  empty: true, kind, faces: [], vertices: new Float64Array(0), edges: new Uint32Array(0),
  volume: 0, curves: 0, length: 0, counts: { vertices: 0, edges: 0, faces: 0 },
});

// Sutherland-Hodgman against one half-space with unit normal (nx,ny,nz): keep points with n.p - d <= tol.
function clipPolygon(src, count, dst, nx, ny, nz, d, tol) {
  let out = 0;
  for (let k = 0; k < count; k++) {
    const k2 = k + 1 === count ? 0 : k + 1;
    const px = src[3 * k], py = src[3 * k + 1], pz = src[3 * k + 2];
    const qx = src[3 * k2], qy = src[3 * k2 + 1], qz = src[3 * k2 + 2];
    const dp = nx * px + ny * py + nz * pz - d;
    const dq = nx * qx + ny * qy + nz * qz - d;
    const pin = dp <= tol;
    const qin = dq <= tol;
    if (pin) {
      dst[3 * out] = px; dst[3 * out + 1] = py; dst[3 * out + 2] = pz;
      out++;
    }
    if (pin !== qin) {
      const t = Math.min(1, Math.max(0, dp / (dp - dq)));
      dst[3 * out] = px + t * (qx - px);
      dst[3 * out + 1] = py + t * (qy - py);
      dst[3 * out + 2] = pz + t * (qz - pz);
      out++;
    }
  }
  return out;
}

/** Merges nearly coincident points through a spatial hash, so shared polytope vertices get one index. */
class VertexPool {
  constructor(tolerance) {
    this.tol2 = tolerance * tolerance;
    this.cell = tolerance * 8;
    this.cells = new Map();
    this.coords = [];
  }

  add(x, y, z) {
    const ix = Math.floor(x / this.cell), iy = Math.floor(y / this.cell), iz = Math.floor(z / this.cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = this.cells.get(`${ix + dx},${iy + dy},${iz + dz}`);
          if (!bucket) continue;
          for (const index of bucket) {
            const ex = this.coords[3 * index] - x, ey = this.coords[3 * index + 1] - y, ez = this.coords[3 * index + 2] - z;
            if (ex * ex + ey * ey + ez * ez <= this.tol2) return index;
          }
        }
      }
    }
    const index = this.coords.length / 3;
    this.coords.push(x, y, z);
    const key = `${ix},${iy},${iz}`;
    if (this.cells.has(key)) this.cells.get(key).push(index);
    else this.cells.set(key, [index]);
    return index;
  }
}

/**
 * The exact section of a transformed polytope (see transformHalfspaces) by the coordinate subspace through `axes` (the other
 * coordinates are 0). `offset` is the N-D translation already folded into T.b; it locates the polytope's bounding ball,
 * which lets planes that cannot touch the section be skipped.
 *
 * Returns { empty, faces, vertices (flat xyz), edges (flat index pairs), volume, counts }. Each face is
 * { facet, verts (vertex indices, cyclic), normal (unit 3-D outward), distance (plane to origin), area, lean, hidden, merged }:
 * `lean` is how fast the face slides along its normal per unit of the first hidden axis' Position (+ = grows), `hidden` the
 * fraction of the facet's 4-D normal lying outside the slice (1 = the facet is parallel to the slice, 0 = it contains the hidden axis).
 */
export function computeSection(T, { axes = [0, 1, 2], offset = [] } = {}) {
  const { n, m, a, b, circumradius } = T;
  const [ax0, ax1, ax2] = axes;
  const inSlice = new Uint8Array(n);
  for (const axis of axes) inSlice[axis] = 1;
  const hiddenAxes = [];
  let delta2 = 0;
  for (let d = 0; d < n; d++) {
    if (inSlice[d]) continue;
    hiddenAxes.push(d);
    delta2 += (offset[d] || 0) ** 2;
  }
  if (!(circumradius * circumradius > delta2)) return EMPTY_SECTION();
  const radius = Math.sqrt(circumradius * circumradius - delta2) * (1 + 1e-9) + 1e-9;
  const cx = offset[ax0] || 0, cy = offset[ax1] || 0, cz = offset[ax2] || 0;

  const active = [];
  const ux = new Float64Array(m), uy = new Float64Array(m), uz = new Float64Array(m);
  const dist = new Float64Array(m), len = new Float64Array(m);
  for (let k = 0; k < m; k++) {
    const nx = a[k * n + ax0], ny = a[k * n + ax1], nz = a[k * n + ax2];
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-12) {
      // The facet is parallel to the slice: it either contains all of it or none of it.
      if (b[k] < -EPS) return EMPTY_SECTION();
      continue;
    }
    ux[k] = nx / l; uy[k] = ny / l; uz[k] = nz / l; len[k] = l;
    dist[k] = b[k] / l;
    const fromCenter = dist[k] - (ux[k] * cx + uy[k] * cy + uz[k] * cz);
    if (fromCenter >= radius - 1e-12) continue; // the whole ball is inside this half-space
    if (fromCenter < -radius - EPS) return EMPTY_SECTION(); // the whole ball is outside it
    active.push(k);
  }
  if (active.length < 4) return EMPTY_SECTION();

  const capacity = 3 * (active.length + 8);
  let bufA = new Float64Array(capacity);
  let bufB = new Float64Array(capacity);
  const faces = [];
  const polys = [];
  const pool = new VertexPool(VERTEX_TOLERANCE * Math.max(1, radius));
  const areaFloor = 1e-10 * Math.max(1, radius * radius);

  for (const k of active) {
    const nx = ux[k], ny = uy[k], nz = uz[k];
    // Orthonormal basis (e1, e2) of the plane with e1 x e2 = n, so clipped polygons stay counter-clockwise from outside.
    let e1x, e1y, e1z;
    if (Math.abs(nx) < 0.9) { e1x = 0; e1y = nz; e1z = -ny; } else { e1x = -nz; e1y = 0; e1z = nx; }
    const l1 = Math.hypot(e1x, e1y, e1z);
    e1x /= l1; e1y /= l1; e1z /= l1;
    const e2x = ny * e1z - nz * e1y, e2y = nz * e1x - nx * e1z, e2z = nx * e1y - ny * e1x;
    // Start from a square around the ball centre's foot on the plane; it contains every point of plane ∩ ball.
    const fromCenter = dist[k] - (nx * cx + ny * cy + nz * cz);
    const fx = cx + nx * fromCenter, fy = cy + ny * fromCenter, fz = cz + nz * fromCenter;
    const S = radius * 1.05 + 1e-6;
    const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
    for (let q = 0; q < 4; q++) {
      const [u, v] = corners[q];
      bufA[3 * q] = fx + S * (u * e1x + v * e2x);
      bufA[3 * q + 1] = fy + S * (u * e1y + v * e2y);
      bufA[3 * q + 2] = fz + S * (u * e1z + v * e2z);
    }
    let count = 4;
    // Clip against planes facing roughly the same way first: they are the face's neighbours and shrink the polygon to
    // nearly its final size. The rest are then rejected cheaply whenever the whole (shrunken) polygon already lies inside.
    for (const j of active) {
      if (j === k || nx * ux[j] + ny * uy[j] + nz * uz[j] <= NEIGHBOUR_DOT) continue;
      count = clipPolygon(bufA, count, bufB, ux[j], uy[j], uz[j], dist[j], EPS);
      [bufA, bufB] = [bufB, bufA];
      if (count < 3) break;
    }
    if (count < 3) continue;
    let gx = 0, gy = 0, gz = 0;
    for (let q = 0; q < count; q++) {
      gx += bufA[3 * q]; gy += bufA[3 * q + 1]; gz += bufA[3 * q + 2];
    }
    gx /= count; gy /= count; gz /= count;
    let reach = 0;
    for (let q = 0; q < count; q++) {
      reach = Math.max(reach, Math.hypot(bufA[3 * q] - gx, bufA[3 * q + 1] - gy, bufA[3 * q + 2] - gz));
    }
    for (const j of active) {
      if (j === k || nx * ux[j] + ny * uy[j] + nz * uz[j] > NEIGHBOUR_DOT) continue;
      // The polygon only shrinks from here, so the ball around its current centre stays a valid bound.
      if (ux[j] * gx + uy[j] * gy + uz[j] * gz - dist[j] + reach <= EPS) continue;
      count = clipPolygon(bufA, count, bufB, ux[j], uy[j], uz[j], dist[j], EPS);
      [bufA, bufB] = [bufB, bufA];
      if (count < 3) break;
    }
    if (count < 3) continue;

    let area = 0;
    for (let q = 1; q + 1 < count; q++) {
      const ax = bufA[3 * q] - bufA[0], ay = bufA[3 * q + 1] - bufA[1], az = bufA[3 * q + 2] - bufA[2];
      const bx = bufA[3 * q + 3] - bufA[0], by = bufA[3 * q + 4] - bufA[1], bz = bufA[3 * q + 5] - bufA[2];
      area += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    }
    if (area < areaFloor) continue;

    let hiddenSq = 0;
    for (const h of hiddenAxes) hiddenSq += a[k * n + h] ** 2;
    const lean = hiddenAxes.length ? a[k * n + hiddenAxes[0]] / len[k] : 0;
    const hidden = Math.sqrt(hiddenSq / (hiddenSq + len[k] * len[k]));

    // Different facets can land on the same 3-D plane (the slice sits exactly on a ridge between cells, as in symmetric
    // slices). Keep one face and average what it reports about the facets behind it, so a tie reads as neutral rather than
    // arbitrarily picking a side.
    const twin = faces.find(
      (f) => nx * f.normal[0] + ny * f.normal[1] + nz * f.normal[2] > 1 - 1e-10 && Math.abs(dist[k] - f.distance) < PLANE_TOLERANCE
    );
    if (twin) {
      twin.lean = (twin.lean * twin.merged + lean) / (twin.merged + 1);
      twin.hidden = (twin.hidden * twin.merged + hidden) / (twin.merged + 1);
      twin.merged += 1;
      continue;
    }

    const verts = [];
    for (let q = 0; q < count; q++) {
      const v = pool.add(bufA[3 * q], bufA[3 * q + 1], bufA[3 * q + 2]);
      if (verts[verts.length - 1] !== v) verts.push(v);
    }
    while (verts.length > 1 && verts[0] === verts[verts.length - 1]) verts.pop();
    if (verts.length < 3) continue;
    faces.push({
      facet: k,
      verts,
      normal: [nx, ny, nz],
      distance: dist[k],
      area,
      lean,
      hidden,
      merged: 1,
    });
    polys.push(verts);
  }

  if (faces.length < 4) return EMPTY_SECTION();

  const edgeSet = new Set();
  const edges = [];
  for (const verts of polys) {
    for (let q = 0; q < verts.length; q++) {
      const p = verts[q];
      const r = verts[(q + 1) % verts.length];
      const lo = Math.min(p, r), hi = Math.max(p, r);
      const key = lo * 262144 + hi;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push(lo, hi);
      }
    }
  }
  let volume = 0;
  for (const f of faces) volume += (f.area * f.distance) / 3;
  const vertexCount = pool.coords.length / 3;
  return {
    empty: false,
    kind: "solid",
    faces,
    vertices: Float64Array.from(pool.coords),
    edges: Uint32Array.from(edges),
    volume,
    curves: 0,
    length: 0,
    counts: { vertices: vertexCount, edges: edges.length / 2, faces: faces.length },
  };
}

/**
 * Cuts a transformed N-D surface or curve with the hyperplane where the single coordinate outside `axes` is 0.
 * `points` are the already transformed vertices (rotations and Position applied); `depth` shifts the object along that
 * coordinate, so a stack of slices is just a list of depths. `mesh.kind` is "surface" (cut every triangle: a segment per
 * triangle, joined into curves) or "curve" (cut every edge of `edges`: points). A vertex exactly on the hyperplane counts as
 * on the positive side, which keeps shared vertices consistent between neighbouring triangles.
 *
 * Returns the common section shape with `curves` (connected polylines) and `length` (total arc length) filled in.
 */
export function sliceMesh(points, mesh, edges, { axes = [0, 1, 2], depth = 0 } = {}) {
  const kind = mesh?.kind === "curve" ? "points" : "curves";
  const count = points.length;
  const n = count ? points[0].length : 0;
  const hidden = [];
  for (let d = 0; d < n; d++) if (!axes.includes(d)) hidden.push(d);
  // Cutting by one hyperplane needs exactly one coordinate to spare; the surfaces here live in 4-D.
  if (!count || hidden.length !== 1) return EMPTY_SECTION(kind);
  const h = hidden[0];
  const s = new Float64Array(count);
  const above = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    s[i] = points[i][h] + depth;
    above[i] = s[i] > -1e-12 ? 1 : 0;
  }

  const pool = new VertexPool(1e-7);
  const crossings = new Map();
  const cross = (a, b) => {
    const key = a < b ? a * count + b : b * count + a;
    let index = crossings.get(key);
    if (index === undefined) {
      const t = Math.min(1, Math.max(0, s[a] / (s[a] - s[b])));
      const p = points[a];
      const q = points[b];
      index = pool.add(
        p[axes[0]] + t * (q[axes[0]] - p[axes[0]]),
        p[axes[1]] + t * (q[axes[1]] - p[axes[1]]),
        p[axes[2]] + t * (q[axes[2]] - p[axes[2]])
      );
      crossings.set(key, index);
    }
    return index;
  };

  const segments = [];
  if (kind === "curves") {
    for (const [a, b, c] of mesh.triangles || []) {
      const total = above[a] + above[b] + above[c];
      if (total === 0 || total === 3) continue;
      const ends = [];
      if (above[a] !== above[b]) ends.push(cross(a, b));
      if (above[b] !== above[c]) ends.push(cross(b, c));
      if (above[c] !== above[a]) ends.push(cross(c, a));
      if (ends[0] !== ends[1]) segments.push(ends[0], ends[1]);
    }
  } else {
    for (const [a, b] of edges || []) if (above[a] !== above[b]) cross(a, b);
  }

  const vertexCount = pool.coords.length / 3;
  if (!vertexCount) return EMPTY_SECTION(kind);

  // Connected components of the polyline graph, and total arc length.
  const parent = Array.from({ length: vertexCount }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const touched = new Set();
  let length = 0;
  const c = pool.coords;
  for (let k = 0; k < segments.length; k += 2) {
    const p = segments[k];
    const q = segments[k + 1];
    parent[find(p)] = find(q);
    touched.add(p);
    touched.add(q);
    length += Math.hypot(c[3 * p] - c[3 * q], c[3 * p + 1] - c[3 * q + 1], c[3 * p + 2] - c[3 * q + 2]);
  }
  const curves = new Set([...touched].map(find)).size;
  return {
    empty: false,
    kind,
    faces: [],
    vertices: Float64Array.from(pool.coords),
    edges: Uint32Array.from(segments),
    volume: 0,
    curves,
    length,
    counts: { vertices: vertexCount, edges: segments.length / 2, faces: 0 },
  };
}
