import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_FIELD, FIELD_LIMITS, ZERO_PHASES } from "../../frontend/js/color-field.js";
import { PATTERNS, PatternField } from "../../frontend/js/pattern-field.js";

const TAU = 2 * Math.PI;
const NAMES = Object.keys(PATTERNS);
const POINT = [0.3, -0.5, 0.6, 0.2];
const SAMPLES = [[0.2, 0.7], [1.9, 3.1], [4.4, 5.6], [3.3, 0.01]];

function prepare(parameters, options = {}, { flipV = false, phases = ZERO_PHASES } = {}) {
  return new PatternField().prepare({ parameters, flip_v: flipV }, 1, { ...DEFAULT_FIELD, mode: "pattern", ...options }, phases);
}

const same = (a, b, message) => {
  assert.ok(Math.abs(a.value - b.value) < 1e-9, `${message}: value ${a.value} vs ${b.value}`);
  const turn = Math.abs(a.hue - b.hue);
  assert.ok(Math.min(turn, 1 - turn) < 1e-9, `${message}: hue ${a.hue} vs ${b.hue}`);
};

test("every pattern closes without a seam on the torus and the Klein bottle", () => {
  for (const pattern of NAMES) {
    for (const flipV of [false, true]) {
      for (const [u, v] of SAMPLES) {
        const glued = flipV ? [TAU, -v] : [TAU, v];
        const field = prepare([[0, v], flipV ? [TAU, -v] : glued, [u, 0], [u, TAU]], { pattern }, { flipV });
        const values = [0, 1, 2, 3].map((vertex) => field.evaluate(POINT, vertex));
        same(values[0], values[1], `${pattern} u seam${flipV ? " (Klein)" : ""}`);
        same(values[2], values[3], `${pattern} v seam`);
      }
    }
  }
});

test("the flow animation is continuous where its phase wraps", () => {
  for (const pattern of NAMES) {
    for (const point of SAMPLES) {
      const before = prepare([point], { pattern }, { phases: { ...ZERO_PHASES, flow: TAU - 1e-12 } }).evaluate(POINT, 0);
      const after = prepare([point], { pattern }).evaluate(POINT, 0);
      assert.ok(Math.abs(before.value - after.value) < 1e-6, `${pattern}: ${before.value} vs ${after.value}`);
    }
  }
});

test("values stay finite and in range at the extremes and at the spiral centres", () => {
  const extremes = [0, 1].map((end) => Object.fromEntries(Object.entries(FIELD_LIMITS).map(([name, limits]) => [name, limits[end]])));
  const points = [[0, 0, 0, 0], [0.3535533905932738, 0, 0, 0], [-0.3535533905932738, 0, 0, 0], [50, -50, 50, -50]];
  for (const pattern of NAMES) {
    for (const options of extremes) {
      const field = prepare(undefined, { ...options, pattern, coords: "ambient" });
      for (const point of points) {
        const { value, hue } = field.evaluate(point, 0);
        assert.ok(value >= -1 && value <= 1 && hue >= 0 && hue <= 1, `${pattern}: ${value}, ${hue}`);
        const out = new Float32Array(3);
        field.sample(point, out, 0, 0);
        assert.ok([...out].every((c) => c >= 0 && c <= 1), `${pattern}: ${out}`);
      }
    }
  }
});

test("an ambient pattern turns with its own rotation planes, not with the surface", () => {
  const angle = 0.8;
  const turned = [...POINT];
  turned[0] = POINT[0] * Math.cos(angle) - POINT[2] * Math.sin(angle);
  turned[2] = POINT[0] * Math.sin(angle) + POINT[2] * Math.cos(angle);
  for (const pattern of NAMES) {
    const still = prepare(undefined, { pattern, coords: "ambient" }).evaluate(POINT, 0);
    const moved = prepare(undefined, { pattern, coords: "ambient", planeB: null }, { phases: { ...ZERO_PHASES, angleA: angle } });
    same(moved.evaluate(turned, 0), still, pattern);
  }
});

test("a mosaic repeats geometrically: scaling w by the growth factor moves one ring out", () => {
  // With one centre pair and no turn, |w| scaled by growth squared lands on the same cell colour and value.
  const options = { pattern: "mosaic", coords: "ambient", turn: 0, spread: 0.5, growth: 1.5, planeA: null, planeB: null };
  const field = prepare(undefined, options);
  const at = (modulus, argument) => {
    const u = modulus * Math.cos(argument);
    const v = modulus * Math.sin(argument);
    const d = (1 - u) ** 2 + v ** 2;
    const x = (-0.5 * (1 - u * u - v * v)) / d;
    const y = (-0.5 * 2 * v) / d;
    return field.evaluate([x / Math.SQRT2, 0, y / Math.SQRT2, 0], 0);
  };
  same(at(0.4, 1.1), at(0.4 * 1.5 ** 2, 1.1), "two rings out");
});

test("the static phase does what the same amount of flow would", () => {
  for (const pattern of NAMES) {
    const shifted = prepare(SAMPLES, { pattern, phaseShift: 90 });
    const flowed = prepare(SAMPLES, { pattern }, { phases: { ...ZERO_PHASES, flow: TAU / 4 } });
    for (let vertex = 0; vertex < SAMPLES.length; vertex++) same(shifted.evaluate(POINT, vertex), flowed.evaluate(POINT, vertex), pattern);
  }
});
