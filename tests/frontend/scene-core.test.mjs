import assert from "node:assert/strict";
import { test } from "node:test";

import { applyPerspective, applyProjection, applyRotations, applyStereographic, translate, windowFilter } from "../../frontend/js/mathnd.js";
import { MAX_DT_SECONDS, SceneCore, computeFrame } from "../../frontend/js/scene-core.js";

const POINTS = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
  [-2, 0.5, 0, 0],
];
const EDGES = [[0, 1], [1, 2], [2, 3], [3, 4]];
const RECIPE = { kind: "matrix", matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], mean: null };

function makeScene({ speeds = [1] } = {}) {
  const scene = new SceneCore();
  scene.setStructure(POINTS.map((p) => p.slice()), EDGES, null);
  scene.setProjectionRecipe(RECIPE);
  scene.setOffset([0, 0, 0, 0]);
  scene.setRotations(speeds.map((speed, i) => ({ id: i + 1, type: "rotation", plane: [0, i + 1], speed })));
  return scene;
}

const near = (a, b) => Math.abs(a - b) < 1e-12;

test("tick uses dt = 0 on the first frame and clamps long gaps", () => {
  const scene = makeScene();
  scene.tick(5000);
  assert.equal(scene.rotations[0].angle, 0);
  scene.tick(5100);
  assert.ok(near(scene.rotations[0].angle, 0.1));
  scene.tick(60_000);
  assert.ok(near(scene.rotations[0].angle, 0.1 + MAX_DT_SECONDS));
});

test("pausing freezes every phase exactly and resuming continues without a jump", () => {
  const scene = makeScene({ speeds: [0.7, -1.3] });
  let t = 0;
  for (; t <= 1000; t += 16) scene.tick(t);
  const frozen = [...scene.getRotationAngles()];

  scene.setAnimating(false);
  for (; t <= 3000; t += 16) scene.tick(t);
  assert.deepEqual([...scene.getRotationAngles()], frozen);

  scene.setAnimating(true);
  scene.tick(t);
  const resumed = scene.getRotationAngles();
  const dt = 0.016;
  assert.ok(near(resumed.get(1), frozen[0][1] + 0.7 * dt));
  assert.ok(near(resumed.get(2), frozen[1][1] - 1.3 * dt));
});

test("resetClock makes the next tick see dt = 0", () => {
  const scene = makeScene();
  scene.tick(0);
  scene.tick(100);
  const before = scene.rotations[0].angle;
  scene.resetClock();
  scene.tick(50_000);
  assert.equal(scene.rotations[0].angle, before);
});

test("setRotations keeps live angles by id; new rows start at 0 and removed rows vanish", () => {
  const scene = makeScene({ speeds: [1, 1] });
  scene.setRotationAngle(1, 0.5);
  scene.setRotationAngle(2, 1.5);
  scene.setRotations([
    { id: 2, type: "rotation", plane: [0, 2], speed: 2 },
    { id: 3, type: "scale", plane: [1, 1], speed: 0.1 },
  ]);
  assert.deepEqual([...scene.getRotationAngles()], [[2, 1.5], [3, 0]]);
  assert.equal(scene.rotations[0].speed, 2);
});

test("setRotationAngle overrides one row exactly and ignores unknown ids", () => {
  const scene = makeScene({ speeds: [1, 1] });
  scene.setRotationAngle(2, 2.25);
  scene.setRotationAngle(99, 5);
  assert.deepEqual([...scene.getRotationAngles()], [[1, 0], [2, 2.25]]);
});

test("setStructure and resetRotations zero every phase", () => {
  const scene = makeScene({ speeds: [1, 1] });
  scene.setRotationAngle(1, 1);
  scene.setRotationAngle(2, 2);
  scene.resetRotations();
  assert.deepEqual([...scene.getRotationAngles()], [[1, 0], [2, 0]]);

  scene.setRotationAngle(1, 1);
  scene.setStructure(POINTS, EDGES, null);
  assert.deepEqual([...scene.getRotationAngles()], [[1, 0], [2, 0]]);
});

test("setWindowRadius treats null, non-finite and non-positive values as disabled", () => {
  const scene = new SceneCore();
  for (const bad of [null, undefined, 0, -1, NaN, Infinity]) {
    scene.setWindowRadius(2);
    scene.setWindowRadius(bad);
    assert.equal(scene.windowRadius, Infinity);
  }
  scene.setWindowRadius(2.5);
  assert.equal(scene.windowRadius, 2.5);
});

test("computeFrame equals rotations -> offset -> window -> projection composed by hand", () => {
  const scene = makeScene({ speeds: [1, 1] });
  scene.setRotationAngle(1, 0.4);
  scene.setRotationAngle(2, -0.9);
  scene.setOffset([0.3, -0.2, 0, 0.1]);
  scene.setWindowRadius(1.5);

  const frame = computeFrame(scene);
  const moved = translate(applyRotations(POINTS, scene.rotations), [0.3, -0.2, 0, 0.1]);
  const windowed = windowFilter(moved, EDGES, 1.5);

  assert.ok(frame.points.length < POINTS.length, "the window must drop at least one point");
  assert.deepEqual(frame.points, windowed.points);
  assert.deepEqual(frame.edges, windowed.edges);
  assert.deepEqual(frame.indices, windowed.indices);
  assert.deepEqual(frame.projected, applyProjection(windowed.points, RECIPE));
  for (const [a, b] of frame.edges) assert.ok(a < frame.points.length && b < frame.points.length);
});

test("computeFrame is null until both a structure and a projection recipe exist", () => {
  const scene = new SceneCore();
  assert.equal(computeFrame(scene), null);
  scene.setStructure(POINTS, EDGES, null);
  assert.equal(computeFrame(scene), null);
  scene.setProjectionRecipe(RECIPE);
  assert.ok(computeFrame(scene));
  assert.equal(scene.tick(0) !== null, true);
});

test("computeSnapshot is consistent and independent of the render clock", () => {
  const scene = makeScene();
  scene.setAnimating(false);
  scene.tick(0);
  const drawn = scene.getSnapshotForMetrics();

  scene.setOffset([1, 0, 0, 0]);
  assert.equal(scene.getSnapshotForMetrics().pointsNd, drawn.pointsNd, "the last drawn frame stays stale until the next tick");

  const fresh = scene.computeSnapshot();
  assert.notDeepEqual(fresh.pointsNd, drawn.pointsNd);
  assert.equal(fresh.pointsNd.length, fresh.points3d.length);

  scene.tick(16);
  assert.deepEqual(scene.getSnapshotForMetrics(), fresh);
  assert.deepEqual(new SceneCore().computeSnapshot(), { pointsNd: [], points3d: [] });
});

test("listeners are throttled to 10 Hz; phases only emit while animating, window counts always", () => {
  const scene = makeScene();
  const phases = [];
  const counts = [];
  scene.setTransformStateListener((angles) => phases.push(angles));
  scene.setWindowStateListener((state) => counts.push(state));

  for (let t = 0; t <= 250; t += 25) scene.tick(t);
  assert.equal(phases.length, 3);
  assert.equal(counts.length, 3);
  assert.ok(phases[0] instanceof Map);
  assert.deepEqual(counts[0], { visible: 5, total: 5 });

  scene.setAnimating(false);
  for (let t = 275; t <= 575; t += 25) scene.tick(t);
  assert.equal(phases.length, 3);
  assert.equal(counts.length, 6);
});

test("finite nonlinear projections retain the reference formulas", () => {
  assert.deepEqual(applyPerspective([[1, 2, 3, 1]], 4), [[4 / 3, 8 / 3, 4]]);
  assert.deepEqual(applyPerspective([[1, 2, 3, 1, -4]], 4), [[4 / 7, 8 / 7, 12 / 7]]);
  assert.deepEqual(applyStereographic([[1, 2, 3, 0.5]], -1, 2), [[4 / 3, 8 / 3, 4]]);
  assert.deepEqual(applyStereographic([[0.5, 1, 2, 3]], 0, 2), [[4 / 3, 8 / 3, 4]]);
});

test("perspective and stereographic omit exact and near poles on either side", () => {
  for (const [scale, project] of [
    [4, (points) => applyPerspective(points, 4)],
    [0.1, (points) => applyStereographic(points, -1, 0.1)],
  ]) {
    const poles = [0, -0.5e-8, 0.5e-8].map((relativeGap) => [0, 0, 0, scale * (1 + relativeGap)]);
    for (const p of project(poles)) assert.ok(p.every(Number.isNaN), "a singular point must never become a bogus origin");
    const awayFromPoles = [-2e-8, 2e-8].map((relativeGap) => [1, 2, 3, scale * (1 + relativeGap)]);
    for (const p of project(awayFromPoles)) assert.ok(p.every(Number.isFinite));
  }
});

test("perspective checks poles created by an earlier dimensional collapse", () => {
  const [singular, regular] = applyPerspective([[1, 2, 3, 2, 2], [1, 2, 3, 1, 2]], 4);
  assert.ok(singular.every(Number.isNaN));
  assert.deepEqual(regular, [4, 8, 12]);
});

test("the first stereographic cross-polytope frame omits its pole and incident edges", () => {
  const scene = new SceneCore();
  const points = [];
  const edges = [];
  for (let axis = 0; axis < 4; axis++) {
    for (const sign of [1, -1]) {
      const p = [0, 0, 0, 0];
      p[axis] = sign;
      points.push(p);
    }
  }
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (Math.floor(i / 2) !== Math.floor(j / 2)) edges.push([i, j]);
    }
  }
  scene.setStructure(points, edges, null);
  scene.setProjectionRecipe({ kind: "stereographic", pole_axis: -1, radius: 1 });
  const frame = scene.tick(0);
  assert.deepEqual(frame.indices, [0, 1, 2, 3, 4, 5, 7]);
  assert.equal(frame.edges.length, 18);
  assert.ok(frame.projected.flat().every(Number.isFinite));
  assert.ok(new Float32Array(frame.projected.flat()).every(Number.isFinite));
  for (const [a, b] of frame.edges) assert.ok(a < 7 && b < 7);
});

test("projection clipping composes with the focus window, original colors, and edge remapping", () => {
  const scene = new SceneCore();
  const points = [[10, 0, 0, 0], [1, 0, 0, 0], [1, 1, 1, 4], [0, 1, 0, 0], [0, 1, 0, 4 - 1e-9], [0, 0, 1, 0]];
  const labels = [6, 9, 13, 2, 15, 4];
  scene.setStructure(points, [[0, 1], [1, 2], [2, 3], [1, 3], [3, 4], [3, 5]], labels);
  scene.setProjectionRecipe({ kind: "perspective", camera_distance: 4 });
  scene.setWindowRadius(5);
  const counts = [];
  scene.setWindowStateListener((count) => counts.push(count));
  const frame = scene.tick(0);
  assert.deepEqual(frame.points, [points[1], points[3], points[5]]);
  assert.deepEqual(frame.projected, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  assert.deepEqual(frame.indices, [1, 3, 5]);
  assert.deepEqual(frame.indices.map((i) => scene.labels[i]), [9, 2, 4]);
  assert.deepEqual(frame.edges, [[0, 1], [1, 2]]);
  assert.deepEqual(scene.getSnapshotForMetrics(), { pointsNd: frame.points, points3d: frame.projected });
  assert.deepEqual(counts, [{ visible: 5, total: 6 }], "focus-window counts describe the pre-projection window");
  assert.deepEqual(scene.labels, labels);
  assert.equal(scene.basePoints, points);
});

test("frames omit non-finite and Float32-overflow positions without clamping valid points", () => {
  const scene = new SceneCore();
  const points = [[1e39, 0, 0, 0], [2e38, 0, 0, 0], [Infinity, 1, 0, 0], [NaN, 0, 0, 0], [1, 2, 3, 0]];
  scene.setStructure(points, [[0, 1], [1, 4], [2, 4], [3, 4]], null);
  scene.setProjectionRecipe(RECIPE);
  const frame = scene.tick(0);
  assert.deepEqual(frame.indices, [1, 4]);
  assert.deepEqual(frame.projected, [[2e38, 0, 0], [1, 2, 3]]);
  assert.deepEqual(frame.edges, [[0, 1]]);
  assert.ok(new Float32Array(frame.projected.flat()).every(Number.isFinite));
  assert.deepEqual(scene.computeSnapshot(), { pointsNd: frame.points, points3d: frame.projected });
});

test("animation clears an all-clipped frame and restores points and edges after crossing the pole", () => {
  const scene = new SceneCore();
  scene.setStructure([[0, 1, 0, 4], [0, -1, 0, 4]], [[0, 1]], [3, 5]);
  scene.setProjectionRecipe({ kind: "perspective", camera_distance: 4 });
  scene.setRotations([{ id: 1, plane: [0, 3], speed: 1 }]);
  scene.tick(0);
  const beforePole = scene.tick(100);
  assert.equal(beforePole.projected.length, 2);
  scene.setRotationAngle(1, 0);
  scene.setAnimating(false);
  const atPole = scene.tick(200);
  assert.ok(atPole, "empty geometry still needs a frame so Viewer clears its old buffers");
  assert.deepEqual(atPole.points, []);
  assert.deepEqual(atPole.projected, []);
  assert.deepEqual(atPole.edges, []);
  assert.deepEqual(atPole.indices, []);
  assert.deepEqual(scene.getSnapshotForMetrics(), { pointsNd: [], points3d: [] });
  assert.deepEqual(scene.computeSnapshot(), { pointsNd: [], points3d: [] });
  scene.setAnimating(true);
  const afterPole = scene.tick(300);
  assert.deepEqual(afterPole.indices, [0, 1]);
  assert.deepEqual(afterPole.edges, [[0, 1]]);
  assert.ok(afterPole.projected.flat().every(Number.isFinite));
  assert.equal(scene.getSnapshotForMetrics().pointsNd.length, scene.getSnapshotForMetrics().points3d.length);
});

test("the colour field has its own clock, which only advances while cells are being drawn", () => {
  const scene = makeScene();
  const run = () => {
    scene.tick(1000);
    scene.tick(1050);
  };
  run();
  assert.equal(scene.getFieldPhases().angleA, 0, "nothing to animate in gradient wireframe");
  assert.equal(scene.colorField(), null);

  const mesh = { kind: "surface", triangles: [[0, 1, 2]] };
  scene.setScene(POINTS.map((p) => p.slice()), EDGES, null, RECIPE, null, mesh);
  scene.setSurfaceOptions({ mode: "surface" });
  scene.setFieldOptions({ mode: "voronoi" });
  scene.setAnimating(false);
  scene.resetClock();
  run();
  const moved = scene.getFieldPhases();
  assert.ok(moved.angleA > 0, "pausing the transforms does not pause the colours");

  scene.setFieldRunning(false);
  scene.resetClock();
  run();
  assert.deepEqual(scene.getFieldPhases(), moved);

  scene.resetFieldAnimation();
  assert.deepEqual(scene.getFieldPhases(), { angleA: 0, angleB: 0, phase: 0, flow: 0 });
  scene.setFieldPhases(moved);
  scene.setStructure(POINTS.map((p) => p.slice()), EDGES, null);
  assert.deepEqual(scene.getFieldPhases(), { angleA: 0, angleB: 0, phase: 0, flow: 0 }, "a new structure starts over");
});
