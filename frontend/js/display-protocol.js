// Shared vocabulary for the controller page (main.js) and the detached display page (display.js).
// Messages travel over one same-origin BroadcastChannel as structured clones: plain data only, and unlike JSON, Infinity survives.

// v2 added the atomic setScene operation, v3 surface options and v4 colour fields. Older open windows must not attach and
// silently ignore them; reopening the named display loads this matching protocol.
export const CHANNEL_NAME = "ndstudio-display-v4";
export const PROTOCOL_VERSION = 4;
export const WINDOW_NAME = "ndstudio-display";
// One popup opening keeps this token in its URL across reloads; separately opened displays have a different identity.
export const DISPLAY_WINDOW_PARAM = "ndstudioWindow";
export const DISPLAY_PREFS_KEY = "nd-projection-studio.display.v1";
export const VIEW_EPSILON = 1e-9;

// Viewer setters the controller mirrors to the display; "legend" is handled by the display page itself.
export const MIRRORED_OPS = new Set([
  "setScene",
  "setStructure",
  "setProjectionRecipe",
  "setRotations",
  "setSliceRotations",
  "setRotationAngle",
  "setOffset",
  "setWindowRadius",
  "setSliceOptions",
  "setSurfaceOptions",
  "setFieldOptions",
  "setFieldRunning",
  "setFieldPhases",
  "resetFieldAnimation",
  "setAnimating",
  "resetRotations",
  "setView",
  "legend",
]);

// Ops that re-base rotation phases; display pushes from before one of them are stale and get discarded.
export const ANGLE_EPOCH_OPS = new Set([
  "setScene", "setStructure", "resetRotations", "setRotationAngle", "setFieldPhases", "resetFieldAnimation",
]);

export function makeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function isMessage(message) {
  return message !== null && typeof message === "object" && message.v === PROTOCOL_VERSION && typeof message.t === "string";
}

/** True when two camera views match within `eps`; OrbitControls emits `change` for ulp-level target drift, so never compare exactly. */
export function viewsEqual(a, b, eps = VIEW_EPSILON) {
  if (!a || !b) return a === b;
  const close = (u, v) => u.length === v.length && u.every((x, i) => Math.abs(x - v[i]) <= eps);
  return close(a.position, b.position) && close(a.target, b.target);
}

/** Plain-data snapshot of everything a display needs to take over rendering from `viewer`. */
export function captureViewerState(viewer, legend = null) {
  return {
    structure: { points: viewer.basePoints, edges: viewer.edges, labels: viewer.labels, halfspaces: viewer.halfspaces, mesh: viewer.mesh },
    slice: viewer.slice,
    surface: viewer.surface,
    field: { options: viewer.field, phases: viewer.getFieldPhases(), running: viewer.fieldRunning },
    recipe: viewer.projectionRecipe,
    rotations: viewer.rotations.map((r) => ({ id: r.id, type: r.type, plane: r.plane, speed: r.speed, angle: r.angle })),
    sliceRotations: viewer.sliceRotations.map((r) => ({ id: r.id, type: r.type, plane: r.plane, speed: r.speed, angle: r.angle })),
    offset: viewer.offset,
    windowRadius: viewer.windowRadius,
    animating: viewer.animating,
    view: viewer.getView(),
    legend,
  };
}

/** Rebuilds a captured state on `viewer` through its normal setters, including exact rotation phases. */
export function applyViewerState(viewer, state) {
  const { points, edges, labels, halfspaces, mesh } = state.structure;
  viewer.setStructure(points, edges, labels, halfspaces ?? null, mesh ?? null);
  viewer.setProjectionRecipe(state.recipe);
  viewer.setRotations(state.rotations);
  for (const r of state.rotations) viewer.setRotationAngle(r.id, r.angle);
  const sliceRotations = state.sliceRotations ?? [];
  viewer.setSliceRotations(sliceRotations);
  for (const r of sliceRotations) viewer.setRotationAngle(r.id, r.angle);
  viewer.setOffset(state.offset);
  viewer.setWindowRadius(state.windowRadius);
  if (state.slice) viewer.setSliceOptions(state.slice);
  if (state.surface) viewer.setSurfaceOptions(state.surface);
  if (state.field) {
    viewer.setFieldOptions(state.field.options);
    viewer.setFieldPhases(state.field.phases);
    viewer.setFieldRunning(state.field.running);
  }
  viewer.setAnimating(state.animating);
  if (state.view) viewer.setView(state.view);
}

/** Applies one mirrored setter call; returns false for anything outside the allowlist (including "legend"). */
export function applyOp(viewer, name, args) {
  if (name === "legend" || !MIRRORED_OPS.has(name) || !Array.isArray(args)) return false;
  viewer[name](...args);
  return true;
}

export function loadDisplayPrefs(storage = globalThis.localStorage) {
  try {
    const parsed = JSON.parse(storage.getItem(DISPLAY_PREFS_KEY) || "null");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveDisplayPrefs(patch, storage = globalThis.localStorage) {
  try {
    storage.setItem(DISPLAY_PREFS_KEY, JSON.stringify({ ...loadDisplayPrefs(storage), ...patch }));
  } catch {
    // Storage may be unavailable (private mode); window placement just isn't remembered.
  }
}

/** window.open() feature string that reopens the display where the user last left it (browsers clamp offscreen values). */
export function popupFeatures(bounds, screenInfo = {}) {
  const fits = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  const width = fits(bounds?.width, 320, 10000) ? Math.round(bounds.width) : Math.min(1280, (screenInfo.availWidth || 1600) - 80);
  const height = fits(bounds?.height, 240, 10000) ? Math.round(bounds.height) : Math.min(800, (screenInfo.availHeight || 900) - 120);
  const parts = ["popup=yes", `width=${width}`, `height=${height}`];
  if (Number.isFinite(bounds?.left) && Number.isFinite(bounds?.top)) {
    parts.push(`left=${Math.round(bounds.left)}`, `top=${Math.round(bounds.top)}`);
  }
  return parts.join(",");
}
