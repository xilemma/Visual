import { test } from "node:test";
import assert from "node:assert/strict";

import { computeFrame } from "../../frontend/js/scene-core.js";
import { TestViewer } from "./helpers.mjs";
import {
  SurfaceBuffers, circumradius, defaultColorAxis, surfaceTriangles,
} from "../../frontend/js/surface.js";

const ORTHO = { kind: "matrix", matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], mean: null };
const PERSPECTIVE = { kind: "perspective", camera_distance: 3 };

// Mirrors grid_mesh_triangles and clifford_torus.generate in ndstudio/structures.
function torus(resU, resV, radius = 1) {
  const points = [];
  const triangles = [];
  const c = radius / Math.SQRT2;
  for (let i = 0; i < resU; i++) {
    const u = (2 * Math.PI * i) / resU;
    for (let j = 0; j < resV; j++) {
      const v = (2 * Math.PI * j) / resV;
      points.push([c * Math.cos(u), c * Math.sin(u), c * Math.cos(v), c * Math.sin(v)]);
      const a = i * resV + j;
      const b = ((i + 1) % resU) * resV + j;
      const d = i * resV + ((j + 1) % resV);
      const e = ((i + 1) % resU) * resV + ((j + 1) % resV);
      triangles.push([a, b, e], [a, e, d]);
    }
  }
  return { points, mesh: { kind: "surface", triangles } };
}

function frameOf(points, { recipe = ORTHO, rotations = [], windowRadius = null } = {}) {
  return computeFrame({
    basePoints: points, edges: [], rotations, sliceRotations: [], offset: new Array(points[0].length).fill(0),
    windowRadius, projectionRecipe: recipe, halfspaces: null, mesh: null, slice: { enabled: false },
  });
}

function render(points, mesh, frameOptions = {}, style = {}) {
  const buffers = new SurfaceBuffers(surfaceTriangles(mesh, points.length), points.length);
  const frame = frameOf(points, frameOptions);
  buffers.update(frame, frameOptions.recipe ?? ORTHO, { radius: circumradius(points), ...style });
  return buffers;
}

const color = (buffers, v) => [...buffers.colors.slice(3 * v, 3 * v + 3)];
const hex = (rgb) => "#" + rgb
  .map((c) => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)).toString(16).padStart(2, "0"))
  .join("");
const single = (points, recipe = ORTHO, style = {}) =>
  render(points, { kind: "surface", triangles: [[0, 1, 2]] }, { recipe }, style);

test("only valid surface triangles are accepted", () => {
  assert.equal(surfaceTriangles(null, 3), null);
  assert.equal(surfaceTriangles({ kind: "curve" }, 3), null);
  assert.equal(surfaceTriangles({ kind: "surface", triangles: [[0, 1, 9]] }, 3), null);
  const mesh = { kind: "surface", triangles: [[0, 1, 2], [0, 1, 1], [-1, 0, 1], [0, 1.5, 2], [2, 1, 0]] };
  assert.deepEqual([...surfaceTriangles(mesh, 3)], [0, 1, 2, 2, 1, 0]);
});

test("circumradius and the automatic colour axis", () => {
  assert.equal(circumradius([[0, 3, 4, 0], [1, 0, 0, 0]]), 5);
  assert.equal(circumradius([[0, 0]]), 1);
  assert.deepEqual([2, 3, 4, 7].map(defaultColorAxis), [1, 2, 3, 3]);
});

test("a torus keeps every triangle, seams included, through 4-D rotation", () => {
  const { points, mesh } = torus(12, 10);
  for (const recipe of [ORTHO, PERSPECTIVE]) {
    for (const angle of [0, 0.7, 1.9, 3.1, 4.4]) {
      const buffers = render(points, mesh, { recipe, rotations: [{ plane: [0, 3], angle }] });
      assert.equal(buffers.indexCount, mesh.triangles.length * 3, `${recipe.kind} at ${angle}`);
    }
  }
  const uses = new Array(points.length).fill(0);
  const buffers = render(points, mesh);
  for (const v of buffers.index) uses[v]++;
  assert.ok(uses.every((n) => n === 6), "a periodic grid gives every vertex six triangles");
});

test("colour follows the transformed coordinate on a fixed, clamped scale", () => {
  const points = [[0, 0, 0, -1], [1, 0, 0, 0], [0, 1, 0, 1]];
  const flat = single(points, ORTHO, { lighting: 0, radius: 1 });
  assert.deepEqual([0, 1, 2].map((v) => hex(color(flat, v))), ["#3987e5", "#a3a29c", "#e66767"]);

  const clamped = single(points.map((p) => [p[0], p[1], p[2], p[3] * 5]), ORTHO, { lighting: 0, radius: 1 });
  assert.deepEqual(color(clamped, 0), color(flat, 0));
  assert.deepEqual(color(clamped, 2), color(flat, 2));

  const byX = single(points, ORTHO, { lighting: 0, radius: 1, colorAxis: 0 });
  assert.equal(hex(color(byX, 1)), "#e66767");
});

test("colour changes with rotation while the scale stays put", () => {
  const points = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]];
  const mesh = { kind: "surface", triangles: [[0, 1, 2]] };
  const rotations = [{ plane: [0, 3], angle: Math.PI / 2 }];
  const turned = render(points, mesh, { rotations, recipe: PERSPECTIVE }, { lighting: 0 });
  assert.equal(hex(color(turned, 0)), "#e66767");
  assert.equal(hex(color(turned, 1)), "#a3a29c");
});

test("both sides of a surface are lit the same", () => {
  const points = [[0, 0, 0, 0], [1, 0, 0, 0], [0, 1, 0, 0]];
  const front = render(points, { kind: "surface", triangles: [[0, 1, 2]] });
  const back = render(points, { kind: "surface", triangles: [[0, 2, 1]] });
  assert.deepEqual(color(front, 0), color(back, 0));
  const unlit = render(points, { kind: "surface", triangles: [[0, 1, 2]] }, {}, { lighting: 0 });
  assert.ok(color(front, 0)[0] < color(unlit, 0)[0]);
});

test("a fold does not cancel the vertex normal", () => {
  const points = [[0, 0, 0, 0], [1, 0, 0, 0], [0, 1, 0, 0], [0, 1, 0, 0]];
  const flat = render(points, { kind: "surface", triangles: [[0, 1, 2]] });
  const folded = render(points, { kind: "surface", triangles: [[0, 1, 2], [1, 0, 3]] });
  const opposed = render(points, { kind: "surface", triangles: [[0, 1, 2], [0, 1, 3]] });
  assert.deepEqual(color(folded, 0), color(flat, 0));
  assert.deepEqual(color(opposed, 0), color(flat, 0));
});

test("triangles that lose a vertex to the focus window are left out", () => {
  const points = [[0, 0, 0, 0], [1, 0, 0, 0], [0, 1, 0, 0], [3, 3, 0, 0]];
  const mesh = { kind: "surface", triangles: [[0, 1, 2], [1, 3, 2]] };
  const buffers = render(points, mesh, { windowRadius: 2 });
  assert.deepEqual([...buffers.index.slice(0, buffers.indexCount)], [0, 1, 2]);
  assert.equal(buffers.dropped.missing, 1);
});

test("a triangle crossing the perspective singularity is not drawn", () => {
  const crossing = single([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 6]], PERSPECTIVE, { radius: 100 });
  assert.equal(crossing.indexCount, 0);
  assert.equal(crossing.dropped.singular, 1);
  const beyond = single([[1, 0, 0, 5], [0, 1, 0, 5], [0, 0, 1, 6]], PERSPECTIVE, { radius: 100 });
  assert.equal(beyond.indexCount, 3, "wholly on the far side is still one continuous triangle");
});

test("each stage of a 5-D perspective collapse is checked", () => {
  const points = [[1, 0, 0, 0, 0], [0, 1, 0, 0, 0], [0, 0, 1, 2.5, 2]];
  // The third corner passes the first divide, which magnifies its w from 2.5 to 7.5: past the second.
  const buffers = single(points, PERSPECTIVE, { radius: 100 });
  assert.equal(buffers.dropped.singular, 1);
});

test("stereographic pole crossings and near-pole sheets are not drawn", () => {
  const recipe = { kind: "stereographic", pole_axis: -1, radius: 1 };
  const crossing = single([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 2]], recipe, { radius: 100 });
  assert.equal(crossing.dropped.singular, 1);
  const stretched = single([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0.999]], recipe, { radius: 1 });
  assert.equal(stretched.dropped.oversized, 1);
  assert.equal(stretched.indexCount, 0);
});

test("degenerate triangles are not drawn", () => {
  for (const points of [
    [[0, 0, 0, 0], [1, 0, 0, 0], [2, 0, 0, 0]],
    [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
    [[0, 0, 0, 0], [1, 0, 0, 0], [0, 0, 0, 1]], // collapses only after orthographic projection
  ]) {
    const buffers = single(points);
    assert.equal(buffers.indexCount, 0);
    assert.equal(buffers.dropped.degenerate, 1);
  }
});

test("buffers are reused from frame to frame", () => {
  const { points, mesh } = torus(8, 8);
  const buffers = new SurfaceBuffers(surfaceTriangles(mesh, points.length), points.length);
  const { positions, colors, index } = buffers;
  for (const windowRadius of [null, 0.5, null]) {
    buffers.update(frameOf(points, { windowRadius }), ORTHO, { radius: 1 });
    assert.equal(buffers.indexCount, windowRadius ? 0 : mesh.triangles.length * 3);
  }
  assert.ok(buffers.positions === positions && buffers.colors === colors && buffers.index === index);
});

test("only structures with triangles leave wireframe mode", () => {
  const viewer = new TestViewer();
  const { points, mesh } = torus(6, 6);
  viewer.setSurfaceOptions({ mode: "hybrid" });
  assert.equal(viewer.surfaceMode, "wireframe");

  viewer.setStructure(points, [], null, null, mesh);
  assert.equal(viewer.surfaceMode, "hybrid");
  assert.equal(viewer.surfaceTriangles.length, mesh.triangles.length * 3);
  assert.ok(Math.abs(viewer.surfaceRadius - 1) < 1e-12);

  viewer.setStructure(points, [], null, null, { kind: "curve" });
  assert.equal(viewer.surfaceMode, "wireframe");
  assert.equal(viewer.surface.mode, "hybrid", "the choice is kept for the next surface");
});

test("a custom field sees the transformed N-D points and is shaded afterwards", () => {
  const points = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]];
  const mesh = { kind: "surface", triangles: [[0, 1, 2]] };
  const rotations = [{ plane: [0, 3], angle: Math.PI / 2 }];
  const seen = [];
  const field = {
    sample(point, out, offset) {
      seen.push(point.slice());
      out.set([0.8, 0.4, 0.2], offset);
    },
  };
  const unlit = render(points, mesh, { rotations, recipe: PERSPECTIVE }, { field, lighting: 0 });
  assert.equal(seen[0].length, 4);
  assert.ok(Math.abs(seen[0][3] - 1) < 1e-12);
  assert.ok(color(unlit, 0).every((c, i) => Math.abs(c - [0.8, 0.4, 0.2][i]) < 1e-6));
  const lit = render(points, mesh, { rotations, recipe: PERSPECTIVE }, { field });
  assert.ok(color(lit, 0).every((c, i) => c < color(unlit, 0)[i]));
});
