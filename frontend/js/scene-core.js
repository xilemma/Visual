import { applyRotations, translate, windowFilter, applyProjection } from "./mathnd.js";

// Clamp dt so a backgrounded/throttled tab can't produce one huge angle jump on return.
export const MAX_DT_SECONDS = 0.25;
export const EMIT_INTERVAL_MS = 100;

// Three.js positions use Float32Array. Finite JavaScript numbers can still
// overflow those buffers; omit them rather than drawing infinities or clamping
// points onto a made-up position. Small values that round to zero are safe.
const MAX_FLOAT32 = 3.4028234663852886e38;

/** The per-frame pipeline: rotations -> translation -> focus window -> projection -> renderable points. Null until a structure and recipe exist. */
export function computeFrame(scene) {
  if (!(scene.basePoints.length && scene.projectionRecipe)) return null;
  const rotated = scene.rotations.length ? applyRotations(scene.basePoints, scene.rotations) : scene.basePoints;
  const moved = scene.offset.some((v) => v !== 0) ? translate(rotated, scene.offset) : rotated;
  const { points, edges, indices } = windowFilter(moved, scene.edges, scene.windowRadius);
  const projected = applyProjection(points, scene.projectionRecipe);
  const keptPoints = [];
  const keptProjected = [];
  const keptIndices = [];
  const remap = new Array(points.length).fill(-1);
  for (let i = 0; i < projected.length; i++) {
    const p = projected[i];
    if (!p.every((coordinate) => Number.isFinite(coordinate) && Math.abs(coordinate) <= MAX_FLOAT32)) continue;
    remap[i] = keptPoints.length;
    keptPoints.push(points[i]);
    keptProjected.push(p);
    keptIndices.push(indices[i]);
  }
  const keptEdges = [];
  for (const [a, b] of edges) {
    if (remap[a] !== -1 && remap[b] !== -1) keptEdges.push([remap[a], remap[b]]);
  }
  // Even an empty frame must reach Viewer so a pole/window crossing clears
  // the previous geometry. The next tick recomputes from the unchanged base.
  return {
    points: keptPoints, edges: keptEdges, indices: keptIndices, projected: keptProjected,
    windowPointCount: points.length,
  };
}

/** Rendering-free scene state and animation clock; Viewer adds Three.js on top and display sync mirrors it. */
export class SceneCore {
  constructor() {
    this.basePoints = [];
    this.edges = [];
    this.labels = null;
    this.rotations = []; // each entry: { id, plane: [i, j], speed, angle }
    this.offset = []; // N-D translation offset, added after rotation, before projection
    this.windowRadius = Infinity; // focus-window clip radius from the origin, after rotation+offset, before projection; Infinity = disabled
    this.animating = true;
    this.projectionRecipe = null;
    this._lastFrameTime = null;
    this._lastTransformStateEmit = null;
    this._transformStateListener = null;
    this._lastWindowStateEmit = null;
    this._windowStateListener = null;
    this._lastTransformed = [];
    this._lastProjected = [];
  }

  setStructure(points, edges, labels) {
    this.basePoints = points;
    this.edges = edges || [];
    this.labels = labels || null;
    this.resetRotations();
  }

  /** Replaces points and their matching projection in one render boundary, resetting Position and retaining only valid transform targets. */
  setScene(points, edges, labels, recipe) {
    const dimension = points[0]?.length ?? 0;
    this.rotations = this.rotations.filter((rotation) =>
      rotation.plane.every((axis) => Number.isInteger(axis) && axis >= 0 && axis < dimension)
    ).slice(0, dimension);
    this.setOffset(Array(dimension).fill(0));
    // Dynamic dispatch keeps Viewer's per-point colors synchronized with the new structure.
    this.setStructure(points, edges, labels);
    this.setProjectionRecipe(recipe);
  }

  setProjectionRecipe(recipe) {
    this.projectionRecipe = recipe;
  }

  /** Merges in new plane/speed config while preserving each row's live angle (matched by id). */
  setRotations(rotations) {
    const prevAngles = new Map(this.rotations.map((r) => [r.id, r.angle]));
    this.rotations = rotations.map((r) => ({ ...r, angle: prevAngles.get(r.id) ?? 0 }));
  }

  /** One-shot override of a single row's live angle (radians) -- bypasses setRotations()'s angle-preserving merge. */
  setRotationAngle(id, radians) {
    const r = this.rotations.find((row) => row.id === id);
    if (r) r.angle = radians;
  }

  setOffset(offset) {
    this.offset = offset;
  }

  /** Sets the focus-window clip radius (Euclidean N-D distance from the origin). Infinity/null/<=0 disables it. */
  setWindowRadius(radius) {
    this.windowRadius = radius == null || !Number.isFinite(radius) || radius <= 0 ? Infinity : radius;
  }

  setAnimating(flag) {
    this.animating = flag;
  }

  /** Current transform phases keyed by stable row id, used to synchronize manual controls when pausing. */
  getRotationAngles() {
    return new Map(this.rotations.map((r) => [r.id, r.angle]));
  }

  /** Subscribe to lightweight live transform-phase snapshots (emitted at most 10 times/second). */
  setTransformStateListener(listener) {
    this._transformStateListener = listener;
  }

  /** Subscribe to live { visible, total } focus-window counts (emitted at most 10 times/second). */
  setWindowStateListener(listener) {
    this._windowStateListener = listener;
  }

  /** Snaps every rotation plane back to angle 0 (the just-generated/just-reset pose). */
  resetRotations() {
    for (const r of this.rotations) r.angle = 0;
  }

  /** Makes the next tick() see dt = 0, e.g. after the loop was suspended. */
  resetClock() {
    this._lastFrameTime = null;
  }

  /** Advances the clock to `now` (ms), emits throttled listener updates, and returns the frame to draw (null if none). */
  tick(now) {
    const dt = this._lastFrameTime != null ? Math.min((now - this._lastFrameTime) / 1000, MAX_DT_SECONDS) : 0;
    this._lastFrameTime = now;

    if (this.animating) {
      for (const r of this.rotations) r.angle += r.speed * dt;
      if (
        this._transformStateListener &&
        (this._lastTransformStateEmit == null || now - this._lastTransformStateEmit >= EMIT_INTERVAL_MS)
      ) {
        this._lastTransformStateEmit = now;
        this._transformStateListener(this.getRotationAngles());
      }
    }

    const frame = computeFrame(this);
    if (!frame) return null;
    if (
      this._windowStateListener &&
      (this._lastWindowStateEmit == null || now - this._lastWindowStateEmit >= EMIT_INTERVAL_MS)
    ) {
      this._lastWindowStateEmit = now;
      this._windowStateListener({ visible: frame.windowPointCount, total: this.basePoints.length });
    }
    this._lastTransformed = frame.points;
    this._lastProjected = frame.projected;
    return frame;
  }

  /** Snapshot of the transformed N-D points and their projection from the most recently ticked frame,
   *  used to send to the /api/metrics endpoint. */
  getSnapshotForMetrics() {
    return { pointsNd: this._lastTransformed, points3d: this._lastProjected };
  }

  /** Same shape as getSnapshotForMetrics() but recomputed from current state, independent of any render loop. */
  computeSnapshot() {
    const frame = computeFrame(this);
    return frame ? { pointsNd: frame.points, points3d: frame.projected } : { pointsNd: [], points3d: [] };
  }
}
