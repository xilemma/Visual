import { api } from "./api.js";
import { Viewer } from "./viewer.js";
import { DisplayHost } from "./display-host.js";
import { CHANNEL_NAME, loadDisplayPrefs, popupFeatures } from "./display-protocol.js";
import { buildForm, readForm, writeForm, bindSliderPair, RotationPanel, PositionPanel } from "./controls.js";
import { initTooltips } from "./tooltip.js";
import { initLayout } from "./layout.js";
import {
  PresetStore,
  exportPresetBundle,
  exportPresetDocument,
  parsePresetFile,
  uniquePresetName,
  validateConfiguration,
} from "./presets.js";
import { DEFAULT_FIELD, FIELD_LIMITS, PALETTES, fitPlane } from "./color-field.js";
import { defaultColorAxis } from "./surface.js";

initTooltips();
initLayout();

const els = {
  structureSelect: document.getElementById("structure-type-select"),
  structureParams: document.getElementById("structure-params"),
  generateBtn: document.getElementById("generate-btn"),
  structureMeta: document.getElementById("structure-meta"),
  structureError: document.getElementById("structure-error"),

  projectionSelect: document.getElementById("projection-method-select"),
  projectionParams: document.getElementById("projection-params"),
  applyProjectionBtn: document.getElementById("apply-projection-btn"),
  projectionError: document.getElementById("projection-error"),

  rotationControls: document.getElementById("rotation-controls"),
  addRotationBtn: document.getElementById("add-rotation-btn"),
  sliceRotationControls: document.getElementById("slice-rotation-controls"),
  addSliceRotationBtn: document.getElementById("add-slice-rotation-btn"),
  pauseBtn: document.getElementById("pause-btn"),
  resetRotationBtn: document.getElementById("reset-rotation-btn"),

  positionControls: document.getElementById("position-controls"),
  resetPositionBtn: document.getElementById("reset-position-btn"),

  windowEnabledCheckbox: document.getElementById("window-enabled-checkbox"),
  windowRadiusSlider: document.getElementById("window-radius-slider"),
  windowRadiusNumber: document.getElementById("window-radius-number"),
  windowReadout: document.getElementById("window-readout"),

  surfaceMode: document.getElementById("surface-mode-select"),
  surfaceUnavailable: document.getElementById("surface-unavailable"),
  surfaceOpacitySlider: document.getElementById("surface-opacity-slider"),
  surfaceOpacityNumber: document.getElementById("surface-opacity-number"),
  surfaceLightingSlider: document.getElementById("surface-lighting-slider"),
  surfaceLightingNumber: document.getElementById("surface-lighting-number"),
  surfaceColorAxis: document.getElementById("surface-color-axis-select"),
  surfaceScale: document.getElementById("surface-scale"),
  surfaceScaleMin: document.getElementById("surface-scale-min"),
  surfaceScaleMid: document.getElementById("surface-scale-mid"),
  surfaceScaleMax: document.getElementById("surface-scale-max"),
  surfaceColorAxisField: document.getElementById("surface-color-axis-field"),

  fieldMode: document.getElementById("field-mode-select"),
  seedControls: document.getElementById("seed-controls"),
  patternControls: document.getElementById("pattern-controls"),
  fieldPattern: document.getElementById("field-pattern-select"),
  fieldCoords: document.getElementById("field-coords-select"),
  patternNoParameters: document.getElementById("pattern-no-parameters"),
  patternPlaneField: document.getElementById("pattern-plane-field"),
  fieldPatternPlane: document.getElementById("field-pattern-plane-select"),
  fieldSpinControls: document.getElementById("field-spin-controls"),
  cellControls: document.getElementById("cell-controls"),
  mobiusControls: document.getElementById("mobius-controls"),
  fieldRandomSeed: document.getElementById("field-random-seed"),
  fieldPalette: document.getElementById("field-palette-select"),
  fieldPlaneA: document.getElementById("field-plane-a-select"),
  fieldPlaneB: document.getElementById("field-plane-b-select"),
  fieldPauseBtn: document.getElementById("field-pause-btn"),
  fieldResetBtn: document.getElementById("field-reset-btn"),

  sliceEnabled: document.getElementById("slice-enabled-checkbox"),
  sliceFill: document.getElementById("slice-fill-checkbox"),
  sliceEdges: document.getElementById("slice-edges-checkbox"),
  sliceVertices: document.getElementById("slice-vertices-checkbox"),
  sliceColor: document.getElementById("slice-color-select"),
  sliceGhost: document.getElementById("slice-ghost-slider"),
  sliceCountSlider: document.getElementById("slice-count-slider"),
  sliceCountNumber: document.getElementById("slice-count-number"),
  sliceSpacingSlider: document.getElementById("slice-spacing-slider"),
  sliceSpacingNumber: document.getElementById("slice-spacing-number"),
  sliceLayout: document.getElementById("slice-layout-select"),
  sliceGapSlider: document.getElementById("slice-gap-slider"),
  sliceGapNumber: document.getElementById("slice-gap-number"),
  sliceDepthColor: document.getElementById("slice-depth-color-checkbox"),
  sliceUnavailable: document.getElementById("slice-unavailable"),
  sliceReadout: document.getElementById("slice-readout"),

  analyzeBtn: document.getElementById("analyze-btn"),
  metricsReadout: document.getElementById("metrics-readout"),

  dimensionBadge: document.getElementById("current-dimension"),
  canvas: document.getElementById("viewer-canvas"),
  viewerContainer: document.getElementById("viewer-container"),
  viewerDetached: document.getElementById("viewer-detached"),
  viewerDetachedText: document.getElementById("viewer-detached-text"),
  reattachBtn: document.getElementById("reattach-btn"),
  focusDisplayBtn: document.getElementById("focus-display-btn"),
  detachBtn: document.getElementById("detach-btn"),
  viewStatus: document.getElementById("view-status"),
  manualDisplayLink: document.getElementById("display-manual-link"),
  axisLegendX: document.getElementById("axis-legend-x"),
  axisLegendY: document.getElementById("axis-legend-y"),
  axisLegendZ: document.getElementById("axis-legend-z"),

  presetSelect: document.getElementById("preset-select"),
  presetSaveBtn: document.getElementById("preset-save-btn"),
  presetSaveAsBtn: document.getElementById("preset-save-as-btn"),
  presetMenu: document.getElementById("preset-menu"),
  presetRenameBtn: document.getElementById("preset-rename-btn"),
  presetDuplicateBtn: document.getElementById("preset-duplicate-btn"),
  presetDeleteBtn: document.getElementById("preset-delete-btn"),
  presetExportBtn: document.getElementById("preset-export-btn"),
  presetExportAllBtn: document.getElementById("preset-export-all-btn"),
  presetImportBtn: document.getElementById("preset-import-btn"),
  presetFileInput: document.getElementById("preset-file-input"),
  presetStatus: document.getElementById("preset-status"),
  presetNameDialog: document.getElementById("preset-name-dialog"),
  presetNameTitle: document.getElementById("preset-name-title"),
  presetNameInput: document.getElementById("preset-name-input"),
  presetNameConfirm: document.getElementById("preset-name-confirm"),
  presetConflictDialog: document.getElementById("preset-conflict-dialog"),
  presetConflictMessage: document.getElementById("preset-conflict-message"),
};

const localViewer = new Viewer(els.canvas);
const displayChannel =
  typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL_NAME) : { postMessage() {}, close() {}, onmessage: null };
// Same method surface as Viewer; mirrors every call to a detached display window when one is attached.
const viewer = new DisplayHost(localViewer, {
  channel: displayChannel,
  displayUrl: new URL("display.html", window.location.href).href,
  getWindowFeatures: () => popupFeatures(loadDisplayPrefs().bounds, window.screen),
  onModeChange: renderDisplayMode,
  onStatus: setViewStatus,
  onRemoteCommand: (name) => {
    if (name === "togglePause") togglePause();
    else if (name === "reattach") viewer.reattach();
  },
  onDisplayVisibility: renderDisplayMode,
});
const rotationPanel = new RotationPanel(
  els.rotationControls,
  (rotations) => {
    viewer.setRotations(rotations);
    scheduleSessionSave();
  },
  (id, radians) => {
    viewer.setRotationAngle(id, radians);
    scheduleSessionSave();
  }
);
// Slice rows share the live-angle map with the object's rows, so their ids start high to stay distinct.
const sliceRotationPanel = new RotationPanel(
  els.sliceRotationControls,
  (rotations) => {
    viewer.setSliceRotations(rotations);
    scheduleSessionSave();
  },
  (id, radians) => {
    viewer.setRotationAngle(id, radians);
    scheduleSessionSave();
  },
  { idStart: 1001, allowScale: false }
);
viewer.setTransformStateListener((liveAngles) => {
  rotationPanel.updateLiveAngles(liveAngles);
  sliceRotationPanel.updateLiveAngles(liveAngles);
  scheduleSessionSave();
});
viewer.setWindowStateListener(({ visible, total }) => {
  els.windowReadout.textContent = windowEnabled ? `${visible} of ${total} points visible` : "";
});
viewer.setSectionStateListener((stats) => renderSliceReadout(stats));
const positionPanel = new PositionPanel(els.positionControls, (offset) => {
  viewer.setOffset(offset);
  scheduleSessionSave();
});
const presetStore = new PresetStore();

let structuresSchema = {};
let projectionsSchema = {};
let currentDimension = 6;
let structureInputs = {};
let projectionInputs = {};
let rotationsPaused = false;
let windowEnabled = false;
let windowRadius = 3;
let presets = [];
let activePresetId = null;
let sessionSaveTimer = null;
let suppressSessionSave = true;
let pauseChain = Promise.resolve();
let pauseRequestId = 0;
let viewStatusTimer = null;
// Generate, Apply and preset loads share a sequence: only the latest requested scene may commit.
let sceneRequestId = 0;

/** Serialize button changes and ignore stale replies. Preset commits pause synchronously before sending their saved pose. */
function setPaused(paused, { immediate = false } = {}) {
  const requestId = ++pauseRequestId;
  rotationsPaused = paused;
  const apply = () => requestId === pauseRequestId ? viewer.setAnimating(!paused) : null;
  const applied = immediate ? Promise.resolve(apply()) : pauseChain.then(apply);
  const run = applied.then((frozen) => {
    if (requestId !== pauseRequestId) return;
    rotationPanel.setPaused(paused, paused ? frozen : null);
    sliceRotationPanel.setPaused(paused, paused ? frozen : null);
    els.pauseBtn.textContent = paused ? "\u25B6 Resume" : "\u23F8 Pause";
    els.pauseBtn.setAttribute("aria-pressed", String(paused));
  });
  pauseChain = run.catch(() => {});
  return run;
}

function togglePause() {
  setPaused(!rotationsPaused);
  scheduleSessionSave();
}

function setViewStatus(message, kind = "info") {
  els.viewStatus.textContent = message;
  els.viewStatus.dataset.tooltip = message;
  els.viewStatus.classList.toggle("view-status-warn", kind === "warn");
  clearTimeout(viewStatusTimer);
  if (kind !== "warn") viewStatusTimer = setTimeout(() => setViewStatus(""), 6000);
}

const DETACH_LABELS = {
  embedded: "Detach display",
  connecting: "Opening\u2026 (cancel)",
  detached: "Reattach display",
  recovering: "Reattach display",
};

/** Shows the "display is in another window" placeholder and keeps the Detach/Reattach button truthful. */
function renderDisplayMode() {
  const mode = viewer.mode;
  const away = mode === "detached" || mode === "recovering";
  els.viewerContainer.classList.toggle("is-detached", away);
  els.viewerDetached.hidden = !away;
  if (away) els.manualDisplayLink.hidden = true;
  els.detachBtn.textContent = DETACH_LABELS[mode];
  els.detachBtn.setAttribute("aria-pressed", String(mode !== "embedded"));
  els.focusDisplayBtn.hidden = !viewer.hasWindowHandle;
  if (mode === "recovering") {
    els.viewerDetachedText.textContent = "The display window closed or is reloading. Waiting a moment before bringing the view back here\u2026";
  } else if (!viewer.displayVisible) {
    els.viewerDetachedText.textContent =
      "The display window is hidden or covered, so the browser has paused its rendering and the animation. Bring it to the front to continue.";
  } else {
    els.viewerDetachedText.textContent = "The visualization is running in its own window. All controls stay here.";
  }
}

/** Must stay synchronous inside the click handler, or the browser treats the popup as unsolicited and blocks it. */
function handleDetachClick() {
  if (viewer.mode !== "embedded") {
    viewer.reattach();
    return;
  }
  els.manualDisplayLink.hidden = true;
  const result = viewer.detach();
  if (!result.ok) els.manualDisplayLink.hidden = false;
}

const surfaceSliders = {
  opacity: bindSliderPair(els.surfaceOpacitySlider, els.surfaceOpacityNumber, { min: 0.1, max: 1, reset: 1, format: (v) => v.toFixed(2), onChange: () => applySurfaceState() }),
  lighting: bindSliderPair(els.surfaceLightingSlider, els.surfaceLightingNumber, { min: 0, max: 1, reset: 0.8, format: (v) => v.toFixed(2), onChange: () => applySurfaceState() }),
};

const AXIS_NAMES = ["X", "Y", "Z", "W"];
const axisName = (axis) => AXIS_NAMES[axis] ?? `axis ${axis + 1}`;

/** Rebuilds the colour-axis choices for the current dimension; a selection it lacks falls back to automatic. */
function fillColorAxes(selected) {
  els.surfaceColorAxis.innerHTML = "";
  const add = (value, text) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    els.surfaceColorAxis.appendChild(option);
  };
  add("auto", `Automatic (${axisName(defaultColorAxis(currentDimension))})`);
  for (let axis = 0; axis < currentDimension; axis++) {
    add(String(axis), axis < AXIS_NAMES.length ? `Axis ${axis + 1} (${AXIS_NAMES[axis]})` : `Axis ${axis + 1}`);
  }
  els.surfaceColorAxis.value = selected != null && selected < currentDimension ? String(selected) : "auto";
}

function readSurfaceControls() {
  const axis = els.surfaceColorAxis.value;
  return {
    mode: els.surfaceMode.value,
    opacity: surfaceSliders.opacity.get(),
    lighting: surfaceSliders.lighting.get(),
    colorAxis: axis === "auto" || axis === "" ? null : Number(axis),
  };
}

function writeSurfaceControls(surface) {
  fillColorAxes(surface.colorAxis);
  els.surfaceMode.value = surface.mode;
  surfaceSliders.opacity.set(surface.opacity);
  surfaceSliders.lighting.set(surface.lighting);
}

function fieldSlider(id, name, format) {
  const [min, max] = FIELD_LIMITS[name];
  return bindSliderPair(document.getElementById(`field-${id}-slider`), document.getElementById(`field-${id}-number`), {
    min, max, reset: DEFAULT_FIELD[name], format, onChange: () => applySurfaceState(),
  });
}

const whole = (v) => String(Math.round(v));
const twoPlaces = (v) => v.toFixed(2);
const fieldSliders = {
  seeds: fieldSlider("seeds", "seeds", whole),
  softness: fieldSlider("softness", "softness", twoPlaces),
  lambdaMin: fieldSlider("lambda-min", "lambdaMin", twoPlaces),
  lambdaMax: fieldSlider("lambda-max", "lambdaMax", twoPlaces),
  muMin: fieldSlider("mu-min", "muMin", twoPlaces),
  muMax: fieldSlider("mu-max", "muMax", twoPlaces),
  speedA: fieldSlider("speed-a", "speedA", whole),
  speedB: fieldSlider("speed-b", "speedB", whole),
  amplitude: fieldSlider("amplitude", "amplitude", twoPlaces),
  frequency: fieldSlider("frequency", "frequency", twoPlaces),
  freqM: fieldSlider("freq-m", "freqM", whole),
  freqN: fieldSlider("freq-n", "freqN", whole),
  twist: fieldSlider("twist", "twist", twoPlaces),
  growth: fieldSlider("growth", "growth", twoPlaces),
  turn: fieldSlider("turn", "turn", whole),
  spread: fieldSlider("spread", "spread", twoPlaces),
  weighting: fieldSlider("weighting", "weighting", twoPlaces),
  contrast: fieldSlider("contrast", "contrast", twoPlaces),
  phaseShift: fieldSlider("phase-shift", "phaseShift", whole),
  flow: fieldSlider("flow", "flow", twoPlaces),
};

// Which of the shape sliders each pattern reads; contrast, phase and flow apply to all of them.
const PATTERN_SHAPE_ROWS = ["freq-m", "freq-n", "twist", "growth", "turn", "spread", "weighting"];
const PATTERN_SETTINGS = {
  bands: ["freq-m"],
  helix: ["freq-m", "freq-n"],
  checker: ["freq-m", "freq-n"],
  waves: ["freq-m", "freq-n"],
  interference: ["freq-m", "freq-n"],
  rosette: ["freq-m", "freq-n"],
  spiral: ["freq-m", "twist"],
  dual: ["freq-m", "twist", "spread"],
  mosaic: ["freq-m", "growth", "turn", "spread"],
  loxodrome: ["freq-m", "growth", "turn", "spread", "weighting"],
};

// The chosen seed planes outlive a dimension that lacks them, so they return when it comes back.
const seedPlanes = { planeA: DEFAULT_FIELD.planeA, planeB: DEFAULT_FIELD.planeB, patternPlane: DEFAULT_FIELD.patternPlane };
const seedPlaneSelects = { planeA: els.fieldPlaneA, planeB: els.fieldPlaneB, patternPlane: els.fieldPatternPlane };

function addOption(select, value, text) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = text;
  select.appendChild(option);
}

function fillSeedPlanes() {
  const label = (axis) => AXIS_NAMES[axis] ?? String(axis + 1);
  for (const [key, select] of Object.entries(seedPlaneSelects)) {
    select.innerHTML = "";
    if (key !== "patternPlane") addOption(select, "off", "Off");
    for (let i = 0; i < currentDimension; i++) {
      for (let j = i + 1; j < currentDimension; j++) addOption(select, `${i},${j}`, `${label(i)}–${label(j)}`);
    }
    select.value = fitPlane(seedPlanes[key], currentDimension)?.join(",") ?? (key === "patternPlane" ? "0,1" : "off");
  }
}

function readFieldControls() {
  const [low, high] = FIELD_LIMITS.randomSeed;
  const typed = els.fieldRandomSeed.value === "" ? NaN : Number(els.fieldRandomSeed.value);
  const values = Object.fromEntries(Object.entries(fieldSliders).map(([name, slider]) => [name, slider.get()]));
  return {
    ...values,
    seeds: Math.round(values.seeds),
    freqM: Math.round(values.freqM),
    freqN: Math.round(values.freqN),
    pattern: els.fieldPattern.value,
    coords: els.fieldCoords.value,
    patternPlane: fitPlane(seedPlanes.patternPlane, currentDimension),
    mode: els.fieldMode.value,
    randomSeed: Number.isInteger(typed) && typed >= low && typed <= high ? typed : DEFAULT_FIELD.randomSeed,
    palette: els.fieldPalette.value,
    planeA: fitPlane(seedPlanes.planeA, currentDimension),
    planeB: fitPlane(seedPlanes.planeB, currentDimension),
  };
}

function writeFieldControls(field) {
  els.fieldMode.value = field.mode;
  els.fieldPattern.value = field.pattern;
  els.fieldCoords.value = field.coords;
  els.fieldRandomSeed.value = String(field.randomSeed);
  els.fieldPalette.value = field.palette;
  for (const [name, slider] of Object.entries(fieldSliders)) slider.set(field[name]);
  seedPlanes.planeA = field.planeA;
  seedPlanes.planeB = field.planeB;
  seedPlanes.patternPlane = field.patternPlane;
  fillSeedPlanes();
}

function renderFieldPause() {
  const paused = !viewer.fieldRunning;
  els.fieldPauseBtn.textContent = paused ? "▶ Resume colours" : "⏸ Pause colours";
  els.fieldPauseBtn.setAttribute("aria-pressed", String(paused));
}

/** The colour animation has its own clock, separate from the N-D transforms' Pause. */
function setFieldPaused(paused) {
  const settled = viewer.setFieldRunning(!paused);
  renderFieldPause();
  Promise.resolve(settled).then(scheduleSessionSave, () => {});
}

for (const [key, palette] of Object.entries(PALETTES)) addOption(els.fieldPalette, key, palette.label);
writeFieldControls(viewer.field);
renderFieldPause();
viewer.setFieldStateListener(() => scheduleSessionSave());

/** Pushes the surface controls to the Viewer. Without triangles the chosen mode is kept but cannot be changed. */
function applySurfaceState() {
  const available = viewer.surfaceAvailable;
  const options = readSurfaceControls();
  const field = readFieldControls();
  const drawn = available && options.mode !== "wireframe";
  const cells = drawn && field.mode !== "gradient";
  els.surfaceUnavailable.hidden = available;
  els.surfaceMode.disabled = !available;
  for (const control of [
    els.surfaceOpacitySlider, els.surfaceOpacityNumber, els.surfaceLightingSlider, els.surfaceLightingNumber, els.surfaceColorAxis,
    els.fieldMode,
  ]) control.disabled = !drawn;
  els.surfaceColorAxisField.hidden = cells;
  els.surfaceScale.hidden = !drawn || cells;
  els.cellControls.hidden = !cells;
  els.mobiusControls.hidden = field.mode !== "mobius";
  const patterned = field.mode === "pattern";
  const parameterised = Boolean(localViewer.mesh?.parameters);
  const ambient = field.coords === "ambient" || !parameterised;
  els.seedControls.hidden = patterned;
  els.patternControls.hidden = !patterned;
  els.patternNoParameters.hidden = parameterised || field.coords !== "intrinsic";
  els.patternPlaneField.hidden = !ambient;
  els.fieldSpinControls.hidden = patterned && !ambient;
  for (const id of PATTERN_SHAPE_ROWS) {
    document.getElementById(`pattern-row-${id}`).hidden = !PATTERN_SETTINGS[field.pattern]?.includes(id);
  }
  if (drawn) {
    const radius = viewer.surfaceRadius.toFixed(2);
    els.surfaceScaleMin.textContent = `\u2212${radius}`;
    els.surfaceScaleMid.textContent = `${axisName(options.colorAxis ?? defaultColorAxis(currentDimension))} = 0`;
    els.surfaceScaleMax.textContent = `+${radius}`;
  }
  viewer.setSurfaceOptions(options);
  viewer.setFieldOptions(field);
}

// Slider + number pairs for the slice stack; their values are read back by readSliceControls().
const sliceStack = {
  count: bindSliderPair(els.sliceCountSlider, els.sliceCountNumber, { min: 1, max: 24, reset: 1, format: (v) => String(Math.round(v)), onChange: () => applySliceState() }),
  spacing: bindSliderPair(els.sliceSpacingSlider, els.sliceSpacingNumber, { min: 0.01, max: 2, reset: 0.25, format: (v) => v.toFixed(2), onChange: () => applySliceState() }),
  gap: bindSliderPair(els.sliceGapSlider, els.sliceGapNumber, { min: 0.5, max: 10, reset: 3, format: (v) => v.toFixed(1), onChange: () => applySliceState() }),
};

const SLICE_AXES = 3; // the section is cut by the subspace of the first three axes; every further axis is slice depth

function readSliceControls() {
  return {
    enabled: els.sliceEnabled.checked,
    ghost: parseFloat(els.sliceGhost.value),
    fill: els.sliceFill.checked,
    edges: els.sliceEdges.checked,
    vertices: els.sliceVertices.checked,
    colorBy: els.sliceColor.value,
    count: sliceStack.count.get(),
    spacing: sliceStack.spacing.get(),
    layout: els.sliceLayout.value,
    gap: sliceStack.gap.get(),
    depthColor: els.sliceDepthColor.checked,
  };
}

function writeSliceControls(slice) {
  els.sliceEnabled.checked = slice.enabled;
  els.sliceGhost.value = String(slice.ghost);
  els.sliceFill.checked = slice.fill;
  els.sliceEdges.checked = slice.edges;
  els.sliceVertices.checked = slice.vertices;
  els.sliceColor.value = slice.colorBy;
  sliceStack.count.set(slice.count);
  sliceStack.spacing.set(slice.spacing);
  els.sliceLayout.value = slice.layout;
  sliceStack.gap.set(slice.gap);
  els.sliceDepthColor.checked = slice.depthColor;
}

/** Pushes the cross-section controls to the Viewer; a structure without facet data cannot be cut, so the toggle is forced off. */
function applySliceState() {
  const available = viewer.sliceAvailable;
  els.sliceEnabled.disabled = !available;
  els.sliceUnavailable.hidden = available;
  if (!available) els.sliceEnabled.checked = false;
  const options = readSliceControls();
  els.sliceGapSlider.disabled = els.sliceGapNumber.disabled = options.layout !== "spread";
  viewer.setSliceOptions(options);
  positionPanel.setDepthAxes(
    options.enabled ? Array.from({ length: Math.max(0, currentDimension - SLICE_AXES) }, (_, i) => SLICE_AXES + i) : []
  );
  if (!options.enabled) els.sliceReadout.textContent = "";
}

function renderSliceReadout(stats) {
  if (!stats || !stats.enabled || !stats.available) return;
  if (stats.empty) {
    els.sliceReadout.textContent = "Empty: the slice misses the object. Adjust the depth Position axes or the transforms.";
  } else if (stats.kind === "curves") {
    const noun = stats.curves === 1 ? "curve" : "curves";
    els.sliceReadout.textContent = `${stats.curves} ${noun} \u00b7 ${stats.edges} segments \u00b7 length ${stats.length.toFixed(4)}`;
  } else if (stats.kind === "points") {
    els.sliceReadout.textContent = `${stats.vertices} points where the curves cross the slice`;
  } else {
    els.sliceReadout.textContent = `${stats.faces} faces \u00b7 ${stats.edges} edges \u00b7 ${stats.vertices} vertices \u00b7 volume ${stats.volume.toFixed(4)}`;
  }
}

/** Pushes enabled/radius to the Viewer and syncs the slider/number disabled state + readout. */
function applyWindowState() {
  viewer.setWindowRadius(windowEnabled ? windowRadius : Infinity);
  els.windowRadiusSlider.disabled = !windowEnabled;
  els.windowRadiusNumber.disabled = !windowEnabled;
  if (!windowEnabled) els.windowReadout.textContent = "";
}

function populateSelect(select, schema) {
  select.innerHTML = "";
  for (const [key, entry] of Object.entries(schema)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = entry.label;
    select.appendChild(opt);
  }
}

function defaultMatrixJson(dimension) {
  const rows = [0, 1, 2].map((r) => {
    const row = new Array(dimension).fill(0);
    row[r] = 1;
    return row;
  });
  return JSON.stringify(rows);
}

/** Generate rebuilds the projection controls with defaults; prepare the same recipe without changing the live form. */
function defaultProjectionParams(method, dimension) {
  const params = Object.fromEntries(
    Object.entries(projectionsSchema[method].params).map(([name, spec]) => [name, spec.default])
  );
  if (method === "custom" && !params.matrix_json) params.matrix_json = defaultMatrixJson(dimension);
  return params;
}

const STRUCTURE_FIELD_HELP = {
  dimension:
    "How many coordinates each generated point has. Most structures accept 4-12; Root System E_n offers 6, 7, or 8; Clifford Torus, Klein Bottle, 600-cell, 120-cell, and Hopf Fibration are fixed at 4.\n\nTakes effect only after Generate succeeds -- the dimension badge, N-D transform targets, and Projection axis fields all re-clamp to the server's returned value at that point, not before.",
  num_points:
    "How many points to generate. Larger counts render fine, but the Leakage metrics panel subsamples down to 400 points (by default) for responsiveness when you click Analyze, regardless of this setting.",
  radius:
    "Overall radius used by the selected sphere, polytope, Clifford torus, or Hopf fibration (the S^3 each fiber lives on). A structure-generation parameter only -- unrelated to the Projection panel's Stereographic Radius.",
  mode: "'spherical_code' relaxes points apart on the sphere via pairwise repulsion for a more even spread; 'random' leaves them at raw random sphere samples.",
  seed: "Seed for the random number generator. The same seed and parameters always reproduce the exact same point cloud -- change it to get a different random layout without changing anything else.",
  edge_length: "Length of each hypercube edge, i.e. the distance between adjacent vertices.",
  distribution:
    "'gaussian' samples an unbounded normal cloud; 'uniform_ball' fills a solid N-D ball; 'uniform_cube' fills a solid N-D cube.",
  scale: "Overall size multiplier for the selected structure, including Random Point Cloud and Klein Bottle.",
  num_shells: "Number of concentric spherical shells to layer. Each shell is an independently relaxed spherical code at a different radius.",
  points_per_shell: "How many points to place on each shell (total point count = num_shells x points_per_shell).",
  radius_step: "Radius increment between consecutive shells.",
  center_index:
    "0-based index of the point whose Voronoi neighborhood is extracted. Must be less than num_points -- but this field's own max (149) is NOT automatically narrowed to your chosen num_points, so an index too high for a smaller num_points only fails once you click Generate.",
  resolution_u: "Number of samples around the surface's u direction. Total points equal resolution_u x resolution_v; higher values make a denser wireframe.",
  resolution_v: "Number of samples around the surface's v direction. Total points equal resolution_u x resolution_v; higher values make a denser wireframe.",
  num_fibers:
    "How many representative Hopf fibers (circles) to generate, sampled from points spread over the base S^2. Total point count = num_fibers x points_per_fiber.",
  points_per_fiber:
    "How many samples to place around each Hopf fiber's circle. Higher values make each loop look smoother under rotation/projection, at the cost of more points and edges to render.",
  fiber_distribution:
    "'uniform' spaces the base points deterministically and evenly over S^2 (a golden-angle spiral, ignores seed); 'random' scatters them randomly on S^2 using seed.",
};

const PROJECTION_FIELD_HELP = {
  axis_x: "Which N-D coordinate axis maps to the viewer's X axis (1-based). Range is clamped to the structure's current dimension (1..dimension).",
  axis_y: "Which N-D coordinate axis maps to the viewer's Y axis (1-based). Range is clamped to the structure's current dimension (1..dimension).",
  axis_z: "Which N-D coordinate axis maps to the viewer's Z axis (1-based). Range is clamped to the structure's current dimension (1..dimension).",
  seed: "Seed for the random projection matrix. Same seed reproduces the same projection; change it to see a different random 3D 'slice' of the structure.",
  orthonormalize:
    "When on, the random projection matrix's rows are orthonormalized (QR decomposition) so it behaves like a rigid, distance-preserving slice rather than an arbitrary linear map.",
  matrix_json:
    "Your own 3xdimension projection matrix as a JSON array of arrays, e.g. [[1,0,0,...],[0,1,0,...],[0,0,1,...]].\n\nAuto-filled with an identity slice sized to the current dimension whenever this Projection form is rebuilt. Switching methods or clicking Generate discards hand edits.",
  camera_distance:
    "Distance of the virtual camera along each collapsed axis for the perspective divide. Smaller values exaggerate perspective distortion; larger values approach a flat orthogonal look.",
  pole_axis: "Which axis is stereographically collapsed (1-based). 0 is a sentinel meaning 'the last axis', not a literal axis number.",
  radius:
    "Radius of the sphere used for the stereographic projection formula. Unrelated to the Structure panel's own Radius field used when generating hyperspheres/cross-polytopes.",
};

function rebuildStructureForm() {
  const schema = structuresSchema[els.structureSelect.value];
  structureInputs = buildForm(els.structureParams, schema.params, {}, STRUCTURE_FIELD_HELP);
}

// axis_x/axis_y/axis_z/pole_axis are stored and sent to the API as 0-based indices
// (pole_axis's raw -1 sentinel means "last axis"); the UI always displays 1-based
// numbers, so the sentinel displays as 0. These helpers convert only at the DOM edge.
const AXIS_INDEX_FIELDS = ["axis_x", "axis_y", "axis_z", "pole_axis"];

function shiftAxisFieldBounds() {
  for (const name of AXIS_INDEX_FIELDS) {
    const input = projectionInputs[name];
    if (!input) continue;
    if (input.min !== "") input.min = String(Number(input.min) + 1);
    if (input.max !== "") input.max = String(Number(input.max) + 1);
  }
}

function shiftAxisFieldValues() {
  for (const name of AXIS_INDEX_FIELDS) {
    const input = projectionInputs[name];
    if (input) input.value = String(Number(input.value) + 1);
  }
}

/** Reads the Projection form back into 0-based API params (inverse of shiftAxisFieldValues). */
function readProjectionParams() {
  const values = readForm(projectionInputs);
  for (const name of AXIS_INDEX_FIELDS) {
    if (name in values) values[name] -= 1;
  }
  return values;
}

/** Writes 0-based API params into the Projection form, then re-shifts axis fields for display. */
function writeProjectionParams(values) {
  writeForm(projectionInputs, values);
  shiftAxisFieldValues();
}

function rebuildProjectionForm() {
  const method = els.projectionSelect.value;
  const schema = projectionsSchema[method];
  const overrides = {};
  const axisMax = Math.max(0, currentDimension - 1);
  for (const name of ["axis_x", "axis_y", "axis_z", "pole_axis"]) {
    if (schema.params[name]) overrides[name] = { max: axisMax };
  }
  projectionInputs = buildForm(els.projectionParams, schema.params, overrides, PROJECTION_FIELD_HELP);
  if (method === "custom" && projectionInputs.matrix_json && !projectionInputs.matrix_json.value) {
    projectionInputs.matrix_json.value = defaultMatrixJson(currentDimension);
  }
  shiftAxisFieldBounds();
  shiftAxisFieldValues();
}

// What each viewer axis (X/Y/Z) currently represents, per projection method --
// keep in sync with ndstudio/projections/registry.py's build_projection. `params`
// here are the true 0-based values from readProjectionParams(); shown as 1-based.
const AXIS_LEGEND_LABELS = {
  orthogonal: (params) => [
    `dim ${(params.axis_x ?? 0) + 1}`,
    `dim ${(params.axis_y ?? 1) + 1}`,
    `dim ${(params.axis_z ?? 2) + 1}`,
  ],
  perspective: () => ["dim 1", "dim 2", "dim 3"],
  pca: () => ["PC1", "PC2", "PC3"],
  jl: () => ["JL\u00b71", "JL\u00b72", "JL\u00b73"],
  custom: () => ["custom row 1", "custom row 2", "custom row 3"],
  stereographic: (params, dimension) => {
    const pole = params.pole_axis < 0 ? dimension - 1 : params.pole_axis;
    const kept = [];
    for (let i = 0; i < dimension && kept.length < 3; i++) {
      if (i !== pole) kept.push(i);
    }
    return kept.map((d) => `dim ${d + 1}`);
  },
};

function updateAxisLegend(method, params, dimension) {
  const build = AXIS_LEGEND_LABELS[method];
  const [x, y, z] = build ? build(params, dimension) : ["\u2013", "\u2013", "\u2013"];
  els.axisLegendX.textContent = x;
  els.axisLegendY.textContent = y;
  els.axisLegendZ.textContent = z;
  viewer.setLegend([x, y, z]);
}

function renderMeta(meta) {
  const parts = Object.entries(meta || {}).map(([k, v]) => {
    const val = typeof v === "number" ? Math.round(v * 1000) / 1000 : v;
    return `${k}: ${val}`;
  });
  els.structureMeta.textContent = parts.join("  \u2022  ");
}

function pct(x) {
  return `${(x * 100).toFixed(1)}%`;
}

function renderMetrics(result) {
  const c = result.containment;
  const ni = result.neighborhood_inversion;
  const po = result.projected_overlap;
  const rd = result.rank_distortion;
  const ap = result.adjacency_preservation;
  const si = result.sample_info;

  els.metricsReadout.innerHTML = `
    <div class="metric-group">
      <h3>Containment (leakage)</h3>
      <div>Leaked out of container: <strong>${pct(c.leaked_out_fraction)}</strong> (${c.leaked_out_count} pts)</div>
      <div>Apparent (false) containment: <strong>${pct(c.leaked_in_fraction)}</strong> (${c.leaked_in_count} pts)</div>
    </div>
    <div class="metric-group">
      <h3>Neighborhood inversion</h3>
      <div>k-NN inversion rate: <strong>${pct(ni.inversion_rate)}</strong> (k=${ni.k})</div>
      <div>Hard inversions: <strong>${ni.hard_inversion_count}</strong> (${pct(ni.hard_inversion_fraction)})</div>
    </div>
    <div class="metric-group">
      <h3>Projected overlap</h3>
      <div>Newly-overlapping pairs: <strong>${pct(po.overlap_fraction)}</strong></div>
      <div>Packing radius ${po.packing_radius.toFixed(3)} &middot; scale ${po.scale_factor.toFixed(3)}</div>
    </div>
    <div class="metric-group">
      <h3>Rank-order distortion</h3>
      <div>Spearman r: <strong>${rd.spearman_r.toFixed(3)}</strong></div>
      <div>Discordant pairs: <strong>${pct(rd.discordant_fraction)}</strong></div>
    </div>
    <div class="metric-group">
      <h3>Adjacency preservation</h3>
      <div>k-NN edge Jaccard: <strong>${ap.edge_jaccard.toFixed(3)}</strong> (k=${ap.k})</div>
      <div>Components N-D \u2192 3D: ${ap.components_nd} \u2192 ${ap.components_3d}</div>
    </div>
    ${si.sampled ? `<div class="metric-note">Computed on a random subsample of ${si.sample_size} of ${si.original_count} points.</div>` : ""}
  `;
}

function setPresetStatus(message, isError = false) {
  els.presetStatus.textContent = message;
  els.presetStatus.classList.toggle("preset-status-error", isError);
  els.presetStatus.title = message;
}

function captureConfiguration() {
  return {
    structure: {
      type: els.structureSelect.value,
      params: readForm(structureInputs),
    },
    projection: {
      method: els.projectionSelect.value,
      params: readProjectionParams(),
    },
    transforms: rotationPanel.getState(viewer.getRotationAngles()),
    sliceTransforms: sliceRotationPanel.getState(viewer.getRotationAngles()),
    position: positionPanel.getOffset(),
    window: { enabled: windowEnabled, radius: windowRadius },
    slice: readSliceControls(),
    surface: readSurfaceControls(),
    field: { ...readFieldControls(), phases: viewer.getFieldPhases() },
    view: viewer.getView(),
    paused: rotationsPaused,
  };
}

function refreshPresetSelect() {
  const selectedId = activePresetId;
  els.presetSelect.innerHTML = '<option value="">Current session</option>';
  for (const preset of presets) {
    const option = document.createElement("option");
    option.value = preset.id;
    option.textContent = preset.name;
    els.presetSelect.appendChild(option);
  }
  els.presetSelect.value = presets.some((preset) => preset.id === selectedId) ? selectedId : "";
}

function writePresets() {
  presetStore.write(presets);
  refreshPresetSelect();
}

function selectedPreset() {
  return presets.find((preset) => preset.id === activePresetId) || null;
}

function updatePresetDirtyIndicator(configuration) {
  const preset = selectedPreset();
  if (!preset) return;
  const option = [...els.presetSelect.options].find((candidate) => candidate.value === preset.id);
  if (!option) return;
  // Both sides are normalised so presets saved before a setting existed do not read as modified.
  const comparable = (value) =>
    JSON.stringify({ ...validateConfiguration(value, structuresSchema, projectionsSchema), paused: false });
  let dirty = true;
  try {
    dirty = comparable(configuration) !== comparable(preset.configuration);
  } catch {
    // A preset that no longer validates cannot match the current view.
  }
  option.textContent = `${preset.name}${dirty ? " •" : ""}`;
}

function scheduleSessionSave() {
  if (suppressSessionSave || sessionSaveTimer !== null || !viewer.basePoints.length) return;
  sessionSaveTimer = window.setTimeout(() => {
    sessionSaveTimer = null;
    if (suppressSessionSave) return;
    try {
      const configuration = validateConfiguration(captureConfiguration(), structuresSchema, projectionsSchema);
      presetStore.saveSession(configuration, activePresetId);
      updatePresetDirtyIndicator(configuration);
    } catch {
      // Transient form edits (such as an empty number box) are not valid snapshots.
      // Keep the last valid session until the current controls become valid again.
    }
  }, 1000);
}

function askPresetName(title, initialValue, confirmLabel) {
  els.presetNameTitle.textContent = title;
  els.presetNameInput.value = initialValue;
  els.presetNameConfirm.textContent = confirmLabel;
  els.presetNameDialog.returnValue = "";
  els.presetNameDialog.showModal();
  els.presetNameInput.select();
  return new Promise((resolve) => {
    els.presetNameDialog.addEventListener("close", () => {
      const name = els.presetNameInput.value.trim();
      resolve(els.presetNameDialog.returnValue === "confirm" && name ? name : null);
    }, { once: true });
  });
}

function checkedConfiguration() {
  return validateConfiguration(captureConfiguration(), structuresSchema, projectionsSchema);
}

function askImportConflict(name) {
  els.presetConflictMessage.textContent = `A preset named “${name}” already exists.`;
  els.presetConflictDialog.returnValue = "";
  els.presetConflictDialog.showModal();
  return new Promise((resolve) => {
    els.presetConflictDialog.addEventListener("close", () => {
      resolve(els.presetConflictDialog.returnValue || "cancel");
    }, { once: true });
  });
}

async function savePresetAs(initialName = "Untitled preset") {
  const requestedName = await askPresetName("Save preset as", initialName, "Save");
  if (!requestedName) return;
  try {
    await viewer.syncState();
    const configuration = checkedConfiguration();
    const conflict = presets.find((preset) => preset.name.toLocaleLowerCase() === requestedName.toLocaleLowerCase());
    if (conflict) {
      if (!window.confirm(`Replace the existing preset “${conflict.name}”?`)) return;
      conflict.configuration = configuration;
      conflict.modified = new Date().toISOString();
      activePresetId = conflict.id;
    } else {
      const preset = presetStore.create(requestedName, configuration);
      presets.push(preset);
      activePresetId = preset.id;
    }
    writePresets();
    presetStore.saveSession(configuration, activePresetId);
    setPresetStatus(`Saved “${selectedPreset().name}”`);
  } catch (err) {
    setPresetStatus(err.message, true);
  }
}

async function saveCurrentPreset() {
  const preset = selectedPreset();
  if (!preset) {
    await savePresetAs();
    return;
  }
  try {
    await viewer.syncState();
    preset.configuration = checkedConfiguration();
    preset.modified = new Date().toISOString();
    writePresets();
    presetStore.saveSession(preset.configuration, activePresetId);
    setPresetStatus(`Saved “${preset.name}”`);
  } catch (err) {
    setPresetStatus(err.message, true);
  }
}

async function renameSelectedPreset() {
  const preset = selectedPreset();
  if (!preset) return setPresetStatus("Select a named preset first.", true);
  const name = await askPresetName("Rename preset", preset.name, "Rename");
  if (!name || name === preset.name) return;
  if (presets.some((other) => other.id !== preset.id && other.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    return setPresetStatus(`A preset named “${name}” already exists.`, true);
  }
  preset.name = name;
  preset.modified = new Date().toISOString();
  writePresets();
  setPresetStatus(`Renamed to “${name}”`);
}

async function duplicateSelectedPreset() {
  const preset = selectedPreset();
  if (!preset) return setPresetStatus("Select a named preset first.", true);
  const suggestion = uniquePresetName(`${preset.name} copy`, presets);
  const name = await askPresetName("Duplicate preset", suggestion, "Duplicate");
  if (!name) return;
  if (presets.some((other) => other.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    return setPresetStatus(`A preset named “${name}” already exists.`, true);
  }
  const copy = presetStore.create(name, preset.configuration);
  presets.push(copy);
  writePresets();
  setPresetStatus(`Created “${name}”`);
}

function deleteSelectedPreset() {
  const preset = selectedPreset();
  if (!preset) return setPresetStatus("Select a named preset first.", true);
  if (!window.confirm(`Delete preset “${preset.name}”?`)) return;
  presets = presets.filter((other) => other.id !== preset.id);
  activePresetId = null;
  writePresets();
  scheduleSessionSave();
  setPresetStatus(`Deleted “${preset.name}”`);
}

function safeFilename(name) {
  const slug = name.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${slug || "ndstudio-preset"}.ndstudio.json`;
}

function downloadJson(filename, documentValue) {
  const blob = new Blob([`${JSON.stringify(documentValue, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function exportSelectedPreset() {
  const preset = selectedPreset();
  if (!preset) return setPresetStatus("Select a named preset first.", true);
  downloadJson(safeFilename(preset.name), exportPresetDocument(preset));
  setPresetStatus(`Exported “${preset.name}”`);
}

function exportAllPresets() {
  if (!presets.length) return setPresetStatus("There are no named presets to export.", true);
  downloadJson("ndstudio-presets.ndstudio.json", exportPresetBundle(presets));
  setPresetStatus(`Exported ${presets.length} preset${presets.length === 1 ? "" : "s"}`);
}

async function importPresetFile(file) {
  const presetsBeforeImport = JSON.parse(JSON.stringify(presets));
  const activeBeforeImport = activePresetId;
  try {
    if (file.size > 1024 * 1024) throw new Error("Preset files must be 1 MB or smaller.");
    const incoming = parsePresetFile(JSON.parse(await file.text()));
    let importedCount = 0;
    for (const rawPreset of incoming) {
      const configuration = validateConfiguration(rawPreset.configuration, structuresSchema, projectionsSchema);
      const rawName = (String(rawPreset.name || "Imported preset").trim() || "Imported preset").slice(0, 80);
      const conflict = presets.find((preset) => preset.name.toLocaleLowerCase() === rawName.toLocaleLowerCase());
      const resolution = conflict ? await askImportConflict(conflict.name) : "copy";
      if (resolution === "cancel") {
        presets = presetsBeforeImport;
        activePresetId = activeBeforeImport;
        refreshPresetSelect();
        setPresetStatus("Import cancelled");
        return;
      }
      if (conflict && resolution === "replace") {
        conflict.configuration = configuration;
        conflict.modified = new Date().toISOString();
      } else {
        const name = uniquePresetName(rawName, presets);
        const preset = presetStore.create(name, configuration);
        presets.push(preset);
      }
      importedCount += 1;
    }
    // Import adds saved configurations to the library; it does not load a scene or change Save's target.
    writePresets();
    scheduleSessionSave();
    setPresetStatus(`Imported ${importedCount} preset${importedCount === 1 ? "" : "s"}`);
  } catch (err) {
    presets = presetsBeforeImport;
    activePresetId = activeBeforeImport;
    refreshPresetSelect();
    setPresetStatus(`Import failed: ${err.message}`, true);
  } finally {
    els.presetFileInput.value = "";
  }
}

async function applyConfiguration(rawConfiguration, requestId = ++sceneRequestId) {
  const configuration = validateConfiguration(rawConfiguration, structuresSchema, projectionsSchema);
  const structureValues = configuration.structure.params;
  const { dimension, ...structureParams } = structureValues;

  // Preflight both server operations before replacing any visible state.
  const generated = await api.generate(configuration.structure.type, dimension, structureParams);
  if (requestId !== sceneRequestId) return false;
  const recipe = await api.project(
    configuration.projection.method,
    generated.dimension,
    generated.points,
    configuration.projection.params
  );
  if (requestId !== sceneRequestId) return false;

  const previousSuppression = suppressSessionSave;
  suppressSessionSave = true;
  try {
    // Stop the detached clock before restoring phases, without yielding during the scene commit.
    setPaused(true, { immediate: true });
    els.structureSelect.value = configuration.structure.type;
    rebuildStructureForm();
    writeForm(structureInputs, structureValues);

    currentDimension = generated.dimension;
    els.dimensionBadge.textContent = String(currentDimension);
    viewer.setScene(generated.points, generated.edges, generated.labels, recipe, generated.halfspaces ?? null, generated.mesh ?? null);
    renderMeta({ points: generated.points.length, ...generated.meta });
    rotationPanel.setDimension(currentDimension);
    sliceRotationPanel.setDimension(currentDimension);
    positionPanel.setDimension(currentDimension);

    els.projectionSelect.value = configuration.projection.method;
    rebuildProjectionForm();
    writeProjectionParams(configuration.projection.params);
    updateAxisLegend(configuration.projection.method, configuration.projection.params, currentDimension);

    rotationPanel.setState(configuration.transforms);
    sliceRotationPanel.setState(configuration.sliceTransforms);
    positionPanel.setOffset(configuration.position);
    windowEnabled = configuration.window.enabled;
    windowRadius = configuration.window.radius;
    els.windowEnabledCheckbox.checked = windowEnabled;
    els.windowRadiusSlider.value = String(windowRadius);
    els.windowRadiusNumber.value = String(windowRadius);
    applyWindowState();
    writeSliceControls(configuration.slice);
    applySliceState();
    writeSurfaceControls(configuration.surface);
    writeFieldControls(configuration.field);
    // A saved colour animation loads paused, like the transforms; the gradient has nothing to pause.
    setFieldPaused(configuration.field.mode !== "gradient");
    applySurfaceState();
    viewer.setFieldPhases(configuration.field.phases);
    viewer.setView(configuration.view);
    els.metricsReadout.innerHTML = "";
  } finally {
    suppressSessionSave = previousSuppression;
  }
  scheduleSessionSave();
  return requestId === sceneRequestId;
}

async function loadPresetById(id) {
  const requestId = ++sceneRequestId;
  const previousId = activePresetId;
  const preset = presets.find((candidate) => candidate.id === id);
  if (!preset) {
    activePresetId = null;
    refreshPresetSelect();
    return;
  }
  setPresetStatus(`Loading “${preset.name}”…`);
  try {
    if (!(await applyConfiguration(preset.configuration, requestId)) || requestId !== sceneRequestId) return;
    activePresetId = preset.id;
    refreshPresetSelect();
    presetStore.saveSession(captureConfiguration(), activePresetId);
    setPresetStatus(`Loaded “${preset.name}” paused`);
  } catch (err) {
    if (requestId !== sceneRequestId) return;
    activePresetId = previousId;
    refreshPresetSelect();
    setPresetStatus(`Load failed: ${err.message}`, true);
  }
}

async function handleGenerate() {
  const requestId = ++sceneRequestId;
  refreshPresetSelect();
  els.structureError.textContent = "";
  els.projectionError.textContent = "";
  let projecting = false;
  try {
    const structureType = els.structureSelect.value;
    const method = els.projectionSelect.value;
    const values = readForm(structureInputs);
    const { dimension, ...params } = values;
    const result = await api.generate(structureType, dimension, params);
    if (requestId !== sceneRequestId) return false;
    projecting = true;
    const projectionParams = defaultProjectionParams(method, result.dimension);
    const recipe = await api.project(method, result.dimension, result.points, projectionParams);
    if (requestId !== sceneRequestId) return false;

    // Keep the previous scene intact until its replacement points and projection are both ready.
    currentDimension = result.dimension;
    els.dimensionBadge.textContent = String(currentDimension);
    const hadSurface = viewer.surfaceAvailable;
    viewer.setScene(result.points, result.edges, result.labels, recipe, result.halfspaces ?? null, result.mesh ?? null);
    renderMeta({ points: result.points.length, ...result.meta });
    rotationPanel.setDimension(currentDimension);
    sliceRotationPanel.setDimension(currentDimension);
    positionPanel.setDimension(currentDimension);
    applySliceState();
    // A surface replacing a points-and-edges object is shown as one; between surfaces the chosen mode stays.
    if (!hadSurface && viewer.surfaceAvailable) els.surfaceMode.value = "hybrid";
    fillColorAxes(readSurfaceControls().colorAxis);
    fillSeedPlanes();
    applySurfaceState();
    // Unrotated, a surface's two sheets along W can coincide in 3-D and z-fight, so it starts slightly turned into W.
    if (viewer.surfaceAvailable && currentDimension > 3) rotationPanel.poseInto(3, 20, { add: !hadSurface });
    els.projectionSelect.value = method;
    rebuildProjectionForm();
    updateAxisLegend(method, projectionParams, currentDimension);
    scheduleSessionSave();
    return true;
  } catch (err) {
    if (requestId === sceneRequestId) {
      (projecting ? els.projectionError : els.structureError).textContent = err.message;
    }
    return false;
  }
}

async function handleApplyProjection() {
  const requestId = ++sceneRequestId;
  refreshPresetSelect();
  els.projectionError.textContent = "";
  try {
    const method = els.projectionSelect.value;
    const dimension = currentDimension;
    const params = readProjectionParams();
    const recipe = await api.project(method, dimension, viewer.basePoints, params);
    if (requestId !== sceneRequestId) return false;
    viewer.setProjectionRecipe(recipe);
    updateAxisLegend(method, params, dimension);
    scheduleSessionSave();
    return true;
  } catch (err) {
    if (requestId === sceneRequestId) els.projectionError.textContent = err.message;
    return false;
  }
}

async function handleAnalyze() {
  els.metricsReadout.innerHTML = "";
  try {
    const { pointsNd, points3d } = await viewer.getSnapshotForMetrics();
    if (!pointsNd.length || !points3d.length) {
      throw new Error("Generate a structure and apply a projection first.");
    }
    const result = await api.metrics(pointsNd, points3d, {});
    renderMetrics(result);
  } catch (err) {
    els.metricsReadout.innerHTML = `<div class="error-readout">${err.message}</div>`;
  }
}

async function init() {
  [structuresSchema, projectionsSchema] = await Promise.all([api.getStructures(), api.getProjections()]);
  presets = presetStore.list().filter((preset) => preset?.id && preset?.name && preset?.configuration);

  populateSelect(els.structureSelect, structuresSchema);
  populateSelect(els.projectionSelect, projectionsSchema);
  refreshPresetSelect();

  els.structureSelect.addEventListener("change", () => {
    rebuildStructureForm();
    scheduleSessionSave();
  });
  els.projectionSelect.addEventListener("change", () => {
    rebuildProjectionForm();
    scheduleSessionSave();
  });
  els.generateBtn.addEventListener("click", handleGenerate);
  els.applyProjectionBtn.addEventListener("click", handleApplyProjection);
  els.addRotationBtn.addEventListener("click", () => rotationPanel.addRow());
  els.addSliceRotationBtn.addEventListener("click", () => sliceRotationPanel.addRow());
  els.pauseBtn.addEventListener("click", togglePause);
  els.detachBtn.hidden = typeof BroadcastChannel !== "function";
  els.detachBtn.addEventListener("click", handleDetachClick);
  els.reattachBtn.addEventListener("click", () => viewer.reattach());
  els.focusDisplayBtn.addEventListener("click", () => viewer.focusDisplay());
  els.resetRotationBtn.addEventListener("click", () => {
    viewer.resetRotations();
    rotationPanel.resetAngleDisplays();
    sliceRotationPanel.resetAngleDisplays();
    scheduleSessionSave();
  });
  els.resetPositionBtn.addEventListener("click", () => positionPanel.reset());

  const clampWindowRadius = (v) => Math.min(20, Math.max(0.2, v));
  els.windowEnabledCheckbox.addEventListener("change", () => {
    windowEnabled = els.windowEnabledCheckbox.checked;
    applyWindowState();
    scheduleSessionSave();
  });
  els.windowRadiusSlider.addEventListener("input", () => {
    windowRadius = parseFloat(els.windowRadiusSlider.value);
    els.windowRadiusNumber.value = String(windowRadius);
    applyWindowState();
    scheduleSessionSave();
  });
  els.windowRadiusNumber.addEventListener("input", () => {
    const val = parseFloat(els.windowRadiusNumber.value);
    if (Number.isNaN(val)) return; // let them keep typing
    windowRadius = val;
    els.windowRadiusSlider.value = String(clampWindowRadius(val));
    applyWindowState();
    scheduleSessionSave();
  });
  els.windowRadiusNumber.addEventListener("blur", () => {
    const clamped = clampWindowRadius(parseFloat(els.windowRadiusNumber.value) || 3);
    windowRadius = clamped;
    els.windowRadiusNumber.value = String(clamped);
    els.windowRadiusSlider.value = String(clamped);
    applyWindowState();
    scheduleSessionSave();
  });
  for (const control of [els.sliceEnabled, els.sliceFill, els.sliceEdges, els.sliceVertices, els.sliceColor, els.sliceLayout, els.sliceDepthColor]) {
    control.addEventListener("change", applySliceState);
  }
  els.sliceGhost.addEventListener("input", applySliceState);
  els.surfaceMode.addEventListener("change", applySurfaceState);
  els.surfaceColorAxis.addEventListener("change", applySurfaceState);
  for (const control of [els.fieldMode, els.fieldPalette, els.fieldPattern, els.fieldCoords]) control.addEventListener("change", applySurfaceState);
  els.fieldRandomSeed.addEventListener("input", applySurfaceState);
  for (const [key, select] of Object.entries(seedPlaneSelects)) {
    select.addEventListener("change", () => {
      seedPlanes[key] = select.value === "off" ? null : select.value.split(",").map(Number);
      applySurfaceState();
    });
  }
  els.fieldPauseBtn.addEventListener("click", () => setFieldPaused(viewer.fieldRunning));
  els.fieldResetBtn.addEventListener("click", () => {
    viewer.resetFieldAnimation();
    scheduleSessionSave();
  });
  els.analyzeBtn.addEventListener("click", handleAnalyze);

  els.presetSelect.addEventListener("change", () => {
    const id = els.presetSelect.value;
    if (id) loadPresetById(id);
    else {
      sceneRequestId += 1;
      activePresetId = null;
      setPresetStatus("Current session");
      scheduleSessionSave();
    }
  });
  els.presetSaveBtn.addEventListener("click", saveCurrentPreset);
  els.presetSaveAsBtn.addEventListener("click", () => {
    const preset = selectedPreset();
    savePresetAs(preset ? uniquePresetName(`${preset.name} copy`, presets) : "Untitled preset");
  });
  els.presetRenameBtn.addEventListener("click", renameSelectedPreset);
  els.presetDuplicateBtn.addEventListener("click", duplicateSelectedPreset);
  els.presetDeleteBtn.addEventListener("click", deleteSelectedPreset);
  els.presetExportBtn.addEventListener("click", exportSelectedPreset);
  els.presetExportAllBtn.addEventListener("click", exportAllPresets);
  els.presetImportBtn.addEventListener("click", () => els.presetFileInput.click());
  els.presetFileInput.addEventListener("change", () => {
    const [file] = els.presetFileInput.files;
    if (file) importPresetFile(file);
  });
  for (const button of els.presetMenu.querySelectorAll("button")) {
    button.addEventListener("click", () => { els.presetMenu.open = false; });
  }
  document.addEventListener("input", scheduleSessionSave);
  document.addEventListener("change", scheduleSessionSave);
  viewer.setViewChangeListener(scheduleSessionSave);
  window.addEventListener("beforeunload", () => {
    try {
      presetStore.saveSession(checkedConfiguration(), activePresetId);
    } catch {
      // Keep the last valid session if a form is incomplete during navigation.
    }
  });

  rebuildStructureForm();
  rebuildProjectionForm();
  const session = presetStore.loadSession();
  if (session?.configuration) {
    const requestId = ++sceneRequestId;
    try {
      const applied = await applyConfiguration(session.configuration, requestId);
      suppressSessionSave = false;
      if (!applied || requestId !== sceneRequestId) {
        scheduleSessionSave();
        return;
      }
      activePresetId = presets.some((preset) => preset.id === session.activePresetId)
        ? session.activePresetId
        : null;
      refreshPresetSelect();
      updatePresetDirtyIndicator(captureConfiguration());
      setPresetStatus("Restored previous session paused");
      scheduleSessionSave();
      return;
    } catch (err) {
      if (requestId !== sceneRequestId) {
        suppressSessionSave = false;
        scheduleSessionSave();
        return;
      }
      setPresetStatus(`Session restore skipped: ${err.message}`, true);
    }
  }

  suppressSessionSave = true;
  rotationPanel.setDimension(currentDimension);
  sliceRotationPanel.setDimension(currentDimension);
  rotationPanel.addRow();
  positionPanel.setDimension(currentDimension);
  await handleGenerate();
  suppressSessionSave = false;
  scheduleSessionSave();
}

init()
  .catch((err) => {
    els.structureError.textContent = `Failed to initialize: ${err.message}`;
  })
  .finally(() => viewer.start());

window.addEventListener("pagehide", () => viewer.announceClosing());

// Handles for manual inspection and scripted checks.
window.ndDebug = { viewer, localViewer };
