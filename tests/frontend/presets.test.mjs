import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PRESETS_STORAGE_KEY,
  PRESET_SCHEMA_VERSION,
  PresetStore,
  SESSION_STORAGE_KEY,
  exportPresetBundle,
  exportPresetDocument,
  parsePresetFile,
  uniquePresetName,
  validateConfiguration,
} from "../../frontend/js/presets.js";

const structures = {
  hypercube: {
    params: {
      dimension: { type: "int", default: 5, min: 4, max: 12 },
      edge_length: { type: "float", default: 2, min: 0.5, max: 6 },
    },
  },
};
const projections = {
  orthogonal: {
    params: {
      axis_x: { type: "int", default: 0, min: 0, max: 11 },
      axis_y: { type: "int", default: 1, min: 0, max: 11 },
      axis_z: { type: "int", default: 2, min: 0, max: 11 },
    },
  },
};

// Shape written by captureConfiguration() in main.js; keep in sync only if the preset schema version changes.
const saved = () => ({
  structure: { type: "hypercube", params: { dimension: 5, edge_length: 2 } },
  projection: { method: "orthogonal", params: { axis_x: 0, axis_y: 1, axis_z: 2 } },
  transforms: [
    { type: "rotation", plane: [0, 1], speed: 0.05235987755982989, angleDeg: 12.5 },
    { type: "scale", plane: [2, 2], speed: 0, angleDeg: 90 },
  ],
  sliceTransforms: [{ type: "rotation", plane: [0, 3], speed: 0.02, angleDeg: 30 }],
  position: [0, 0, 0, 0, 0],
  window: { enabled: true, radius: 3 },
  slice: {
    enabled: true, ghost: 0.5, fill: true, edges: false, vertices: true, colorBy: "facet",
    count: 5, spacing: 0.4, layout: "spread", gap: 2.5, depthColor: true,
  },
  surface: { mode: "hybrid", opacity: 0.6, lighting: 0.5, colorAxis: 4 },
  field: {
    mode: "mobius", seeds: 20, randomSeed: 7, softness: 0, lambdaMin: 0.5, lambdaMax: 2, muMin: -0.4, muMax: 0,
    palette: "jewel", planeA: [0, 4], speedA: -30, planeB: null, speedB: 0, amplitude: 0.5, frequency: 0.25,
    pattern: "mosaic", coords: "ambient", patternPlane: [1, 4], freqM: 6, freqN: 0, twist: -2.5, contrast: 0.5,
    flow: -0.5, spread: 0.75, growth: 2, turn: -90, weighting: 1, phaseShift: -45,
    phases: { angleA: 1.25, angleB: -0.5, phase: 2, flow: 0.75 },
  },
  view: { position: [2.6, 2, 3.4], target: [0, 0, 0] },
  paused: true,
});

const validate = (raw) => validateConfiguration(raw, structures, projections);

function fakeStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test("a complete saved configuration validates unchanged and idempotently", () => {
  const once = validate(saved());
  assert.deepEqual(once, saved());
  assert.deepEqual(validate(once), once);
});

test("configurations saved before the focus window existed default to window off, radius 3", () => {
  const legacy = saved();
  delete legacy.window;
  assert.deepEqual(validate(legacy).window, { enabled: false, radius: 3 });
});

test("configurations saved before exact cross-sections existed default to the section off", () => {
  const legacy = saved();
  delete legacy.slice;
  assert.deepEqual(validate(legacy).slice, {
    enabled: false, ghost: 0.3, fill: true, edges: true, vertices: true, colorBy: "lean",
    count: 1, spacing: 0.25, layout: "overlay", gap: 3, depthColor: false,
  });
});

test("cross-sections saved before slice stacks existed load as a single overlaid slice", () => {
  const legacy = saved();
  for (const key of ["count", "spacing", "layout", "gap", "depthColor"]) delete legacy.slice[key];
  assert.deepEqual(validate(legacy).slice, {
    enabled: true, ghost: 0.5, fill: true, edges: false, vertices: true, colorBy: "facet",
    count: 1, spacing: 0.25, layout: "overlay", gap: 3, depthColor: false,
  });
});

test("configurations saved before slice rotations existed load with none", () => {
  const legacy = saved();
  delete legacy.sliceTransforms;
  assert.deepEqual(validate(legacy).sliceTransforms, []);
});

test("slice rotations accept only plane rotations that fit the dimension", () => {
  const bad = (mutate) => {
    const raw = saved();
    mutate(raw);
    assert.throws(() => validate(raw));
  };
  bad((raw) => { raw.sliceTransforms[0].type = "scale"; raw.sliceTransforms[0].plane = [1, 1]; });
  bad((raw) => { raw.sliceTransforms[0].plane = [0, 9]; });
  bad((raw) => { raw.sliceTransforms.push({ type: "rotation", plane: [3, 0], speed: 0, angleDeg: 0 }); });
  bad((raw) => { raw.sliceTransforms = "none"; });
});

test("a missing camera view stays null and an absent paused flag is false", () => {
  const legacy = saved();
  delete legacy.view;
  delete legacy.paused;
  const result = validate(legacy);
  assert.equal(result.view, null);
  assert.equal(result.paused, false);
});

test("invalid configurations are still rejected", () => {
  const bad = (mutate) => {
    const raw = saved();
    mutate(raw);
    assert.throws(() => validate(raw));
  };
  bad((raw) => { raw.structure.type = "nope"; });
  bad((raw) => { raw.transforms[0].plane = [0, 7]; });
  bad((raw) => { raw.transforms.push({ type: "rotation", plane: [1, 0], speed: 0, angleDeg: 0 }); });
  bad((raw) => { raw.transforms[0].speed = 3; });
  bad((raw) => { raw.position = [0, 0, 0]; });
  bad((raw) => { raw.window.radius = 99; });
  bad((raw) => { raw.view.position = [1, 2]; });
  bad((raw) => { raw.slice.ghost = 2; });
  bad((raw) => { raw.slice.colorBy = "rainbow"; });
  bad((raw) => { raw.slice.count = 0; });
  bad((raw) => { raw.slice.count = 25; });
  bad((raw) => { raw.slice.count = 2.5; });
  bad((raw) => { raw.slice.spacing = 0; });
  bad((raw) => { raw.slice.gap = 50; });
  bad((raw) => { raw.slice.layout = "diagonal"; });
});

test("PresetStore round-trips sessions and presets and ignores foreign or corrupt data", () => {
  const storage = fakeStorage();
  const store = new PresetStore(storage);
  assert.equal(store.loadSession(), null);
  assert.deepEqual(store.list(), []);

  store.saveSession(saved(), "abc");
  const session = store.loadSession();
  assert.equal(session.activePresetId, "abc");
  assert.deepEqual(session.configuration, saved());

  const preset = store.create("  My preset  ", saved());
  assert.equal(preset.name, "My preset");
  assert.equal(preset.schemaVersion, PRESET_SCHEMA_VERSION);
  store.write([preset]);
  assert.deepEqual(store.list(), [preset]);

  storage.setItem(SESSION_STORAGE_KEY, "{not json");
  storage.setItem(PRESETS_STORAGE_KEY, JSON.stringify({ format: "other", schemaVersion: 1, presets: [preset] }));
  assert.equal(store.loadSession(), null);
  assert.deepEqual(store.list(), []);
});

test("preset files and bundles parse, and unsupported versions are rejected", () => {
  const store = new PresetStore(fakeStorage());
  const preset = store.create("A", saved());
  assert.deepEqual(parsePresetFile(exportPresetDocument(preset)).map((p) => p.name), ["A"]);
  assert.deepEqual(parsePresetFile(exportPresetBundle([preset, store.create("B", saved())])).map((p) => p.name), ["A", "B"]);
  assert.throws(() => parsePresetFile({ ...exportPresetDocument(preset), schemaVersion: 2 }));
  assert.throws(() => parsePresetFile({ schemaVersion: 1, format: "something-else" }));
});

test("uniquePresetName appends the first free numeric suffix", () => {
  const presets = [{ id: "1", name: "Orbit" }, { id: "2", name: "orbit 2" }];
  assert.equal(uniquePresetName("Orbit", presets), "Orbit 3");
  assert.equal(uniquePresetName("Fresh", presets), "Fresh");
  assert.equal(uniquePresetName("Orbit", presets, "1"), "Orbit");
});

test("configurations saved before surfaces could be drawn load as wireframe", () => {
  const legacy = saved();
  delete legacy.surface;
  assert.deepEqual(validate(legacy).surface, { mode: "wireframe", opacity: 1, lighting: 0.8, colorAxis: null });
});

test("surface settings are range checked", () => {
  for (const change of [
    { mode: "points" }, { opacity: 0 }, { opacity: 2 }, { lighting: -1 }, { lighting: "x" },
    { colorAxis: 5 }, { colorAxis: -1 }, { colorAxis: 1.5 },
  ]) {
    const raw = saved();
    Object.assign(raw.surface, change);
    assert.throws(() => validate(raw), JSON.stringify(change));
  }
});

test("configurations saved before colour fields existed load as the coordinate gradient", () => {
  const legacy = saved();
  delete legacy.field;
  const { field } = validate(legacy);
  assert.equal(field.mode, "gradient");
  assert.deepEqual(field.phases, { angleA: 0, angleB: 0, phase: 0, flow: 0 });
});

test("invalid colour-field settings are rejected, and a seed plane outside the dimension is switched off", () => {
  const withField = (changes) => ({ ...saved(), field: { ...saved().field, ...changes } });
  for (const changes of [
    { mode: "plasma" }, { palette: "toString" }, { seeds: 1 }, { seeds: 2.5 }, { softness: -0.1 },
    { lambdaMin: 0 }, { muMax: NaN }, { planeA: [1, 1] }, { phases: { angleA: Infinity, angleB: 0, phase: 0 } },
  ]) assert.throws(() => validate(withField(changes)), /Preset/, JSON.stringify(changes));
  assert.equal(validate(withField({ planeA: [0, 9] })).field.planeA, null);
});
