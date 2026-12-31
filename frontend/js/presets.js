import { DEFAULT_FIELD, FIELD_LIMITS, FIELD_MODES, PALETTES, PATTERN_COORDS, WHOLE_FIELDS, ZERO_PHASES, fitPlane } from "./color-field.js";
import { PATTERNS } from "./pattern-field.js";
import { DEFAULT_SURFACE, SURFACE_MODES } from "./surface.js";

export const PRESET_SCHEMA_VERSION = 1;
export const SLICE_COLOR_MODES = ["lean", "facet", "flat"];
export const SLICE_LAYOUTS = ["overlay", "spread"];
export const MAX_SLICE_COUNT = 24;
export const PRESETS_STORAGE_KEY = "nd-projection-studio.presets.v1";
export const SESSION_STORAGE_KEY = "nd-projection-studio.session.v1";

const PRESET_FORMAT = "nd-projection-studio-preset";
const BUNDLE_FORMAT = "nd-projection-studio-presets";
const SESSION_FORMAT = "nd-projection-studio-session";
const MAX_SPEED_RADIANS_PER_SECOND = (120 * Math.PI) / 180;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `preset-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function validateParams(raw, schema, label) {
  if (!isObject(raw)) throw new Error(`${label} parameters are missing.`);
  const result = {};
  for (const [name, spec] of Object.entries(schema)) {
    if (!(name in raw)) throw new Error(`${label} parameter “${name}” is missing.`);
    const value = raw[name];
    if (spec.type === "bool") {
      if (typeof value !== "boolean") throw new Error(`${label} parameter “${name}” must be true or false.`);
      result[name] = value;
      continue;
    }
    if (spec.type === "text") {
      if (typeof value !== "string") throw new Error(`${label} parameter “${name}” must be text.`);
      result[name] = value;
      continue;
    }
    if (spec.type === "choice") {
      const option = spec.options.find((candidate) => String(candidate) === String(value));
      if (option === undefined) throw new Error(`${label} parameter “${name}” has an unsupported choice.`);
      result[name] = option;
      continue;
    }
    const number = Number(value);
    if (!Number.isFinite(number) || (spec.type === "int" && !Number.isInteger(number))) {
      throw new Error(`${label} parameter “${name}” is not a valid ${spec.type}.`);
    }
    if (spec.min !== undefined && number < spec.min) {
      throw new Error(`${label} parameter “${name}” must be at least ${spec.min}.`);
    }
    if (spec.max !== undefined && number > spec.max) {
      throw new Error(`${label} parameter “${name}” must be at most ${spec.max}.`);
    }
    result[name] = number;
  }
  return result;
}

export function uniquePresetName(name, presets, excludeId = null) {
  const base = String(name || "Untitled preset").trim() || "Untitled preset";
  const used = new Set(
    presets.filter((preset) => preset.id !== excludeId).map((preset) => preset.name.toLocaleLowerCase())
  );
  if (!used.has(base.toLocaleLowerCase())) return base;
  let index = 2;
  while (used.has(`${base} ${index}`.toLocaleLowerCase())) index += 1;
  return `${base} ${index}`;
}

/** Validates plane-rotation (and, for the object, axis-scale) rows; returns them normalised. */
function validateTransformRows(rows, dimension, { allowScale, label }) {
  const planes = new Set();
  const scaleAxes = new Set();
  return rows.map((row, index) => {
    const name = `${label} ${index + 1}`;
    if (!isObject(row) || !(allowScale ? ["rotation", "scale"] : ["rotation"]).includes(row.type)) {
      throw new Error(`${name} has an invalid type.`);
    }
    if (!Array.isArray(row.plane) || row.plane.length !== 2) {
      throw new Error(`${name} has an invalid target.`);
    }
    let [i, j] = row.plane.map(Number);
    if (![i, j].every((axis) => Number.isInteger(axis) && axis >= 0 && axis < dimension)) {
      throw new Error(`${name} references an axis outside dimension ${dimension}.`);
    }
    if (row.type === "rotation") {
      if (i === j) throw new Error(`${name} is not a plane rotation.`);
      if (i > j) [i, j] = [j, i];
      const key = `${i}:${j}`;
      if (planes.has(key)) throw new Error(`${name} duplicates plane ${i + 1}–${j + 1}.`);
      planes.add(key);
    } else {
      if (i !== j) throw new Error(`${name} is not an axis scale.`);
      if (scaleAxes.has(i)) throw new Error(`${name} duplicates scale axis ${i + 1}.`);
      scaleAxes.add(i);
    }
    const speed = Number(row.speed);
    const angleDeg = Number(row.angleDeg);
    if (!Number.isFinite(speed) || speed < -MAX_SPEED_RADIANS_PER_SECOND || speed > MAX_SPEED_RADIANS_PER_SECOND) {
      throw new Error(`${name} speed exceeds the supported ±120°/s range.`);
    }
    if (!Number.isFinite(angleDeg)) throw new Error(`${name} Angle/Phase is invalid.`);
    return { type: row.type, plane: [i, j], speed, angleDeg };
  });
}

function validateField(raw, dimension) {
  // Settings absent from older presets/sessions take their defaults, so those without any load as the gradient.
  if (raw != null && !isObject(raw)) throw new Error("Preset colour-field configuration is invalid.");
  const source = { ...DEFAULT_FIELD, ...raw };
  if (!FIELD_MODES.includes(source.mode)) throw new Error("Preset colour-field mode is invalid.");
  if (!Object.hasOwn(PALETTES, source.palette)) throw new Error("Preset colour palette is invalid.");
  if (!Object.hasOwn(PATTERNS, source.pattern)) throw new Error("Preset pattern is invalid.");
  if (!PATTERN_COORDS.includes(source.coords)) throw new Error("Preset pattern coordinates are invalid.");
  const field = {};
  for (const name of Object.keys(DEFAULT_FIELD)) {
    const value = source[name];
    if (name === "planeA" || name === "planeB" || name === "patternPlane") {
      if (value !== null && !fitPlane(value, Number.MAX_SAFE_INTEGER)) throw new Error(`Preset colour-field ${name} is invalid.`);
      field[name] = fitPlane(value, dimension);
    } else if (FIELD_LIMITS[name]) {
      const [low, high] = FIELD_LIMITS[name];
      const number = Number(value);
      const whole = WHOLE_FIELDS.includes(name);
      if (!(number >= low && number <= high) || (whole && !Number.isInteger(number))) {
        throw new Error(`Preset colour-field ${name} must be ${whole ? "a whole number " : ""}from ${low} to ${high}.`);
      }
      field[name] = number;
    } else {
      field[name] = value;
    }
  }
  const phases = { ...ZERO_PHASES, ...raw?.phases };
  field.phases = {};
  for (const name of Object.keys(ZERO_PHASES)) {
    field.phases[name] = Number(phases[name]);
    if (!Number.isFinite(field.phases[name])) throw new Error("Preset colour-field phase is invalid.");
  }
  return field;
}

export function validateConfiguration(raw, structuresSchema, projectionsSchema) {
  if (!isObject(raw)) throw new Error("Preset configuration must be an object.");
  if (!isObject(raw.structure) || !structuresSchema[raw.structure.type]) {
    throw new Error(`Unknown structure type: ${raw.structure?.type ?? "missing"}.`);
  }
  const structureParams = validateParams(
    raw.structure.params,
    structuresSchema[raw.structure.type].params,
    "Structure"
  );
  const dimension = Number(structureParams.dimension);
  if (!Number.isInteger(dimension) || dimension < 1) throw new Error("Preset dimension is invalid.");

  if (!isObject(raw.projection) || !projectionsSchema[raw.projection.method]) {
    throw new Error(`Unknown projection method: ${raw.projection?.method ?? "missing"}.`);
  }
  const projectionParams = validateParams(
    raw.projection.params,
    projectionsSchema[raw.projection.method].params,
    "Projection"
  );

  if (!Array.isArray(raw.transforms) || raw.transforms.length > dimension) {
    throw new Error(`Transforms must be an array with at most ${dimension} rows.`);
  }
  const transforms = validateTransformRows(raw.transforms, dimension, { allowScale: true, label: "Transform" });
  // Absent in configurations saved before the slice frame could be rotated.
  let sliceTransforms = [];
  if (raw.sliceTransforms != null) {
    if (!Array.isArray(raw.sliceTransforms) || raw.sliceTransforms.length > dimension) {
      throw new Error(`Slice rotations must be an array with at most ${dimension} rows.`);
    }
    sliceTransforms = validateTransformRows(raw.sliceTransforms, dimension, { allowScale: false, label: "Slice rotation" });
  }

  if (!Array.isArray(raw.position) || raw.position.length !== dimension) {
    throw new Error(`Position must contain exactly ${dimension} values.`);
  }
  const position = raw.position.map((value, index) => {
    const number = Number(value);
    if (!Number.isFinite(number) || number < -5 || number > 5) {
      throw new Error(`Position axis ${index + 1} must be between -5 and 5.`);
    }
    return number;
  });

  let view = null;
  if (raw.view != null) {
    if (!isObject(raw.view) || !Array.isArray(raw.view.position) || !Array.isArray(raw.view.target)) {
      throw new Error("The saved camera view is invalid.");
    }
    const cameraPosition = raw.view.position.map(Number);
    const target = raw.view.target.map(Number);
    if (
      cameraPosition.length !== 3 || target.length !== 3 ||
      ![...cameraPosition, ...target].every(Number.isFinite)
    ) {
      throw new Error("The saved camera view must contain two finite 3D vectors.");
    }
    view = { position: cameraPosition, target };
  }

  // Absent in presets/sessions saved before the focus window existed -- default to off.
  let windowConfig = { enabled: false, radius: 3 };
  if (raw.window != null) {
    if (!isObject(raw.window)) throw new Error("Preset window configuration is invalid.");
    const radius = Number(raw.window.radius);
    if (!Number.isFinite(radius) || radius < 0.2 || radius > 20) {
      throw new Error("Preset window radius must be between 0.2 and 20.");
    }
    windowConfig = { enabled: !!raw.window.enabled, radius };
  }

  // Absent in presets/sessions saved before exact cross-sections existed -- default to off.
  let slice = {
    enabled: false, ghost: 0.3, fill: true, edges: true, vertices: true, colorBy: "lean",
    count: 1, spacing: 0.25, layout: "overlay", gap: 3, depthColor: false,
  };
  if (raw.slice != null) {
    if (!isObject(raw.slice)) throw new Error("Preset cross-section configuration is invalid.");
    const ghost = Number(raw.slice.ghost);
    if (!Number.isFinite(ghost) || ghost < 0 || ghost > 1) throw new Error("Preset shadow strength must be between 0 and 1.");
    if (!SLICE_COLOR_MODES.includes(raw.slice.colorBy)) throw new Error("Preset cross-section face colour is invalid.");
    // The stack fields are absent in cross-section configurations saved before slice stacks existed.
    const count = raw.slice.count == null ? 1 : Number(raw.slice.count);
    const spacing = raw.slice.spacing == null ? 0.25 : Number(raw.slice.spacing);
    const gap = raw.slice.gap == null ? 3 : Number(raw.slice.gap);
    const layout = raw.slice.layout ?? "overlay";
    if (!Number.isInteger(count) || count < 1 || count > MAX_SLICE_COUNT) {
      throw new Error(`Preset slice count must be a whole number from 1 to ${MAX_SLICE_COUNT}.`);
    }
    if (!Number.isFinite(spacing) || spacing < 0.01 || spacing > 2) throw new Error("Preset slice spacing must be between 0.01 and 2.");
    if (!Number.isFinite(gap) || gap < 0.5 || gap > 10) throw new Error("Preset slice gap must be between 0.5 and 10.");
    if (!SLICE_LAYOUTS.includes(layout)) throw new Error("Preset slice layout is invalid.");
    slice = {
      enabled: !!raw.slice.enabled,
      ghost,
      fill: !!raw.slice.fill,
      edges: !!raw.slice.edges,
      vertices: !!raw.slice.vertices,
      colorBy: raw.slice.colorBy,
      count,
      spacing,
      layout,
      gap,
      depthColor: !!raw.slice.depthColor,
    };
  }

  // Absent in presets/sessions saved before surfaces could be drawn -- default to wireframe.
  let surface = { ...DEFAULT_SURFACE };
  if (raw.surface != null) {
    if (!isObject(raw.surface)) throw new Error("Preset surface configuration is invalid.");
    const opacity = Number(raw.surface.opacity);
    const lighting = Number(raw.surface.lighting);
    const colorAxis = raw.surface.colorAxis ?? null;
    if (!SURFACE_MODES.includes(raw.surface.mode)) throw new Error("Preset render mode is invalid.");
    if (!(opacity >= 0.1 && opacity <= 1)) throw new Error("Preset surface opacity must be between 0.1 and 1.");
    if (!(lighting >= 0 && lighting <= 1)) throw new Error("Preset lighting must be between 0 and 1.");
    if (colorAxis !== null && !(Number.isInteger(colorAxis) && colorAxis >= 0 && colorAxis < dimension)) {
      throw new Error(`Preset colour axis is outside dimension ${dimension}.`);
    }
    surface = { mode: raw.surface.mode, opacity, lighting, colorAxis };
  }

  return {
    structure: { type: raw.structure.type, params: structureParams },
    projection: { method: raw.projection.method, params: projectionParams },
    transforms,
    sliceTransforms,
    position,
    window: windowConfig,
    slice,
    surface,
    field: validateField(raw.field, dimension),
    view,
    paused: !!raw.paused,
  };
}

export class PresetStore {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
  }

  list() {
    try {
      const parsed = JSON.parse(this.storage.getItem(PRESETS_STORAGE_KEY) || "null");
      if (parsed?.format !== BUNDLE_FORMAT || parsed.schemaVersion !== PRESET_SCHEMA_VERSION) return [];
      return Array.isArray(parsed.presets) ? parsed.presets : [];
    } catch {
      return [];
    }
  }

  write(presets) {
    this.storage.setItem(PRESETS_STORAGE_KEY, JSON.stringify({
      format: BUNDLE_FORMAT,
      schemaVersion: PRESET_SCHEMA_VERSION,
      presets,
    }));
  }

  create(name, configuration) {
    const now = new Date().toISOString();
    return {
      format: PRESET_FORMAT,
      schemaVersion: PRESET_SCHEMA_VERSION,
      id: makeId(),
      name: String(name).trim(),
      created: now,
      modified: now,
      configuration: clone(configuration),
    };
  }

  saveSession(configuration, activePresetId = null) {
    this.storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
      format: SESSION_FORMAT,
      schemaVersion: PRESET_SCHEMA_VERSION,
      activePresetId,
      configuration,
    }));
  }

  loadSession() {
    try {
      const parsed = JSON.parse(this.storage.getItem(SESSION_STORAGE_KEY) || "null");
      if (parsed?.format !== SESSION_FORMAT || parsed.schemaVersion !== PRESET_SCHEMA_VERSION) return null;
      return parsed;
    } catch {
      return null;
    }
  }
}

export function parsePresetFile(raw) {
  if (!isObject(raw) || raw.schemaVersion !== PRESET_SCHEMA_VERSION) {
    throw new Error(`Only preset schema version ${PRESET_SCHEMA_VERSION} is supported.`);
  }
  if (raw.format === PRESET_FORMAT) return [raw];
  if (raw.format === BUNDLE_FORMAT && Array.isArray(raw.presets)) return raw.presets;
  throw new Error("This is not an N-D Projection Studio preset file.");
}

export function exportPresetDocument(preset) {
  return clone({ ...preset, format: PRESET_FORMAT, schemaVersion: PRESET_SCHEMA_VERSION });
}

export function exportPresetBundle(presets) {
  return clone({ format: BUNDLE_FORMAT, schemaVersion: PRESET_SCHEMA_VERSION, presets });
}
