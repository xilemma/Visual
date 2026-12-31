// N-D math mirror of ndstudio/projections/methods.py. Finite projections use
// the same formulas; the browser additionally marks unstable divides invalid
// so scene-core can omit them before writing WebGL buffers.

// A relative tolerance makes the pole policy independent of structure scale.
// Each perspective collapse checks its current (already transformed) coordinate.
const PROJECTION_DENOMINATOR_EPSILON = 1e-8;

function unstableProjectionDivide(scale, coordinate, denominator) {
  return !Number.isFinite(denominator) ||
    Math.abs(denominator) <= PROJECTION_DENOMINATOR_EPSILON * Math.max(Math.abs(scale), Math.abs(coordinate));
}

// Keep one output row per input here; computeFrame compacts N-D points, original
// indices, and edges together after it knows which projections can be rendered.
const invalidProjection = () => [NaN, NaN, NaN];

export function rotatePlane(points, i, j, theta) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  // A repeated axis is an intentional dimension probe rather than a plane rotation.
  // It oscillates that coordinate through stretch, collapse, and reflection.
  if (i === j) {
    const factor = c + s;
    return points.map((row) => {
      const copy = row.slice();
      copy[i] = row[i] * factor;
      return copy;
    });
  }
  const out = new Array(points.length);
  for (let p = 0; p < points.length; p++) {
    const row = points[p];
    const copy = row.slice();
    const xi = row[i];
    const xj = row[j];
    copy[i] = xi * c - xj * s;
    copy[j] = xi * s + xj * c;
    out[p] = copy;
  }
  return out;
}

// Each row's own persisted `angle` (not a shared elapsed-time formula) is what
// makes pausing/resuming possible -- see Viewer._loop, which increments it.
export function applyRotations(basePoints, rotations) {
  let pts = basePoints;
  for (const r of rotations) {
    pts = rotatePlane(pts, r.plane[0], r.plane[1], r.angle);
  }
  return pts;
}

// Shifts every point by a fixed N-D vector; applied after rotation, before projection.
export function translate(points, offset) {
  return points.map((p) => p.map((v, i) => v + (offset[i] || 0)));
}

// Keeps only points within `radius` of the origin (Euclidean N-D norm), applied
// after rotation/Position and before projection -- a fixed sphere the object
// rotates/shifts through, rather than a crop that travels with the object.
// Infinity/null radius is a no-op (every point kept). Returns `indices` (each
// kept point's original index) so callers can re-fetch per-point data such as
// color, and `edges` remapped to the new compacted index space (an edge is
// dropped unless both endpoints survive).
export function windowFilter(points, edges, radius) {
  if (radius == null || !Number.isFinite(radius)) {
    return { points, edges, indices: points.map((_, i) => i) };
  }
  const kept = [];
  const indices = [];
  const remap = new Array(points.length).fill(-1);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    let sumSq = 0;
    for (let c = 0; c < p.length; c++) sumSq += p[c] * p[c];
    if (Math.sqrt(sumSq) <= radius) {
      remap[i] = kept.length;
      indices.push(i);
      kept.push(p);
    }
  }
  const keptEdges = [];
  for (const [a, b] of edges) {
    if (remap[a] !== -1 && remap[b] !== -1) keptEdges.push([remap[a], remap[b]]);
  }
  return { points: kept, edges: keptEdges, indices };
}

export function applyMatrixProjection(points, matrix, mean) {
  return points.map((p) => {
    const out = [0, 0, 0];
    for (let r = 0; r < 3; r++) {
      let sum = 0;
      const row = matrix[r];
      for (let c = 0; c < p.length; c++) {
        const centered = mean ? p[c] - mean[c] : p[c];
        sum += row[c] * centered;
      }
      out[r] = sum;
    }
    return out;
  });
}

// Mirrors perspective_project in methods.py: collapse axes n-1..3 in turn.
export function applyPerspective(points, cameraDistance) {
  return points.map((p) => {
    const current = p.slice();
    const n = current.length;
    for (let axis = n - 1; axis >= 3; axis--) {
      const w = current[axis];
      const denominator = cameraDistance - w;
      if (unstableProjectionDivide(cameraDistance, w, denominator)) return invalidProjection();
      const factor = cameraDistance / denominator;
      for (let a = 0; a < axis; a++) current[a] *= factor;
    }
    return [current[0] ?? 0, current[1] ?? 0, current[2] ?? 0];
  });
}

// Mirrors stereographic_project in methods.py.
export function applyStereographic(points, poleAxis, radius) {
  return points.map((p) => {
    const n = p.length;
    const pole = poleAxis < 0 ? n - 1 : poleAxis;
    const w = p[pole];
    const denom = radius - w;
    if (unstableProjectionDivide(radius, w, denom)) return invalidProjection();
    const out = [];
    for (let i = 0; i < n; i++) {
      if (i === pole) continue;
      out.push((radius * p[i]) / denom);
    }
    while (out.length < 3) out.push(0);
    return [out[0], out[1], out[2]];
  });
}

// Which side of each projection divide a point lies on, one bit per divide (0 = in front). A straight
// triangle whose corners disagree crosses a singularity, so its projection is not a triangle at all.
export function projectionSide(point, recipe, scratch) {
  if (recipe.kind === "stereographic") {
    const pole = recipe.pole_axis < 0 ? point.length - 1 : recipe.pole_axis;
    return recipe.radius - point[pole] < 0 ? 1 : 0;
  }
  if (recipe.kind !== "perspective") return 0;
  for (let i = 0; i < point.length; i++) scratch[i] = point[i];
  let sides = 0;
  for (let axis = point.length - 1; axis >= 3; axis--) {
    const denominator = recipe.camera_distance - scratch[axis];
    if (denominator < 0) sides |= 1 << axis;
    const factor = recipe.camera_distance / denominator;
    for (let a = 0; a < axis; a++) scratch[a] *= factor;
  }
  return sides;
}

export function applyProjection(points, recipe) {
  if (!points.length) return [];
  switch (recipe.kind) {
    case "matrix":
      return applyMatrixProjection(points, recipe.matrix, recipe.mean);
    case "perspective":
      return applyPerspective(points, recipe.camera_distance);
    case "stereographic":
      return applyStereographic(points, recipe.pole_axis, recipe.radius);
    default:
      throw new Error(`Unknown projection kind: ${recipe.kind}`);
  }
}
