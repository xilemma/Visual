import assert from "node:assert/strict";
import { test } from "node:test";

import { SceneCore, computeFrame } from "../../frontend/js/scene-core.js";
import { computeSection, flattenHalfspaces, transformHalfspaces } from "../../frontend/js/slicer.js";
import { EDGES, LEGEND, POINTS, attached, driveDisplay, driveLocal, makeRig, seed } from "./helpers.mjs";

// ---- Polytopes built in-test, so these checks need no backend ----

function hypercube(n, half = 1) {
  const normals = [];
  for (let i = 0; i < n; i++) for (const sign of [1, -1]) normals.push(Array.from({ length: n }, (_, k) => (k === i ? sign : 0)));
  return { normals, offsets: normals.map(() => half), circumradius: half * Math.sqrt(n) };
}

function orthoplex(n, radius = 1) {
  const normals = [];
  for (let bits = 0; bits < 2 ** n; bits++) normals.push(Array.from({ length: n }, (_, k) => ((bits >> k) & 1 ? 1 : -1) / Math.sqrt(n)));
  return { normals, offsets: normals.map(() => radius / Math.sqrt(n)), circumradius: radius };
}

function cell24() {
  const normals = [];
  for (let i = 0; i < 4; i++) for (const sign of [1, -1]) normals.push(Array.from({ length: 4 }, (_, k) => (k === i ? sign : 0)));
  for (let bits = 0; bits < 16; bits++) normals.push(Array.from({ length: 4 }, (_, k) => ((bits >> k) & 1 ? 0.5 : -0.5)));
  return { normals, offsets: normals.map(() => Math.SQRT1_2), circumradius: 1 };
}

const rotation = (i, j, angle) => ({ plane: [i, j], angle });
const sectionOf = (raw, rotations = [], offset = [0, 0, 0, 0], axes = [0, 1, 2]) =>
  computeSection(transformHalfspaces(flattenHalfspaces(raw), rotations, offset), { axes, offset });
const close = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) <= tolerance, `${a} vs ${b}`);

test("the central section of a tesseract is a cube", () => {
  const section = sectionOf(hypercube(4));
  assert.deepEqual(section.counts, { vertices: 8, edges: 12, faces: 6 });
  close(section.volume, 8);
});

test("rotating the tesseract in the x-w plane stretches the section exactly as the chord through the square predicts", () => {
  for (const angle of [0.3, Math.PI / 4, 1.2]) {
    const section = sectionOf(hypercube(4), [rotation(0, 3, angle)]);
    const chord = 2 / Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle)));
    close(section.volume, 4 * chord, 1e-9);
  }
});

test("a rotation inside the slice leaves the section's shape unchanged; one that mixes in the hidden axis does not", () => {
  const base = sectionOf(hypercube(4), [rotation(0, 3, 0.4)]);
  const spun = sectionOf(hypercube(4), [rotation(0, 3, 0.4), rotation(1, 2, 0.9)]);
  assert.deepEqual(spun.counts, base.counts);
  close(spun.volume, base.volume);
  const tilted = sectionOf(hypercube(4), [rotation(0, 3, 0.4), rotation(1, 3, 0.9)]);
  assert.ok(Math.abs(tilted.volume - base.volume) > 0.1);
});

test("Position moves the object through the slice: the section is empty once the object has passed", () => {
  assert.equal(sectionOf(hypercube(4), [], [0, 0, 0, 0.99]).empty, false);
  assert.equal(sectionOf(hypercube(4), [], [0, 0, 0, 1.01]).empty, true);
  // Shifting along an in-slice axis only translates the cube.
  const shifted = sectionOf(hypercube(4), [], [0.7, 0, 0, 0]);
  close(shifted.volume, 8);
  const xs = Array.from({ length: shifted.vertices.length / 3 }, (_, k) => shifted.vertices[3 * k]);
  close(Math.min(...xs), -0.3);
  close(Math.max(...xs), 1.7);
});

test("the 16-cell cut through its centre is an octahedron; the 24-cell is a cuboctahedron", () => {
  const octahedron = sectionOf(orthoplex(4));
  assert.deepEqual(octahedron.counts, { vertices: 6, edges: 12, faces: 8 });
  close(octahedron.volume, 4 / 3);
  const cuboctahedron = sectionOf(cell24());
  assert.deepEqual(cuboctahedron.counts, { vertices: 12, edges: 24, faces: 14 });
  close(cuboctahedron.volume, (5 * Math.SQRT2) / 3);
});

test("every section is a convex polyhedron: Euler's formula holds and faces are counter-clockwise from outside", () => {
  const rotations = [rotation(0, 3, 0.37), rotation(1, 3, 0.81), rotation(0, 2, 0.2)];
  for (const raw of [hypercube(4), orthoplex(4), cell24(), hypercube(6), orthoplex(6)]) {
    const n = raw.normals[0].length;
    const offset = Array.from({ length: n }, (_, k) => (k >= 3 ? 0.1 : 0));
    const section = sectionOf(raw, rotations.filter((r) => r.plane[1] < n), offset);
    const { vertices, edges, faces } = section.counts;
    assert.equal(vertices - edges + faces, 2);
    for (const face of section.faces) {
      const [a, b, c] = face.verts.slice(0, 3).map((index) => [...section.vertices.slice(3 * index, 3 * index + 3)]);
      const u = b.map((v, k) => v - a[k]);
      const w = c.map((v, k) => v - b[k]);
      const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      assert.ok(cross[0] * face.normal[0] + cross[1] * face.normal[1] + cross[2] * face.normal[2] > 0);
    }
  }
});

test("an axis scale divides that normal component: scaling x by sqrt(2) grows the cube by sqrt(2)", () => {
  const section = sectionOf(hypercube(4), [{ plane: [0, 0], angle: Math.PI / 4 }]);
  close(section.volume, 8 * Math.SQRT2);
});

test("an axis scale passing through zero stays finite", () => {
  const section = sectionOf(hypercube(4), [{ plane: [0, 0], angle: (3 * Math.PI) / 4 }]);
  assert.ok(Number.isFinite(section.volume));
  assert.ok(section.volume < 1e-2);
});

test("a face leans by its normal's hidden component over its in-slice component, and slides that way as Position moves", () => {
  const central = sectionOf(orthoplex(4));
  // Exactly on the ridge between the upper and lower cells, each face belongs to both: the tie reads as neutral.
  assert.ok(central.faces.every((face) => face.merged === 2 && Math.abs(face.lean) < 1e-12));
  // Moving the object up along the hidden axis puts the slice nearer its lower cells, which all have lean < 0 and shrink.
  const raised = sectionOf(orthoplex(4), [], [0, 0, 0, 0.1]);
  assert.deepEqual([...new Set(raised.faces.map((face) => face.lean.toFixed(4)))], ["-0.5774"]);
  const lowered = sectionOf(orthoplex(4), [], [0, 0, 0, -0.1]);
  assert.deepEqual([...new Set(lowered.faces.map((face) => face.lean.toFixed(4)))], ["0.5774"]);
  // Raising the hidden Position axis pulls -lean faces inward and pushes +lean faces outward.
  const distanceAt = (w) => sectionOf(orthoplex(4), [], [0, 0, 0, w]).faces[0].distance;
  assert.ok(distanceAt(0.2) < distanceAt(0.1), "a -lean face shrinks");
  assert.ok(distanceAt(-0.1) > distanceAt(-0.2), "a +lean face grows");
});

test("parallel facets that fall exactly on the slice contribute nothing, and an infeasible one empties it", () => {
  const section = sectionOf(hypercube(4));
  assert.equal(section.faces.length, 6, "the two w = +-1 facets are parallel to the slice and add no faces");
  assert.equal(sectionOf(hypercube(4, 0.5), [], [0, 0, 0, 0.6]).empty, true);
});

// ---- SceneCore integration ----

function tesseractScene() {
  const scene = new SceneCore();
  const points = [];
  for (let bits = 0; bits < 16; bits++) points.push([0, 1, 2, 3].map((k) => ((bits >> k) & 1 ? 1 : -1)));
  scene.setStructure(points, [], null, hypercube(4));
  scene.setProjectionRecipe({ kind: "matrix", matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], mean: null });
  scene.setOffset([0, 0, 0, 0]);
  return scene;
}

test("frames carry a section only when slicing is on and the structure has facets", () => {
  const scene = tesseractScene();
  assert.equal(scene.sliceAvailable, true);
  assert.equal(computeFrame(scene).section, null);
  scene.setSliceOptions({ enabled: true });
  assert.equal(computeFrame(scene).section.counts.faces, 6);

  const bare = new SceneCore();
  bare.setStructure(POINTS.map((p) => p.slice()), EDGES, null);
  bare.setProjectionRecipe(scene.projectionRecipe);
  bare.setSliceOptions({ enabled: true });
  assert.equal(bare.sliceAvailable, false);
  assert.equal(computeFrame(bare).section, null);
});

test("the section is recomputed only when the pose changes, and follows the live rotation angles", () => {
  const scene = tesseractScene();
  scene.setSliceOptions({ enabled: true });
  scene.setRotations([{ id: 1, type: "rotation", plane: [0, 3], speed: 1 }]);
  scene.setAnimating(false);
  const first = computeFrame(scene).section;
  assert.equal(computeFrame(scene).section, first, "cached while nothing moved");
  scene.setRotationAngle(1, 0.5);
  const moved = computeFrame(scene).section;
  assert.notEqual(moved, first);
  close(moved.volume, 4 * (2 / Math.cos(0.5)), 1e-9);
});

test("tick reports section statistics to the listener", () => {
  const scene = tesseractScene();
  scene.setSliceOptions({ enabled: true });
  const seen = [];
  scene.setSectionStateListener((stats) => seen.push(stats));
  scene.tick(0);
  assert.equal(seen.length, 1);
  assert.deepEqual({ ...seen[0], volume: Math.round(seen[0].volume) }, {
    enabled: true, available: true, empty: false, faces: 6, edges: 12, vertices: 8, volume: 8,
  });
});

// ---- Detached display ----

test("facet data and slice options reach a detached display, live and on attach", () => {
  const rig = makeRig();
  seed(rig.host);
  rig.host.setStructure(POINTS.map((p) => p.slice()), EDGES, [0, 1, 0, 1, 2], hypercube(4));
  rig.host.setSliceOptions({ enabled: true, colorBy: "facet", ghost: 0.6 });
  rig.host.setLegend(LEGEND);
  driveLocal(rig, 200);
  rig.endpoint.start();
  rig.bus.flush();
  assert.deepEqual(rig.remote.halfspaces, hypercube(4), "an attaching display receives the facets");
  assert.equal(rig.remote.slice.enabled, true);
  assert.equal(rig.remote.slice.colorBy, "facet");

  rig.host.setSliceOptions({ enabled: false, ghost: 0.1 });
  rig.bus.flush();
  assert.equal(rig.remote.slice.enabled, false);
  assert.equal(rig.remote.slice.ghost, 0.1);
  assert.equal(rig.remote.slice.colorBy, "facet", "options merge instead of replacing");
});

test("a detached display computes the section and the controller hears its statistics", () => {
  const rig = attached();
  rig.host.setStructure(POINTS.map((p) => p.slice()), EDGES, [0, 1, 0, 1, 2], hypercube(4));
  rig.host.setSliceOptions({ enabled: true });
  const heard = [];
  rig.host.setSectionStateListener((stats) => heard.push(stats));
  rig.bus.flush();
  driveDisplay(rig, 400);
  assert.ok(heard.length > 0);
  assert.equal(heard.at(-1).available, true);
  assert.equal(heard.at(-1).enabled, true);
});
