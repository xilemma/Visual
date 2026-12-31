import { CellField, DEFAULT_FIELD, ZERO_PHASES, advancePhases } from "./color-field.js";
import { PatternField } from "./pattern-field.js";
import { applyRotations, translate, windowFilter, applyProjection } from "./mathnd.js";
import { computeSection, flattenHalfspaces, sliceMesh, transformHalfspaces } from "./slicer.js";
import { DEFAULT_SURFACE, circumradius, surfaceTriangles } from "./surface.js";

// Clamp dt so a backgrounded/throttled tab can't produce one huge angle jump on return.
export const MAX_DT_SECONDS = 0.25;
export const EMIT_INTERVAL_MS = 100;

// Three.js positions use Float32Array. Finite JavaScript numbers can still
// overflow those buffers; omit them rather than drawing infinities or clamping
// points onto a made-up position. Small values that round to zero are safe.
const MAX_FLOAT32 = 3.4028234663852886e38;

export const DEFAULT_SLICE = Object.freeze({
  enabled: false, // draw the exact cross-section
  ghost: 0.3, // brightness of the ordinary projection kept behind it (0 hides it)
  fill: true,
  edges: true,
  vertices: true,
  colorBy: "lean", // lean | facet | flat
  axes: [0, 1, 2], // the coordinate axes spanning the slice; every other coordinate is 0 (Position moves the object through it)
  count: 1, // slices in the stack
  spacing: 0.25, // distance between neighbouring slices along the first depth axis
  depths: [0], // derived from count and spacing: shifts of the object along that axis, one section drawn per entry
  layout: "overlay", // overlay | spread (each slice moved apart along X so they can be compared side by side)
  gap: 3, // distance between slices when spread
  depthColor: false, // tint each slice by its depth instead of by face
});

/** Depths of `count` slices `spacing` apart, centred on 0 (Position sets where the whole stack sits). */
export function stackDepths(count, spacing) {
  const n = Math.max(1, Math.round(count));
  return Array.from({ length: n }, (_, k) => (k - (n - 1) / 2) * spacing);
}

/**
 * The object's rotations followed by the slice frame's. Turning the slice frame by theta is the same as turning everything
 * else by -theta, so slice rows are appended inverted; the whole view (section, shadow, Position) then lives in the slice frame.
 */
export function effectiveRotations(scene) {
  if (!scene.sliceRotations.length) return scene.rotations;
  return [...scene.rotations, ...scene.sliceRotations.map((r) => ({ plane: r.plane, angle: -r.angle }))];
}

/**
 * One exact section per entry of `slice.depths` (empty when slicing is off or the structure cannot be cut). Convex polytopes
 * are cut through their half-spaces; surfaces and curves through their transformed vertices (`moved`). Cached while nothing
 * the sections depend on changes.
 */
export function computeSceneSections(scene, moved) {
  if (!scene.slice.enabled || !scene.sliceAvailable) return [];
  const signature = [
    scene._structureVersion,
    scene.slice.axes.join(),
    scene.slice.depths.join(),
    scene.offset.join(),
    scene.rotations.map((r) => `${r.plane.join(":")}@${r.angle}`).join(),
    scene.sliceRotations.map((r) => `${r.plane.join(":")}@${r.angle}`).join(),
  ].join("|");
  if (scene._sectionCache?.signature === signature) return scene._sectionCache.sections;
  const { axes, depths } = scene.slice;
  const depthAxis = scene.offset.findIndex((_, d) => !axes.includes(d));
  const sections = depths.map((depth) => {
    let section;
    if (scene._halfspaces) {
      const offset = scene.offset.slice();
      if (depthAxis >= 0) offset[depthAxis] += depth;
      section = computeSection(transformHalfspaces(scene._halfspaces, effectiveRotations(scene), offset), { axes, offset });
    } else {
      section = sliceMesh(moved, scene.mesh, scene.edges, { axes, depth });
    }
    return { ...section, depth };
  });
  scene._sectionCache = { signature, sections };
  return sections;
}

/** The per-frame pipeline: rotations -> translation -> focus window -> projection -> renderable points. Null until a structure and recipe exist. */
export function computeFrame(scene) {
  if (!(scene.basePoints.length && scene.projectionRecipe)) return null;
  const chain = effectiveRotations(scene);
  const rotated = chain.length ? applyRotations(scene.basePoints, chain) : scene.basePoints;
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
  const sections = computeSceneSections(scene, moved);
  // Even an empty frame must reach Viewer so a pole/window crossing clears
  // the previous geometry. The next tick recomputes from the unchanged base.
  return {
    points: keptPoints, edges: keptEdges, indices: keptIndices, projected: keptProjected,
    windowPointCount: points.length,
    sections,
    section: sections[0] ?? null,
  };
}

/** Rendering-free scene state and animation clock; Viewer adds Three.js on top and display sync mirrors it. */
export class SceneCore {
  constructor() {
    this.basePoints = [];
    this.edges = [];
    this.labels = null;
    this.halfspaces = null; // plain {normals, offsets, circumradius} for convex polytopes; null otherwise
    this._halfspaces = null; // the same, flattened for the slicer
    this.mesh = null; // plain {kind: "surface", triangles} or {kind: "curve"} for objects cut through their vertices; null otherwise
    this.surface = { ...DEFAULT_SURFACE };
    this.surfaceTriangles = null; // flat index array when the structure has a drawable surface
    this.surfaceRadius = 1; // fixes the surface colour scale and singularity cull size for this structure
    this.field = { ...DEFAULT_FIELD }; // how the surface is coloured, see color-field.js
    this.fieldPhases = { ...ZERO_PHASES }; // the field's own animation state, independent of the transforms
    this.fieldRunning = true;
    this._cells = new CellField();
    this._patterns = new PatternField();
    this._fieldStateListener = null;
    this._lastFieldStateEmit = null;
    this._structureVersion = 0;
    this._sectionCache = null;
    this.slice = { ...DEFAULT_SLICE };
    this._sectionStateListener = null;
    this._lastSectionStateEmit = null;
    this.rotations = []; // each entry: { id, plane: [i, j], speed, angle }
    this.sliceRotations = []; // same shape; turns the slice frame (and so the whole view) instead of the object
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

  setStructure(points, edges, labels, halfspaces = null, mesh = null) {
    this.basePoints = points;
    this.edges = edges || [];
    this.labels = labels || null;
    this.halfspaces = halfspaces || null;
    this._halfspaces = flattenHalfspaces(halfspaces);
    this.mesh = mesh || null;
    this.surfaceTriangles = surfaceTriangles(this.mesh, points.length);
    this.surfaceRadius = circumradius(points);
    this._structureVersion += 1;
    this.resetRotations();
    this.resetFieldAnimation();
  }

  /** Merges in slice options (enabled, ghost, fill, edges, vertices, colorBy, axes, count, spacing, layout, gap, depthColor). */
  setSliceOptions(options) {
    const next = { ...this.slice, ...options };
    // count/spacing define the stack; an explicit `depths` (e.g. from tests or a mirrored state) wins.
    if (!("depths" in options) && ("count" in options || "spacing" in options)) next.depths = stackDepths(next.count, next.spacing);
    this.slice = next;
  }

  /** Merges in surface options (mode, opacity, lighting, colorAxis). */
  setSurfaceOptions(options) {
    this.surface = { ...this.surface, ...options };
  }

  /** Merges in colour-field options (see DEFAULT_FIELD). */
  setFieldOptions(options) {
    this.field = { ...this.field, ...options };
  }

  setFieldRunning(flag) {
    this.fieldRunning = flag;
  }

  setFieldPhases(phases) {
    this.fieldPhases = { ...ZERO_PHASES, ...phases };
  }

  getFieldPhases() {
    return { ...this.fieldPhases };
  }

  resetFieldAnimation() {
    this.fieldPhases = { ...ZERO_PHASES };
  }

  /** True while an animated colour field is on screen. */
  get fieldActive() {
    return this.field.mode !== "gradient" && this.surfaceMode !== "wireframe";
  }

  /** The cell sampler for the current frame, or null for the coordinate gradient. */
  colorField() {
    if (this.field.mode === "gradient" || !this.basePoints.length) return null;
    if (this.field.mode === "pattern") return this._patterns.prepare(this.mesh, this.surfaceRadius, this.field, this.fieldPhases);
    return this._cells.prepare(this.basePoints, this.surfaceRadius, this.field, this.fieldPhases);
  }

  get surfaceAvailable() {
    return this.surfaceTriangles !== null;
  }

  /** The mode actually drawn: objects without surface topology always stay wireframe. */
  get surfaceMode() {
    return this.surfaceTriangles ? this.surface.mode : "wireframe";
  }

  /** True when the current structure can be cut exactly: it carries facet data or a surface/curve mesh. */
  get sliceAvailable() {
    return this._halfspaces !== null || this.mesh !== null;
  }

  /** Replaces points and their matching projection in one render boundary, resetting Position and retaining only valid transform targets. */
  setScene(points, edges, labels, recipe, halfspaces = null, mesh = null) {
    const dimension = points[0]?.length ?? 0;
    this.rotations = this.rotations.filter((rotation) =>
      rotation.plane.every((axis) => Number.isInteger(axis) && axis >= 0 && axis < dimension)
    ).slice(0, dimension);
    this.sliceRotations = this.sliceRotations.filter((rotation) =>
      rotation.plane.every((axis) => Number.isInteger(axis) && axis >= 0 && axis < dimension)
    ).slice(0, dimension);
    this.setOffset(Array(dimension).fill(0));
    // Dynamic dispatch keeps Viewer's per-point colors synchronized with the new structure.
    this.setStructure(points, edges, labels, halfspaces, mesh);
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

  /** Like setRotations() for the slice frame's rows (plane rotations only; ids must differ from the object rows'). */
  setSliceRotations(rotations) {
    const prevAngles = new Map(this.sliceRotations.map((r) => [r.id, r.angle]));
    this.sliceRotations = rotations.map((r) => ({ ...r, angle: prevAngles.get(r.id) ?? 0 }));
  }

  /** One-shot override of a single row's live angle (radians) -- bypasses setRotations()'s angle-preserving merge. */
  setRotationAngle(id, radians) {
    const r = this.rotations.find((row) => row.id === id) ?? this.sliceRotations.find((row) => row.id === id);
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
    return new Map([...this.rotations, ...this.sliceRotations].map((r) => [r.id, r.angle]));
  }

  /** Subscribe to lightweight live transform-phase snapshots (emitted at most 10 times/second). */
  setTransformStateListener(listener) {
    this._transformStateListener = listener;
  }

  /** Subscribe to live section statistics (emitted at most 10 times/second): { enabled, available, empty, kind, faces, edges, vertices, volume, curves, length } for the first section. */
  setSectionStateListener(listener) {
    this._sectionStateListener = listener;
  }

  /** Subscribe to live { visible, total } focus-window counts (emitted at most 10 times/second). */
  setWindowStateListener(listener) {
    this._windowStateListener = listener;
  }

  /** Subscribe to live colour-field phases while the field animates (emitted at most 10 times/second). */
  setFieldStateListener(listener) {
    this._fieldStateListener = listener;
  }

  /** Snaps every rotation plane back to angle 0 (the just-generated/just-reset pose). */
  resetRotations() {
    for (const r of [...this.rotations, ...this.sliceRotations]) r.angle = 0;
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
      for (const r of [...this.rotations, ...this.sliceRotations]) r.angle += r.speed * dt;
      if (
        this._transformStateListener &&
        (this._lastTransformStateEmit == null || now - this._lastTransformStateEmit >= EMIT_INTERVAL_MS)
      ) {
        this._lastTransformStateEmit = now;
        this._transformStateListener(this.getRotationAngles());
      }
    }

    if (this.fieldRunning && this.fieldActive) {
      this.fieldPhases = advancePhases(this.fieldPhases, this.field, dt);
      if (
        this._fieldStateListener &&
        (this._lastFieldStateEmit == null || now - this._lastFieldStateEmit >= EMIT_INTERVAL_MS)
      ) {
        this._lastFieldStateEmit = now;
        this._fieldStateListener(this.getFieldPhases());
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
    if (
      this._sectionStateListener &&
      (this._lastSectionStateEmit == null || now - this._lastSectionStateEmit >= EMIT_INTERVAL_MS)
    ) {
      this._lastSectionStateEmit = now;
      const section = frame.section;
      this._sectionStateListener({
        enabled: this.slice.enabled,
        available: this.sliceAvailable,
        empty: !section || section.empty,
        kind: section?.kind ?? "solid",
        curves: section?.curves ?? 0,
        length: section?.length ?? 0,
        faces: section?.counts.faces ?? 0,
        edges: section?.counts.edges ?? 0,
        vertices: section?.counts.vertices ?? 0,
        volume: section?.volume ?? 0,
      });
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
