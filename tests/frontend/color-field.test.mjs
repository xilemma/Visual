import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CellField, DEFAULT_FIELD, FIELD_LIMITS, MAX_SEEDS, PALETTES, ZERO_PHASES,
  advancePhases, fitPlane, gradientSampler, makeSeeds, sanitizeField, seedColor,
} from "../../frontend/js/color-field.js";
import { rotatePlane } from "../../frontend/js/mathnd.js";

// A Clifford torus of radius 1.
const VERTICES = Array.from({ length: 24 * 24 }, (_, k) => {
  const u = (2 * Math.PI * Math.floor(k / 24)) / 24;
  const v = (2 * Math.PI * (k % 24)) / 24;
  return [Math.cos(u), Math.sin(u), Math.cos(v), Math.sin(v)].map((x) => x * Math.SQRT1_2);
});

const prepare = (options = {}, phases = ZERO_PHASES, vertices = VERTICES, radius = 1) =>
  new CellField().prepare(vertices, radius, { mode: "mobius", ...options }, phases);
const sample = (field, point) => {
  const out = [0, 0, 0];
  field.sample(point, out, 0);
  return out;
};
const squared = (a, b) => a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0);
const close = (a, b, eps = 1e-12) => a.every((v, i) => Math.abs(v - b[i]) <= eps);

test("seeds are reproducible mesh vertices and growing the count keeps the earlier ones", () => {
  const seeds = makeSeeds(VERTICES, 8, 5);
  assert.deepEqual(makeSeeds(VERTICES, 8, 5), seeds);
  assert.deepEqual(makeSeeds(VERTICES, 20, 5).slice(0, 8), seeds);
  assert.notDeepEqual(makeSeeds(VERTICES, 8, 6), seeds);
  assert.ok(seeds.every((seed) => VERTICES.some((v) => close(v, seed.position))));
  assert.equal(new Set(seeds.map((seed) => seed.position.join())).size, 8);
});

test("Voronoi mode ignores the weights; Mobius mode applies lambda |x - p|^2 - mu", () => {
  const options = { seeds: 6, softness: 0, lambdaMin: 0.3, lambdaMax: 3, muMin: -0.5, muMax: 0.5 };
  for (const mode of ["voronoi", "mobius"]) {
    const field = prepare({ ...options, mode });
    const seeds = field.seeds();
    if (mode === "voronoi") assert.ok(seeds.every((s) => s.lambda === 1 && s.mu === 0));
    else assert.ok(new Set(seeds.map((s) => s.lambda)).size > 1 && seeds.every((s) => s.lambda > 0));
    for (const point of VERTICES.slice(0, 100)) {
      const d = seeds.map((s) => s.lambda * squared(point, s.position) - s.mu);
      const nearest = d.indexOf(Math.min(...d));
      assert.deepEqual(field.weights(point), seeds.map((_, i) => (i === nearest ? 1 : 0)));
      assert.ok(close(sample(field, point), seedColor(DEFAULT_FIELD.palette, nearest)));
    }
  }
});

test("softmax weights are normalised, favour the nearest seed and blend in linear light", () => {
  const field = prepare({ seeds: 10, softness: 0.2 });
  const seeds = field.seeds();
  for (const point of VERTICES.slice(0, 50)) {
    const weights = field.weights(point);
    assert.ok(Math.abs(weights.reduce((a, b) => a + b, 0) - 1) < 1e-12);
    const d = seeds.map((s) => s.lambda * squared(point, s.position) - s.mu);
    const minimum = Math.min(...d);
    const raw = d.map((v) => Math.exp(-(v - minimum) / 0.2));
    const total = raw.reduce((a, b) => a + b, 0);
    assert.ok(close(weights, raw.map((w) => w / total), 1e-12));
    const expected = [0, 1, 2].map((c) => weights.reduce((sum, w, i) => sum + w * seedColor("spectral", i)[c], 0));
    assert.ok(close(sample(field, point), expected, 1e-12));
  }
});

test("softness zero picks the lowest index on a tie", () => {
  const field = prepare({ mode: "voronoi", softness: 0, seeds: 2 }, ZERO_PHASES, [[1, 0], [-1, 0]]);
  assert.deepEqual(field.weights([0, 0]), [1, 0]);
});

test("extreme options and coordinates never give nonfinite colours", () => {
  const extremes = [0, 1].map((end) => Object.fromEntries(Object.entries(FIELD_LIMITS).map(([name, limits]) => [name, limits[end]])));
  const hostile = { softness: NaN, lambdaMin: -5, lambdaMax: Infinity, muMin: "x", seeds: 1e9, randomSeed: -1, palette: "nope" };
  const points = [[0, 0, 0, 0], [1e9, -1e9, 1e9, 0], [1e200, 1e200, 1e200, 1e200], VERTICES[3]];
  for (const options of [...extremes, hostile, { softness: 1e-12 }]) {
    for (const radius of [0.1, 50]) {
      const field = prepare(options, { angleA: 9, angleB: -9, phase: 100 }, VERTICES, radius);
      for (const point of points) {
        assert.ok(sample(field, point).every((c) => Number.isFinite(c) && c >= 0 && c <= 1 + 1e-9), JSON.stringify(options));
      }
    }
  }
  assert.equal(sanitizeField(hostile).seeds, MAX_SEEDS);
  assert.equal(sanitizeField(hostile).softness, DEFAULT_FIELD.softness);
});

test("seeds turn in their own planes without disturbing their radius", () => {
  const options = { seeds: 5, mode: "voronoi", planeA: [0, 3], planeB: [1, 2] };
  const still = prepare(options).seeds().map((s) => s.position);
  const turned = prepare(options, { angleA: 0.4, angleB: 1.1, phase: 0 }).seeds().map((s) => s.position);
  const expected = rotatePlane(rotatePlane(still, 0, 3, 0.4), 1, 2, 1.1);
  turned.forEach((p, i) => assert.ok(close(p, expected[i])));
  turned.forEach((p) => assert.ok(Math.abs(Math.hypot(...p) - 1) < 1e-12));
  const unusable = prepare({ ...options, planeA: [0, 7], planeB: null }, { angleA: 1, angleB: 1, phase: 0 });
  assert.deepEqual(unusable.seeds().map((s) => s.position), still);
});

test("weights oscillate only in Mobius mode and stay positive", () => {
  const options = { seeds: 4, amplitude: 1, lambdaMin: 0.1, lambdaMax: 0.1 };
  const at = (mode, phase) => prepare({ ...options, mode }, { ...ZERO_PHASES, phase }).seeds();
  assert.deepEqual(at("voronoi", 0), at("voronoi", 2));
  const a = at("mobius", 0);
  const b = at("mobius", 2);
  assert.ok(a.some((s, i) => s.lambda !== b[i].lambda && s.mu !== b[i].mu));
  assert.ok([...a, ...b].every((s) => s.lambda > 0));
});

test("fields work in any dimension", () => {
  for (const dimension of [2, 3, 7]) {
    const vertices = Array.from({ length: 20 }, (_, k) => Array.from({ length: dimension }, (__, a) => Math.sin(k * (a + 1))));
    const field = prepare({ seeds: 5 }, { angleA: 1, angleB: 2, phase: 3 }, vertices, 2);
    assert.equal(field.dimension, dimension);
    assert.ok(sample(field, vertices[0]).every(Number.isFinite));
  }
});

test("a prepared field reuses its arrays and seeds", () => {
  const field = prepare({ seeds: 8 });
  const { _positions, _colors, _seeds } = field;
  field.prepare(VERTICES, 1, { mode: "mobius", seeds: 8 }, { angleA: 1, angleB: 1, phase: 1 });
  assert.ok(field._positions === _positions && field._colors === _colors && field._seeds === _seeds);
});

test("phases advance at their own rates and stay wrapped", () => {
  const options = { speedA: 90, speedB: -90, frequency: 0.5, flow: 0.25 };
  const once = advancePhases(ZERO_PHASES, options, 1);
  assert.ok(close([once.angleA, once.angleB, once.phase, once.flow], [Math.PI / 2, 1.5 * Math.PI, Math.PI, Math.PI / 2], 1e-12));
  const later = advancePhases(once, options, 1000);
  assert.ok(Object.values(later).every((v) => v >= 0 && v < 2 * Math.PI));
  assert.deepEqual(fitPlane([0, 3], 4), [0, 3]);
  for (const bad of [null, [1, 1], [0, 4], [0.5, 1], [0]]) assert.equal(fitPlane(bad, 4), null);
});

test("every palette gives distinct, stable seed colours", () => {
  for (const [name, palette] of Object.entries(PALETTES)) {
    const count = palette.discrete ? palette.colors.length : MAX_SEEDS;
    const colors = Array.from({ length: count }, (_, i) => seedColor(name, i));
    assert.equal(new Set(colors.map(String)).size, count, name);
    assert.ok(colors.flat().every((c) => c >= 0 && c <= 1));
  }
});

test("the gradient sampler clamps and falls back to the default axis", () => {
  const out = [0, 0, 0];
  const edge = [0, 0, 0];
  gradientSampler(4, 9, 1).sample([0, 0, 0, 7], out, 0);
  gradientSampler(4, 3, 1).sample([0, 0, 0, 1], edge, 0);
  assert.deepEqual(out, edge);
});
