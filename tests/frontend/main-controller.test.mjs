import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

import { DisplayHost } from "../../frontend/js/display-host.js";
import * as displayProtocol from "../../frontend/js/display-protocol.js";
import * as presetModule from "../../frontend/js/presets.js";
import * as surfaceModule from "../../frontend/js/surface.js";
import * as colorFieldModule from "../../frontend/js/color-field.js";
import { TestViewer } from "./helpers.mjs";

const MAIN_SOURCE = await readFile(new URL("../../frontend/js/main.js", import.meta.url), "utf8");
const clone = (value) => JSON.parse(JSON.stringify(value));
const STRUCTURES = {
  hypercube: { label: "Hypercube", params: {
    dimension: { type: "int", default: 6, min: 4, max: 12 },
    seed: { type: "int", default: 1, min: 0, max: 100 },
  } },
};
const PROJECTIONS = {
  orthogonal: { label: "Orthogonal", params: {
    axis_x: { type: "int", default: 0, min: 0, max: 11 },
    axis_y: { type: "int", default: 1, min: 0, max: 11 },
    axis_z: { type: "int", default: 2, min: 0, max: 11 },
  } },
  perspective: { label: "Perspective", params: {
    camera_distance: { type: "float", default: 4, min: 1.5, max: 20 },
  } },
};

function configuration(seed = 1, dimension = 6) {
  return {
    structure: { type: "hypercube", params: { dimension, seed } },
    projection: { method: "orthogonal", params: { axis_x: 0, axis_y: 1, axis_z: 2 } },
    transforms: [], position: Array(dimension).fill(0),
    window: { enabled: false, radius: 3 },
    view: { position: [2.6, 2, 3.4], target: [0, 0, 0] }, paused: true,
  };
}

function generated(seed, dimension = 6) {
  return { dimension, points: [Array(dimension).fill(seed), Array(dimension).fill(-seed)], edges: [[0, 1]], labels: [0, 1], meta: { seed } };
}

function recipe(tag, dimension = 6) {
  return { kind: "matrix", matrix: [0, 1, 2].map((axis) => Array.from({ length: dimension }, (_, i) => i === axis ? tag : 0)), mean: null };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class Element {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.value = ""; this.textContent = ""; this.checked = false;
    this.min = ""; this.max = ""; this.dataset = {}; this.children = [];
    this.listeners = new Map(); this.attributes = new Map();
    const classes = new Set();
    this.classList = { toggle: (name, on) => on ? classes.add(name) : classes.delete(name), contains: (name) => classes.has(name) };
  }
  set innerHTML(value) {
    this._html = value;
    this.children = [];
    if (value.includes('<option value="">')) {
      const option = new Element("option");
      option.textContent = "Current session";
      this.children.push(option);
    }
  }
  get innerHTML() { return this._html || ""; }
  get options() { return this.children; }
  appendChild(child) {
    this.children.push(child);
    if (this.tagName === "SELECT" && this.children.length === 1) this.value = child.value;
    return child;
  }
  addEventListener(type, callback, options = {}) {
    const listeners = this.listeners.get(type) || [];
    listeners.push({ callback, once: options.once });
    this.listeners.set(type, listeners);
  }
  async dispatch(type) {
    const listeners = [...(this.listeners.get(type) || [])];
    for (const listener of listeners) {
      if (listener.once) this.listeners.set(type, this.listeners.get(type).filter((entry) => entry !== listener));
      await listener.callback({ target: this, currentTarget: this, preventDefault() {} });
    }
  }
  setAttribute(name, value) { this.attributes.set(name, value); }
  querySelectorAll() { return []; }
  showModal() { this.open = true; }
  select() {}
  async close(value) { this.returnValue = value; this.open = false; await this.dispatch("close"); }
}

function buildForm(container, schema, overrides = {}) {
  const inputs = {};
  for (const [name, original] of Object.entries(schema)) {
    const spec = { ...original, ...overrides[name] };
    const input = new Element("input");
    input.type = spec.type === "bool" ? "checkbox" : "number";
    input.checked = !!spec.default;
    input.value = String(spec.default ?? "");
    input.min = spec.min === undefined ? "" : String(spec.min);
    input.max = spec.max === undefined ? "" : String(spec.max);
    inputs[name] = input;
  }
  container.inputs = inputs;
  return inputs;
}

function readForm(inputs) {
  return Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.type === "checkbox" ? input.checked : Number(input.value)]));
}

function writeForm(inputs, values) {
  for (const [name, value] of Object.entries(values)) {
    if (inputs[name]) inputs[name].value = String(value);
  }
}

const poses = [];

class RotationPanel {
  constructor(_container, onChange, onAngle) { this.rows = []; this.onChange = onChange; this.onAngle = onAngle; }
  poseInto(axis, angleDeg, { add }) { poses.push({ axis, angleDeg, add }); }
  setDimension() { this.setState([]); }
  addRow() { this.setState([{ type: "rotation", plane: [0, 1], speed: 0, angleDeg: 0 }]); }
  setState(rows) {
    this.rows = clone(rows);
    this.onChange(rows.map((row, i) => ({ ...row, id: i + 1 })));
    rows.forEach((row, i) => this.onAngle(i + 1, row.angleDeg * Math.PI / 180));
  }
  getState() { return clone(this.rows); }
  updateLiveAngles() {}
  setPaused() {}
  resetAngleDisplays() {}
}

class PositionPanel {
  constructor(_container, onChange) { this.offset = []; this.onChange = onChange; }
  setDimension(dimension) { this.setOffset(Array(dimension).fill(0)); }
  setOffset(offset) { this.offset = [...offset]; this.onChange(this.offset); }
  getOffset() { return [...this.offset]; }
  reset() { this.setOffset(this.offset.map(() => 0)); }
  setDepthAxes(axes) { this.depthAxes = [...axes]; }
}

// Initial control values the real page gets from index.html.
const ELEMENT_DEFAULTS = {
  "slice-fill-checkbox": { checked: true },
  "slice-edges-checkbox": { checked: true },
  "slice-vertices-checkbox": { checked: true },
  "slice-ghost-slider": { value: "0.3" },
  "slice-color-select": { value: "lean" },
  "slice-count-slider": { value: "1" },
  "slice-spacing-slider": { value: "0.25" },
  "slice-gap-slider": { value: "3" },
  "slice-layout-select": { value: "overlay" },
  "surface-mode-select": { value: "wireframe" },
  "surface-opacity-slider": { value: "1" },
  "surface-lighting-slider": { value: "0.8" },
};

// The real helper wires DOM events; the controller only needs the value it holds.
function bindSliderPair(slider) {
  let value = Number(slider.value);
  return { get: () => value, set(next) { value = next; slider.value = String(next); } };
}

async function controller({ presets = [], activeId = null, initialGenerate = null, initialProject = null, waitForInit = true, hostClass = DisplayHost } = {}) {
  const elements = new Map();
  const byId = (id) => {
    if (!elements.has(id)) elements.set(id, Object.assign(new Element(id.endsWith("-select") ? "select" : "div"), ELEMENT_DEFAULTS[id]));
    return elements.get(id);
  };
  const document = { getElementById: byId, createElement: (tag) => new Element(tag), addEventListener() {}, body: new Element("body") };
  const storageData = new Map();
  const storage = { getItem: (key) => storageData.get(key) ?? null, setItem: (key, value) => storageData.set(key, value) };
  const store = new presetModule.PresetStore(storage);
  store.write(presets);
  if (activeId) store.saveSession(presets.find((preset) => preset.id === activeId).configuration, activeId);
  class PresetStore extends presetModule.PresetStore { constructor() { super(storage); } }
  const pendingGenerate = initialGenerate ? [initialGenerate] : [];
  const pendingProject = initialProject ? [initialProject] : [];
  const calls = { generate: [], project: [] };
  const api = {
    getStructures: async () => clone(STRUCTURES), getProjections: async () => clone(PROJECTIONS),
    generate(type, dimension, params) {
      calls.generate.push(clone({ type, dimension, params }));
      return pendingGenerate.shift()?.promise ?? Promise.resolve(generated(params.seed, dimension));
    },
    project(method, dimension, points, params) {
      calls.project.push(clone({ method, dimension, points, params }));
      return pendingProject.shift()?.promise ?? Promise.resolve(recipe(1, dimension));
    },
  };
  const timers = new Map();
  const setTimer = (fn) => { const id = Symbol(); timers.set(id, fn); return id; };
  const window = { location: { href: "http://127.0.0.1:8000/" }, screen: {}, setTimeout: setTimer, addEventListener() {}, confirm: () => true };
  const dependencies = {
    "./api.js": { api }, "./viewer.js": { Viewer: TestViewer }, "./display-host.js": { DisplayHost: hostClass },
    "./display-protocol.js": displayProtocol,
    "./controls.js": { buildForm, readForm, writeForm, bindSliderPair, RotationPanel, PositionPanel },
    "./tooltip.js": { initTooltips() {} }, "./layout.js": { initLayout() {} },
    "./presets.js": { ...presetModule, PresetStore },
    "./surface.js": surfaceModule,
    "./color-field.js": colorFieldModule,
  };
  const context = vm.createContext({ window, document, URL, console, setTimeout: setTimer, clearTimeout: (id) => timers.delete(id), __dependencies: dependencies });
  // Only replace imports with injected adapters. Every controller function, its startup, and event wiring execute unchanged.
  // vm.Script avoids an experimental flag and works with the repository's Node 18 test command.
  const source = MAIN_SOURCE.replace(/^import\s+\{([\s\S]*?)\}\s+from\s+"([^"]+)";/gm, (_, names, name) => `const {${names}} = globalThis.__dependencies[${JSON.stringify(name)}];`)
    .replace(/\ninit\(\)\r?\n\s*\.catch/, "\nglobalThis.__ready = init()\n  .catch");
  new vm.Script(`${source}\nglobalThis.__handlers = { importPresetFile, saveCurrentPreset, loadPresetById, handleGenerate, handleApplyProjection, captureConfiguration, setPaused };`, { filename: "main.js" }).runInContext(context);
  if (waitForInit) {
    await context.__ready;
    assert.equal(byId("structure-error").textContent, "", "controller initialized successfully");
  } else await flush();
  const scene = () => clone({ points: window.ndDebug.localViewer.basePoints, recipe: window.ndDebug.localViewer.projectionRecipe, dimension: byId("current-dimension").textContent });
  return {
    byId, store, scene, calls, handlers: context.__handlers, ready: context.__ready, viewer: window.ndDebug.viewer,
    runTimers() {
      const callbacks = [...timers.values()];
      timers.clear();
      callbacks.forEach((callback) => callback());
    },
    deferGenerate() { const pending = deferred(); pendingGenerate.push(pending); return pending; },
    deferProject() { const pending = deferred(); pendingProject.push(pending); return pending; },
    setSeed(seed, dimension = 6) {
      byId("structure-params").inputs.seed.value = String(seed);
      byId("structure-params").inputs.dimension.value = String(dimension);
    },
    async import(records) {
      const value = presetModule.exportPresetBundle(records);
      const text = JSON.stringify(value);
      return context.__handlers.importPresetFile({ size: text.length, text: async () => text });
    },
  };
}

function preset(id, name, seed) { return { id, name, configuration: configuration(seed), modified: "before" }; }
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };

test("importing B while A is displayed preserves A's selection and Save cannot overwrite B", async () => {
  const rig = await controller({ presets: [preset("a", "A", 1)], activeId: "a" });
  const before = rig.scene();
  await rig.import([preset("b", "B", 2)]);
  assert.deepEqual(rig.scene(), before);
  assert.equal(rig.byId("preset-select").value, "a");
  await rig.byId("preset-save-btn").dispatch("click");
  assert.equal(rig.store.list().find((saved) => saved.name === "B").configuration.structure.params.seed, 2);
});

test("importing into an unnamed session keeps it unnamed", async () => {
  const rig = await controller();
  await rig.import([preset("b", "B", 2)]);
  assert.equal(rig.byId("preset-select").value, "");
  assert.equal(rig.store.list()[0].configuration.structure.params.seed, 2);
});

test("replacing B during import does not select B over the displayed A", async () => {
  const rig = await controller({ presets: [preset("a", "A", 1), preset("b", "B", 2)], activeId: "a" });
  const pending = rig.import([preset("incoming", "B", 3)]);
  await flush();
  assert.equal(rig.byId("preset-conflict-dialog").open, true);
  await rig.byId("preset-conflict-dialog").close("replace");
  await pending;
  assert.equal(rig.byId("preset-select").value, "a");
  assert.equal(rig.store.list().find((saved) => saved.id === "b").configuration.structure.params.seed, 3);
});

test("cancelled conflicts and invalid bundles roll back every imported record and selection", async () => {
  for (const mode of ["cancel", "invalid"]) {
    const rig = await controller({ presets: [preset("a", "A", 1)], activeId: "a" });
    const before = rig.store.list();
    const second = mode === "cancel" ? preset("incoming-a", "A", 3) : { id: "bad", name: "Invalid", configuration: {} };
    const pending = rig.import([preset("b", "B", 2), second]);
    if (mode === "cancel") {
      await flush();
      await rig.byId("preset-conflict-dialog").close("cancel");
    }
    await pending;
    assert.deepEqual(rig.store.list(), before);
    assert.equal(rig.byId("preset-select").value, "a");
    assert.deepEqual([...rig.byId("preset-select").options].map((option) => option.value), ["", "a"]);
  }
});

test("Generate keeps the current scene until the new points and projection are both ready", async () => {
  const rig = await controller();
  const before = rig.scene();
  rig.setSeed(2, 4);
  const projection = rig.deferProject();
  const pending = rig.byId("generate-btn").dispatch("click");
  await flush();
  assert.deepEqual(rig.scene(), before, "points and dimension cannot change while the matching recipe is pending");
  const call = rig.calls.project.at(-1);
  assert.deepEqual(call.points, generated(2, 4).points);
  assert.equal(call.dimension, 4);
  projection.resolve(recipe(2, 4));
  await pending;
  assert.deepEqual(rig.scene(), { points: generated(2, 4).points, recipe: recipe(2, 4), dimension: "4" });
});

test("failed Generate projection leaves the old scene and reports the failure", async () => {
  const rig = await controller();
  const before = rig.scene();
  rig.setSeed(2, 4);
  const projection = rig.deferProject();
  const pending = rig.byId("generate-btn").dispatch("click");
  await flush();
  projection.reject(new Error("recipe unavailable"));
  await pending;
  assert.deepEqual(rig.scene(), before);
  assert.match(`${rig.byId("structure-error").textContent} ${rig.byId("projection-error").textContent}`, /recipe unavailable/);
});

test("failed Apply Projection keeps the old recipe", async () => {
  const rig = await controller();
  const before = rig.scene();
  const projection = rig.deferProject();
  const pending = rig.byId("apply-projection-btn").dispatch("click");
  projection.reject(new Error("projection failed"));
  await pending;
  assert.deepEqual(rig.scene(), before);
  assert.match(rig.byId("projection-error").textContent, /projection failed/);
});

test("the newest Apply Projection wins even if an older response arrives afterward", async () => {
  const rig = await controller();
  const first = rig.deferProject(), second = rig.deferProject();
  const older = rig.byId("apply-projection-btn").dispatch("click");
  const newer = rig.byId("apply-projection-btn").dispatch("click");
  second.resolve(recipe(2));
  await newer;
  first.resolve(recipe(3));
  await older;
  assert.deepEqual(rig.scene().recipe, recipe(2));
});

test("the newest Generate wins even if an older generated point set arrives afterward", async () => {
  const rig = await controller();
  const first = rig.deferGenerate(), second = rig.deferGenerate();
  rig.setSeed(2);
  const older = rig.byId("generate-btn").dispatch("click");
  rig.setSeed(3);
  const newer = rig.byId("generate-btn").dispatch("click");
  second.resolve(generated(3));
  await newer;
  first.resolve(generated(2));
  await older;
  assert.deepEqual(rig.scene().points, generated(3).points);
});

test("the newest preset load owns both the scene and named selection", async () => {
  const rig = await controller({ presets: [preset("a", "A", 2), preset("b", "B", 3)] });
  const first = rig.deferGenerate(), second = rig.deferGenerate();
  const older = rig.handlers.loadPresetById("a");
  const newer = rig.handlers.loadPresetById("b");
  second.resolve(generated(3));
  await newer;
  first.resolve(generated(2));
  await older;
  assert.deepEqual(rig.scene().points, generated(3).points);
  assert.equal(rig.byId("preset-select").value, "b");
});

test("an old Apply response cannot overwrite the recipe of a newer Generate", async () => {
  const rig = await controller();
  const oldProjection = rig.deferProject();
  const older = rig.byId("apply-projection-btn").dispatch("click");
  rig.setSeed(2, 4);
  const newProjection = rig.deferProject();
  const newer = rig.byId("generate-btn").dispatch("click");
  await flush();
  newProjection.resolve(recipe(2, 4));
  await newer;
  oldProjection.resolve(recipe(3, 6));
  await older;
  assert.deepEqual(rig.scene(), { points: generated(2, 4).points, recipe: recipe(2, 4), dimension: "4" });
});

test("a newer Generate supersedes an in-flight preset without selecting the stale preset", async () => {
  const rig = await controller({ presets: [preset("a", "A", 2)] });
  const oldGenerate = rig.deferGenerate();
  const older = rig.handlers.loadPresetById("a");
  rig.setSeed(3);
  const newer = rig.byId("generate-btn").dispatch("click");
  await newer;
  oldGenerate.resolve(generated(2));
  await older;
  assert.deepEqual(rig.scene().points, generated(3).points);
  assert.equal(rig.byId("preset-select").value, "");
});

test("a newer Apply supersedes an in-flight Generate and projects the scene still on screen", async () => {
  const rig = await controller();
  const before = rig.scene();
  const oldGenerate = rig.deferGenerate();
  rig.setSeed(2, 4);
  const older = rig.byId("generate-btn").dispatch("click");
  const newProjection = rig.deferProject();
  const newer = rig.byId("apply-projection-btn").dispatch("click");
  assert.deepEqual(rig.calls.project.at(-1).points, before.points);
  newProjection.resolve(recipe(3));
  await newer;
  oldGenerate.resolve(generated(2, 4));
  await older;
  assert.deepEqual(rig.scene(), { ...before, recipe: recipe(3) });
});

test("a newer preset load supersedes an older Apply response", async () => {
  const rig = await controller({ presets: [preset("b", "B", 3)] });
  const oldProjection = rig.deferProject();
  const older = rig.byId("apply-projection-btn").dispatch("click");
  await rig.handlers.loadPresetById("b");
  oldProjection.resolve(recipe(2));
  await older;
  assert.deepEqual(rig.scene().points, generated(3).points);
  assert.deepEqual(rig.scene().recipe, recipe(1));
  assert.equal(rig.byId("preset-select").value, "b");
});

test("a failed preset projection preserves the previous scene, forms, and named selection", async () => {
  const rig = await controller({ presets: [preset("a", "A", 1), preset("b", "B", 3)], activeId: "a" });
  const before = rig.scene(), beforeConfiguration = clone(rig.handlers.captureConfiguration());
  const projection = rig.deferProject();
  const pending = rig.handlers.loadPresetById("b");
  await flush();
  projection.reject(new Error("preset recipe failed"));
  await pending;
  assert.deepEqual(rig.scene(), before);
  assert.deepEqual(clone(rig.handlers.captureConfiguration()), beforeConfiguration);
  assert.equal(rig.byId("preset-select").value, "a");
  assert.match(rig.byId("preset-status").textContent, /preset recipe failed/);
});

test("selecting Current session cancels an in-flight named preset load", async () => {
  const rig = await controller({ presets: [preset("a", "A", 1), preset("b", "B", 3)], activeId: "a" });
  const before = rig.scene();
  const generation = rig.deferGenerate();
  const pending = rig.handlers.loadPresetById("b");
  rig.byId("preset-select").value = "";
  await rig.byId("preset-select").dispatch("change");
  generation.resolve(generated(3));
  await pending;
  assert.deepEqual(rig.scene(), before);
  assert.equal(rig.byId("preset-select").value, "");
  assert.equal(rig.byId("preset-status").textContent, "Current session");
});

test("errors from superseded requests do not replace the status of a successful newer request", async () => {
  const rig = await controller({ presets: [preset("a", "A", 2), preset("b", "B", 3)] });
  const oldGeneration = rig.deferGenerate();
  const oldLoad = rig.handlers.loadPresetById("a");
  await rig.handlers.loadPresetById("b");
  oldGeneration.reject(new Error("obsolete preset failure"));
  await oldLoad;
  assert.equal(rig.byId("preset-select").value, "b");
  assert.match(rig.byId("preset-status").textContent, /Loaded.*B/);

  const oldProjection = rig.deferProject();
  const oldApply = rig.byId("apply-projection-btn").dispatch("click");
  await rig.byId("apply-projection-btn").dispatch("click");
  oldProjection.reject(new Error("obsolete projection failure"));
  await oldApply;
  assert.equal(rig.byId("projection-error").textContent, "");
});

test("Duplicate preserves the displayed original so Save does not overwrite the untouched copy", async () => {
  const rig = await controller({ presets: [preset("a", "A", 1)], activeId: "a" });
  rig.setSeed(2);
  const pending = rig.byId("preset-duplicate-btn").dispatch("click");
  await flush();
  assert.equal(rig.byId("preset-name-dialog").open, true);
  rig.byId("preset-name-input").value = "A copy";
  await rig.byId("preset-name-dialog").close("confirm");
  await pending;
  assert.equal(rig.byId("preset-select").value, "a");
  await rig.byId("preset-save-btn").dispatch("click");
  assert.equal(rig.store.list().find((saved) => saved.name === "A copy").configuration.structure.params.seed, 1);
  assert.equal(rig.store.list().find((saved) => saved.id === "a").configuration.structure.params.seed, 2);
});

for (const stage of ["generation", "projection"]) {
  for (const outcome of ["success", "failure"]) {
    test(`Generate during startup wins over a session restore's late ${stage} ${outcome} and autosave resumes`, async () => {
      const restore = deferred();
      const rig = await controller({
        presets: [preset("saved", "Saved", 2)], activeId: "saved", waitForInit: false,
        ...(stage === "generation" ? { initialGenerate: restore } : { initialProject: restore }),
      });
      assert.equal(rig.calls.generate.length, 1, "startup began the saved-session restoration");
      if (stage === "projection") assert.equal(rig.calls.project.length, 1, "restoration reached projection preflight");

      rig.setSeed(3, 4);
      await rig.byId("generate-btn").dispatch("click");
      const latestScene = rig.scene();
      assert.deepEqual(latestScene, { points: generated(3, 4).points, recipe: recipe(1, 4), dimension: "4" });
      if (outcome === "failure") restore.reject(new Error("obsolete session failure"));
      else restore.resolve(stage === "generation" ? generated(2) : recipe(2));
      await rig.ready;

      assert.deepEqual(rig.scene(), latestScene);
      assert.equal(rig.byId("preset-select").value, "", "the superseded saved preset cannot become active");
      assert.doesNotMatch(rig.byId("preset-status").textContent, /Restored previous session|Session restore skipped|obsolete session/);
      assert.equal(rig.calls.generate.length, 2, "an obsolete restore must not start default fallback generation");
      assert.equal(rig.byId("structure-error").textContent, "");
      assert.equal(rig.byId("projection-error").textContent, "");

      rig.runTimers();
      assert.equal(rig.store.loadSession().activePresetId, null);
      assert.equal(rig.store.loadSession().configuration.structure.params.seed, 3, "the completed initialization saves the latest scene");
      rig.setSeed(4, 4);
      await rig.byId("generate-btn").dispatch("click");
      rig.runTimers();
      assert.equal(rig.store.loadSession().configuration.structure.params.seed, 4, "later valid changes are no longer suppressed");
    });
  }
}

test("preset scene and selection commit together while detached pause sync is pending", async () => {
  class DeferredPauseHost extends DisplayHost {
    constructor(...args) { super(...args); this.pauseReply = deferred(); this.pauseRequested = false; }
    setAnimating(flag) {
      const result = super.setAnimating(flag);
      if (flag) return result;
      this.pauseRequested = true;
      return this.pauseReply.promise;
    }
  }
  const rig = await controller({ presets: [preset("a", "A", 2)], hostClass: DeferredPauseHost });
  let loaded = false;
  const load = rig.handlers.loadPresetById("a").then(() => { loaded = true; });
  await flush();
  assert.equal(rig.viewer.pauseRequested, true);
  assert.equal(loaded, true, "a pending remote pause reply cannot delay committing the preflighted scene and selection");
  assert.deepEqual(rig.scene().points, generated(2).points);
  assert.deepEqual(rig.scene().recipe, recipe(1));
  assert.equal(rig.byId("preset-select").value, "a");

  rig.setSeed(3, 4);
  await rig.byId("generate-btn").dispatch("click");
  const newerScene = rig.scene();
  assert.deepEqual(newerScene, { points: generated(3, 4).points, recipe: recipe(1, 4), dimension: "4" });
  rig.viewer.pauseReply.resolve(new Map());
  await flush();
  await load;
  assert.deepEqual(rig.scene(), newerScene, "the late pause reply cannot reinstate the earlier preset scene");
  assert.equal(rig.byId("preset-select").value, "a");
});

test("preset loading pauses the display before replacing its scene and restoring transform phases", async () => {
  class RecordingHost extends DisplayHost {
    constructor(...args) { super(...args); this.operations = []; }
    setAnimating(flag) { this.operations.push({ name: "setAnimating", flag }); return super.setAnimating(flag); }
    setScene(...args) { this.operations.push({ name: "setScene" }); return super.setScene(...args); }
    setRotations(...args) { this.operations.push({ name: "setRotations" }); return super.setRotations(...args); }
    setRotationAngle(...args) { this.operations.push({ name: "setRotationAngle" }); return super.setRotationAngle(...args); }
  }
  const saved = preset("a", "A", 2);
  saved.configuration.transforms = [{ type: "rotation", plane: [0, 1], speed: 0.3, angleDeg: 45 }];
  const rig = await controller({ presets: [saved], hostClass: RecordingHost });
  rig.viewer.operations = [];
  await rig.handlers.loadPresetById("a");
  const operations = rig.viewer.operations;
  const pauseIndex = operations.findIndex((op) => op.name === "setAnimating" && op.flag === false);
  assert.equal(pauseIndex, 0, "the remote clock must stop before any replacement scene or saved pose is sent");
  for (const name of ["setScene", "setRotations", "setRotationAngle"]) {
    assert.ok(operations.findIndex((op) => op.name === name) > pauseIndex, `${name} must follow the pause`);
  }
  assert.equal(rig.viewer.local.animating, false);
  assert.equal(rig.byId("preset-select").value, "a");
  assert.deepEqual(clone(rig.handlers.captureConfiguration()).transforms, saved.configuration.transforms);
});

test("a queued old Resume cannot resume a newer preset after the old pause reply arrives", async () => {
  class DelayedFirstPauseHost extends DisplayHost {
    constructor(...args) { super(...args); this.pauseReply = deferred(); this.pauseCount = 0; this.animationCalls = []; }
    setAnimating(flag) {
      this.animationCalls.push(flag);
      const result = super.setAnimating(flag);
      if (!flag && this.pauseCount++ === 0) return this.pauseReply.promise;
      return result;
    }
  }
  const rig = await controller({ presets: [preset("a", "A", 2)], hostClass: DelayedFirstPauseHost });
  const oldPause = rig.handlers.setPaused(true);
  await flush();
  assert.deepEqual(rig.viewer.animationCalls, [false]);
  const queuedResume = rig.handlers.setPaused(false);
  await rig.handlers.loadPresetById("a");
  const savedScene = rig.scene();
  assert.deepEqual(rig.viewer.animationCalls, [false, false], "preset pause bypasses the pending reply and queued resume");
  assert.equal(rig.viewer.local.animating, false);
  rig.viewer.pauseReply.resolve(new Map([[1, 999]]));
  await Promise.all([oldPause, queuedResume]);
  await flush();
  assert.deepEqual(rig.viewer.animationCalls, [false, false], "the superseded Resume never reaches the display");
  assert.equal(rig.viewer.local.animating, false);
  assert.deepEqual(rig.scene(), savedScene);
  assert.equal(rig.byId("preset-select").value, "a");
  assert.equal(rig.byId("pause-btn").attributes.get("aria-pressed"), "true");
  assert.match(rig.byId("pause-btn").textContent, /Resume/);
});

// A generated object with triangle faces, as the Clifford torus and Klein bottle endpoints return.
function meshed(seed, dimension = 4) {
  const points = [0, 1, 2].map((corner) => Array.from({ length: dimension }, (_, i) => (i === corner ? seed : 0)));
  return { dimension, points, edges: [[0, 1]], labels: [0, 0, 0], meta: {}, mesh: { kind: "surface", triangles: [[0, 1, 2]] } };
}

async function generate(rig, result) {
  rig.setSeed(2, result.dimension);
  rig.deferGenerate().resolve(result);
  await rig.byId("generate-btn").dispatch("click");
}

test("a newly generated surface starts in hybrid mode and later surfaces keep the chosen mode", async () => {
  const rig = await controller();
  const mode = rig.byId("surface-mode-select");
  assert.equal(mode.disabled, true);
  assert.equal(rig.byId("surface-unavailable").hidden, false);
  assert.equal(rig.byId("surface-scale").hidden, true);

  await generate(rig, meshed(1));
  assert.equal(mode.value, "hybrid");
  assert.equal(mode.disabled, false);
  assert.equal(rig.viewer.local.surfaceMode, "hybrid");
  assert.equal(rig.byId("surface-scale").hidden, false);
  assert.equal(rig.byId("surface-scale-mid").textContent, "W = 0");

  mode.value = "surface";
  await mode.dispatch("change");
  await generate(rig, meshed(2));
  assert.equal(rig.viewer.local.surfaceMode, "surface");
  assert.equal(rig.byId("surface-scale-max").textContent, "+2.00");

  await generate(rig, generated(3, 4));
  assert.equal(rig.viewer.local.surfaceMode, "wireframe");
  assert.equal(mode.value, "surface", "the choice is kept while nothing can use it");
  assert.equal(mode.disabled, true);
});

test("a colour axis the new dimension lacks falls back to automatic", async () => {
  const rig = await controller();
  await generate(rig, meshed(1, 6));
  const axis = rig.byId("surface-color-axis-select");
  assert.equal(axis.options.length, 7);
  axis.value = "5";
  await axis.dispatch("change");
  assert.equal(rig.viewer.local.surface.colorAxis, 5);

  await generate(rig, meshed(1, 4));
  assert.equal(axis.options.length, 5);
  assert.equal(axis.value, "auto");
  assert.equal(rig.viewer.local.surface.colorAxis, null);
});

test("loading a preset restores its surface settings, and old presets restore wireframe", async () => {
  const styled = preset("s", "Styled", 2);
  styled.configuration.surface = { mode: "surface", opacity: 0.5, lighting: 0.25, colorAxis: 0 };
  const rig = await controller({ presets: [styled, preset("old", "Old", 3)] });

  await rig.handlers.loadPresetById("s");
  assert.deepEqual(rig.viewer.local.surface, styled.configuration.surface);
  assert.deepEqual(clone(rig.handlers.captureConfiguration()).surface, styled.configuration.surface);

  await rig.handlers.loadPresetById("old");
  assert.equal(rig.viewer.local.surface.mode, "wireframe");
  rig.runTimers();
  const option = [...rig.byId("preset-select").options].find((candidate) => candidate.value === "old");
  assert.equal(option.textContent, "Old", "a setting the preset predates does not mark it modified");
});

test("generating a surface poses it into W, adding the rotation only when the surface is new", async () => {
  const rig = await controller();
  poses.length = 0;
  await generate(rig, generated(1, 4));
  await generate(rig, meshed(1));
  await generate(rig, meshed(2));
  await generate(rig, meshed(3, 3));
  assert.deepEqual(poses, [{ axis: 3, angleDeg: 20, add: true }, { axis: 3, angleDeg: 20, add: false }]);
});

test("cell controls appear only for a drawn surface in a cell mode, with planes that fit the dimension", async () => {
  const rig = await controller();
  const mode = rig.byId("field-mode-select");
  await generate(rig, meshed(1));
  assert.equal(rig.byId("cell-controls").hidden, true);

  mode.value = "voronoi";
  await mode.dispatch("change");
  assert.equal(rig.viewer.local.field.mode, "voronoi");
  assert.equal(rig.byId("cell-controls").hidden, false);
  assert.equal(rig.byId("mobius-controls").hidden, true);
  assert.equal(rig.byId("surface-color-axis-field").hidden, true);
  assert.equal(rig.byId("field-plane-a-select").options.length, 7);

  await generate(rig, meshed(1, 3));
  assert.deepEqual(rig.viewer.local.field.planeA, [0, 2]);
  assert.equal(rig.viewer.local.field.planeB, null);
  await generate(rig, meshed(1, 4));
  assert.deepEqual(rig.viewer.local.field.planeB, [1, 3], "the plane returns with the dimension");
});

test("loading a preset restores its colour field and phases paused, and Resume and Reset drive them", async () => {
  const cells = preset("c", "Cells", 2);
  cells.configuration.field = {
    ...colorFieldModule.DEFAULT_FIELD, mode: "mobius", seeds: 30, palette: "pastel", softness: 0,
    phases: { angleA: 1, angleB: -1, phase: 0.5, flow: 2 },
  };
  const rig = await controller({ presets: [cells] });
  const pause = rig.byId("field-pause-btn");

  await rig.handlers.loadPresetById("c");
  assert.deepEqual(clone(rig.handlers.captureConfiguration()).field, cells.configuration.field);
  assert.equal(rig.viewer.fieldRunning, false);
  assert.equal(pause.attributes.get("aria-pressed"), "true");

  await pause.dispatch("click");
  assert.equal(rig.viewer.fieldRunning, true);
  await rig.byId("field-reset-btn").dispatch("click");
  assert.deepEqual(rig.viewer.getFieldPhases(), { angleA: 0, angleB: 0, phase: 0, flow: 0 });
});
