// Rendering-library-free surface preparation: which triangles are safe to draw and what colour each vertex gets.
// Works on any indexed triangle mesh in any dimension; topology comes from the structure generators.

import { projectionSide } from "./mathnd.js";

export const SURFACE_MODES = ["wireframe", "surface", "hybrid"];

// colorAxis null means "automatic", see defaultColorAxis.
export const DEFAULT_SURFACE = Object.freeze({ mode: "wireframe", opacity: 1, lighting: 0.8, colorAxis: null });

// Diverging scale for a signed coordinate: negative, zero, positive (sRGB).
export const COLOR_STOPS = ["#3987e5", "#a3a29c", "#e66767"];

// Triangles with a longer projected edge than this many structure radii are near-singular sheets.
const MAX_EDGE_RADII = 4;
const DEGENERATE_SINE_SQUARED = 1e-12;
const SHADE_DEPTH = 0.85;
const LIGHT = [0.4, 0.8, 0.5].map((v) => v / Math.hypot(0.4, 0.8, 0.5));
const LUT_STEPS = 512;

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

// Linear-light RGB, which is what vertex colour buffers are expected to hold.
const COLOR_LUT = (() => {
  const stops = COLOR_STOPS.map((hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255));
  const lut = new Float32Array((LUT_STEPS + 1) * 3);
  for (let i = 0; i <= LUT_STEPS; i++) {
    const x = (i / LUT_STEPS) * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(x));
    for (let c = 0; c < 3; c++) lut[3 * i + c] = toLinear(stops[k][c] + (stops[k + 1][c] - stops[k][c]) * (x - k));
  }
  return lut;
})();

/** The fourth axis (W) when there is one, otherwise the last axis. */
export const defaultColorAxis = (dimension) => Math.max(0, Math.min(3, dimension - 1));

/** Largest distance of any point from the origin; fixes the colour scale independently of rotation. */
export function circumradius(points) {
  let largest = 0;
  for (const p of points) largest = Math.max(largest, Math.hypot(...p));
  return largest || 1;
}

/** Flat triangle index array from a structure's mesh, or null when it has no drawable surface. */
export function surfaceTriangles(mesh, vertexCount) {
  if (mesh?.kind !== "surface" || !Array.isArray(mesh.triangles)) return null;
  const valid = (i) => Number.isInteger(i) && i >= 0 && i < vertexCount;
  const flat = [];
  for (const triangle of mesh.triangles) {
    const [a, b, c] = triangle;
    if (valid(a) && valid(b) && valid(c) && a !== b && b !== c && c !== a) flat.push(a, b, c);
  }
  return flat.length ? Uint32Array.from(flat) : null;
}

/**
 * Fixed-size buffers for one mesh, indexed by original vertex so they can go straight to the GPU. Vertices that the
 * focus window or a projection removed are simply left out of `index`; nothing is reallocated between frames.
 */
export class SurfaceBuffers {
  constructor(triangles, vertexCount) {
    this.triangles = triangles;
    this.vertexCount = vertexCount;
    this.positions = new Float32Array(vertexCount * 3);
    this.colors = new Float32Array(vertexCount * 3);
    this.index = new Uint32Array(triangles.length);
    this.indexCount = 0;
    this.dropped = { missing: 0, singular: 0, oversized: 0, degenerate: 0 };
    this._normals = new Float64Array(vertexCount * 3);
    this._slot = new Int32Array(vertexCount);
    this._side = new Int32Array(vertexCount);
    this._scratch = new Float64Array(32);
  }

  /**
   * `frame` is computeFrame's output: transformed N-D `points`, their `projected` positions and original `indices`.
   * `lighting` runs from 0 (flat colour, exactly the scale) to 1 (fully shaded).
   */
  update(frame, recipe, { colorAxis = null, radius = 1, lighting = DEFAULT_SURFACE.lighting } = {}) {
    const { points, projected, indices } = frame;
    const slot = this._slot;
    slot.fill(-1);
    for (let k = 0; k < indices.length; k++) {
      const v = indices[k];
      if (v >= this.vertexCount) continue;
      slot[v] = k;
      this._side[v] = projectionSide(points[k], recipe, this._scratch);
      this.positions.set(projected[k], 3 * v);
    }
    this._buildTriangles(projected, recipe.kind === "matrix" ? Infinity : (MAX_EDGE_RADII * radius) ** 2);
    if (indices.length) this._paint(points, indices, colorAxis, radius, lighting);
  }

  _buildTriangles(projected, maxEdgeSquared) {
    const { triangles, index, dropped } = this;
    const slot = this._slot;
    const side = this._side;
    const normals = this._normals;
    normals.fill(0);
    dropped.missing = dropped.singular = dropped.oversized = dropped.degenerate = 0;
    let count = 0;
    for (let t = 0; t < triangles.length; t += 3) {
      const a = triangles[t];
      const b = triangles[t + 1];
      const c = triangles[t + 2];
      if (slot[a] < 0 || slot[b] < 0 || slot[c] < 0) { dropped.missing++; continue; }
      if (side[a] !== side[b] || side[a] !== side[c]) { dropped.singular++; continue; }
      const p = projected[slot[a]];
      const q = projected[slot[b]];
      const r = projected[slot[c]];
      const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
      const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
      const wx = vx - ux, wy = vy - uy, wz = vz - uz;
      const longest = Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, wx * wx + wy * wy + wz * wz);
      if (longest > maxEdgeSquared) { dropped.oversized++; continue; }
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      if (nx * nx + ny * ny + nz * nz <= DEGENERATE_SINE_SQUARED * longest * longest) { dropped.degenerate++; continue; }
      for (let corner = 0; corner < 3; corner++) {
        const v = triangles[t + corner];
        index[count++] = v;
        const o = 3 * v;
        // Winding says nothing useful where the projection folds (or on a one-sided surface), so align before summing.
        const sign = normals[o] * nx + normals[o + 1] * ny + normals[o + 2] * nz < 0 ? -1 : 1;
        normals[o] += sign * nx;
        normals[o + 1] += sign * ny;
        normals[o + 2] += sign * nz;
      }
    }
    this.indexCount = count;
  }

  // Brightness is computed per vertex from |normal . light|, so both sides light identically and no interpolated
  // normal ever has to pass between two opposite directions.
  _paint(points, indices, colorAxis, radius, lighting) {
    const dimension = points[0].length;
    const axis = colorAxis != null && colorAxis < dimension ? colorAxis : defaultColorAxis(dimension);
    const normals = this._normals;
    const strength = SHADE_DEPTH * Math.min(1, Math.max(0, lighting));
    for (let k = 0; k < indices.length; k++) {
      const v = indices[k];
      if (v >= this.vertexCount) continue;
      const o = 3 * v;
      const length = Math.hypot(normals[o], normals[o + 1], normals[o + 2]);
      const facing = length > 0
        ? Math.abs(normals[o] * LIGHT[0] + normals[o + 1] * LIGHT[1] + normals[o + 2] * LIGHT[2]) / length
        : 0;
      const shade = 1 - strength * (1 - facing);
      const t = Math.min(1, Math.max(-1, points[k][axis] / radius));
      const entry = 3 * Math.round(((t + 1) / 2) * LUT_STEPS);
      for (let c = 0; c < 3; c++) this.colors[o + c] = COLOR_LUT[entry + c] * shade;
    }
  }
}
