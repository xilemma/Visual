import assert from "node:assert/strict";
import { test } from "node:test";

import { SceneCore, computeFrame, effectiveRotations, stackDepths } from "../../frontend/js/scene-core.js";
import { computeSection, flattenHalfspaces, sliceMesh, transformHalfspaces } from "../../frontend/js/slicer.js";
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
    enabled: true, available: true, empty: false, kind: "solid", curves: 0, length: 0, faces: 6, edges: 12, vertices: 8, volume: 8,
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

// ---- Surfaces and curves ----

/** Clifford torus on the sphere of radius r in R^4: (cos u, sin u, cos v, sin v) r / sqrt 2, as a closed triangle grid. */
function cliffordTorus(res, r = 1) {
  const points = [];
  for (let i = 0; i < res; i++) {
    for (let j = 0; j < res; j++) {
      const u = (2 * Math.PI * i) / res, v = (2 * Math.PI * j) / res;
      points.push([Math.cos(u), Math.sin(u), Math.cos(v), Math.sin(v)].map((x) => (x * r) / Math.SQRT2));
    }
  }
  const triangles = [];
  for (let i = 0; i < res; i++) {
    for (let j = 0; j < res; j++) {
      const a = i * res + j, b = ((i + 1) % res) * res + j, c = ((i + 1) % res) * res + ((j + 1) % res), d = i * res + ((j + 1) % res);
      triangles.push([a, b, c], [a, c, d]);
    }
  }
  return { points, mesh: { kind: "surface", triangles } };
}

const rotatedPoints = (points, rotations) => {
  let out = points.map((p) => p.slice());
  for (const { plane: [i, j], angle } of rotations) {
    out = out.map((p) => {
      const q = p.slice();
      q[i] = p[i] * Math.cos(angle) - p[j] * Math.sin(angle);
      q[j] = p[i] * Math.sin(angle) + p[j] * Math.cos(angle);
      return q;
    });
  }
  return out;
};

test("the hyperplane through the centre cuts a Clifford torus in two circles", () => {
  const { points, mesh } = cliffordTorus(48);
  const section = sliceMesh(points, mesh, []);
  assert.equal(section.kind, "curves");
  assert.equal(section.curves, 2);
  // Each circle has radius 1/sqrt(2); the piecewise-linear polygon is slightly shorter than the true circle.
  const exact = 2 * (2 * Math.PI) / Math.SQRT2;
  assert.ok(section.length < exact && section.length > 0.99 * exact, `${section.length} vs ${exact}`);
  // Every section point lies on one of the two circles, in the plane of axes 1-2 at x3 = +-r/sqrt2.
  for (let k = 0; k < section.counts.vertices; k++) {
    const [x, y, z] = section.vertices.slice(3 * k, 3 * k + 3);
    assert.ok(Math.abs(Math.hypot(x, y) - 1 / Math.SQRT2) < 5e-3);
    assert.ok(Math.abs(Math.abs(z) - 1 / Math.SQRT2) < 1e-9);
  }
});

test("a torus symmetry (rotating the second circle's plane) cannot change its section, while depth can empty it", () => {
  const { points, mesh } = cliffordTorus(48);
  const spun = sliceMesh(rotatedPoints(points, [{ plane: [2, 3], angle: 0.7 }]), mesh, []);
  assert.equal(spun.curves, 2);
  close(spun.length, sliceMesh(points, mesh, []).length, 1e-9);
  // Moving the object in w past the torus's extent (r/sqrt2 = 0.707) leaves nothing.
  assert.equal(sliceMesh(points, mesh, [], { depth: 0.6 }).empty, false);
  assert.equal(sliceMesh(points, mesh, [], { depth: 0.8 }).empty, true);
});

test("a stack of slices of the flat torus: equal circles that slide toward each other and merge at the tangent depth", () => {
  const { points, mesh } = cliffordTorus(48);
  const sections = [0, 0.3, 0.6].map((depth) => sliceMesh(points, mesh, [], { depth }));
  const separation = (section) => {
    const zs = Array.from({ length: section.counts.vertices }, (_, k) => Math.abs(section.vertices[3 * k + 2]));
    return Math.max(...zs);
  };
  // The torus is flat, so every slice has the same two circles (same length) ...
  close(sections[0].length, sections[1].length, 1e-9);
  close(sections[1].length, sections[2].length, 1e-9);
  // ... but they sit at x3 = +-sqrt(1/2 - depth^2), approaching each other as the depth grows.
  close(separation(sections[0]), Math.sqrt(0.5), 1e-9);
  close(separation(sections[1]), Math.sqrt(0.5 - 0.09), 1e-2);
  assert.ok(separation(sections[2]) < separation(sections[1]));
});

test("a Hopf-style circle meets the hyperplane in two points", () => {
  const ring = Array.from({ length: 32 }, (_, k) => {
    const t = (2 * Math.PI * k) / 32;
    return [Math.cos(t) * 0.8, Math.sin(t) * 0.8, 0.5 * Math.cos(t + 0.3), 0.5 * Math.sin(t + 0.3)];
  });
  const edges = ring.map((_, k) => [k, (k + 1) % ring.length]);
  const section = sliceMesh(ring, { kind: "curve" }, edges);
  assert.equal(section.kind, "points");
  assert.equal(section.counts.vertices, 2);
  assert.equal(section.counts.edges, 0);
});

test("a surface needs exactly one hidden coordinate", () => {
  const { points, mesh } = cliffordTorus(12);
  assert.equal(sliceMesh(points, mesh, [], { axes: [0, 1, 2, 3] }).empty, true);
  assert.equal(sliceMesh(points, mesh, [], { axes: [0, 1] }).empty, true);
});

test("scene sections follow slice.depths and cut surfaces through their transformed vertices", () => {
  const { points, mesh } = cliffordTorus(24);
  const scene = new SceneCore();
  scene.setStructure(points, [], null, null, mesh);
  scene.setProjectionRecipe({ kind: "matrix", matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], mean: null });
  scene.setOffset([0, 0, 0, 0]);
  assert.equal(scene.sliceAvailable, true);
  scene.setSliceOptions({ enabled: true, depths: [-0.3, 0, 0.3] });
  const frame = computeFrame(scene);
  assert.equal(frame.sections.length, 3);
  assert.equal(frame.section, frame.sections[0]);
  assert.deepEqual(frame.sections.map((s) => s.depth), [-0.3, 0, 0.3]);
  assert.ok(frame.sections.every((s) => s.curves === 2));
});

test("convex solids honour slice depths too, equivalently to moving Position", () => {
  const scene = tesseractScene();
  scene.setSliceOptions({ enabled: true, depths: [0, 0.4] });
  const [flat, shifted] = computeFrame(scene).sections;
  assert.equal(flat.counts.faces, 6);
  assert.equal(shifted.counts.faces, 6);
  const moved = tesseractScene();
  moved.setOffset([0, 0, 0, 0.4]);
  moved.setSliceOptions({ enabled: true });
  close(computeFrame(moved).section.volume, shifted.volume);
  scene.setSliceOptions({ depths: [0, 1.5] });
  assert.equal(computeFrame(scene).sections[1].empty, true);
});

test("detached displays receive the mesh with the structure", () => {
  const rig = makeRig();
  seed(rig.host);
  const { points, mesh } = cliffordTorus(8);
  rig.host.setStructure(points, [], null, null, mesh);
  rig.host.setSliceOptions({ enabled: true });
  driveLocal(rig, 100);
  rig.endpoint.start();
  rig.bus.flush();
  assert.deepEqual(rig.remote.mesh, mesh);
  assert.equal(rig.remote.sliceAvailable, true);
});

// ---- Slice stacks ----

test("stack depths are evenly spaced and centred on the Position depth", () => {
  assert.deepEqual(stackDepths(1, 0.25), [0]);
  assert.deepEqual(stackDepths(3, 0.5), [-0.5, 0, 0.5]);
  const four = stackDepths(4, 0.2);
  close(four[0], -0.3);
  close(four[3], 0.3);
  assert.equal(stackDepths(0, 1).length, 1, "a stack always has at least one slice");
});

test("count and spacing drive the depths; an explicit depths list overrides them", () => {
  const scene = tesseractScene();
  scene.setSliceOptions({ enabled: true, count: 5, spacing: 0.1 });
  assert.equal(scene.slice.depths.length, 5);
  close(scene.slice.depths[4], 0.2);
  scene.setSliceOptions({ spacing: 0.2 });
  close(scene.slice.depths[4], 0.4);
  scene.setSliceOptions({ ghost: 0.5 });
  assert.equal(scene.slice.depths.length, 5, "unrelated options keep the stack");
  scene.setSliceOptions({ depths: [0, 1] });
  assert.deepEqual(scene.slice.depths, [0, 1]);
});

test("every slice of a stack is an exact section: cube slices shrink to empty as the stack leaves the tesseract", () => {
  const scene = tesseractScene();
  scene.setSliceOptions({ enabled: true, count: 5, spacing: 0.6 }); // depths -1.2, -0.6, 0, 0.6, 1.2
  const sections = computeFrame(scene).sections;
  assert.deepEqual(sections.map((s) => s.empty), [true, false, false, false, true]);
  assert.ok(sections.filter((s) => !s.empty).every((s) => s.counts.faces === 6));
});

test("a tilted slice stack of a 16-cell shows the section growing then shrinking through the middle", () => {
  const scene = new SceneCore();
  scene.setStructure([[1, 0, 0, 0]], [], null, orthoplex(4));
  scene.setProjectionRecipe({ kind: "matrix", matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], mean: null });
  scene.setOffset([0, 0, 0, 0]);
  scene.setSliceOptions({ enabled: true, count: 5, spacing: 0.25 });
  const volumes = computeFrame(scene).sections.map((s) => s.volume);
  assert.ok(volumes[2] > volumes[1] && volumes[1] > volumes[0] && volumes[0] > 0);
  close(volumes[0], volumes[4]);
  close(volumes[1], volumes[3]);
});

test("slice stack settings reach a detached display", () => {
  const rig = makeRig();
  seed(rig.host);
  rig.host.setStructure(POINTS.map((p) => p.slice()), EDGES, null, hypercube(4));
  rig.host.setSliceOptions({ enabled: true, count: 4, spacing: 0.3, layout: "spread", depthColor: true });
  rig.endpoint.start();
  rig.bus.flush();
  assert.equal(rig.remote.slice.depths.length, 4);
  assert.equal(rig.remote.slice.layout, "spread");
  assert.equal(rig.remote.slice.depthColor, true);
  rig.host.setSliceOptions({ count: 2 });
  rig.bus.flush();
  assert.equal(rig.remote.slice.depths.length, 2);
  close(rig.remote.slice.depths[1], 0.15);
});

// ---- Slice rotation ----

function sliceScene({ object = [], slice = [] } = {}) {
  const scene = tesseractScene();
  scene.setSliceOptions({ enabled: true });
  scene.setRotations(object.map(([i, j, angle], k) => ({ id: k + 1, type: "rotation", plane: [i, j], speed: 0 })));
  object.forEach(([, , angle], k) => scene.setRotationAngle(k + 1, angle));
  scene.setSliceRotations(slice.map(([i, j], k) => ({ id: 1001 + k, type: "rotation", plane: [i, j], speed: 0 })));
  slice.forEach(([, , angle], k) => scene.setRotationAngle(1001 + k, angle));
  return scene;
}

test("turning the slice by theta equals turning the object by -theta", () => {
  const byObject = computeFrame(sliceScene({ object: [[0, 3, -0.6]] })).section;
  const bySlice = computeFrame(sliceScene({ slice: [[0, 3, 0.6]] })).section;
  close(bySlice.volume, byObject.volume);
  assert.deepEqual(bySlice.counts, byObject.counts);
  assert.ok(Math.abs(bySlice.volume - 8) > 0.5, "the tilt really changed the section");
});

test("the same plane and angle on the object and the slice cancel", () => {
  const scene = sliceScene({ object: [[0, 3, 0.6]], slice: [[0, 3, 0.6]] });
  const section = computeFrame(scene).section;
  close(section.volume, 8);
  assert.deepEqual(section.counts, { vertices: 8, edges: 12, faces: 6 });
});

test("a slice rotation inside the slice only spins the section, one with a depth axis reshapes it", () => {
  const base = computeFrame(sliceScene({ object: [[0, 3, 0.4]] })).section;
  const spun = computeFrame(sliceScene({ object: [[0, 3, 0.4]], slice: [[1, 2, 0.9]] })).section;
  close(spun.volume, base.volume);
  const tilted = computeFrame(sliceScene({ object: [[0, 3, 0.4]], slice: [[1, 3, 0.9]] })).section;
  assert.ok(Math.abs(tilted.volume - base.volume) > 0.1);
});

test("the ghost shadow lives in the slice frame too", () => {
  const plain = computeFrame(sliceScene());
  const turned = computeFrame(sliceScene({ slice: [[0, 1, Math.PI / 2]] }));
  // Turning the slice frame a quarter turn in the 1-2 plane carries the object's first axis onto minus the second.
  const [x, y] = turned.projected[0];
  const [px, py] = plain.projected[0];
  close(x, py);
  close(y, -px);
});

test("slice rows animate with the clock, share the live-angle map, and reset with the other transforms", () => {
  const scene = tesseractScene();
  scene.setRotations([{ id: 1, type: "rotation", plane: [0, 1], speed: 1 }]);
  scene.setSliceRotations([{ id: 1001, type: "rotation", plane: [0, 3], speed: 2 }]);
  scene.tick(0);
  scene.tick(250); // one step at most MAX_DT_SECONDS long
  scene.tick(500);
  const angles = scene.getRotationAngles();
  close(angles.get(1), 0.5);
  close(angles.get(1001), 1);
  scene.setSliceRotations([{ id: 1001, type: "rotation", plane: [0, 3], speed: 2 }, { id: 1002, type: "rotation", plane: [1, 3], speed: 0 }]);
  close(scene.getRotationAngles().get(1001), 1, 1e-12);
  scene.resetRotations();
  assert.equal(scene.getRotationAngles().get(1001), 0);
  assert.equal(effectiveRotations(scene).length, 3);
});

test("slice rotations reach a detached display, live and on attach", () => {
  const rig = makeRig();
  seed(rig.host);
  rig.host.setSliceRotations([{ id: 1001, type: "rotation", plane: [0, 3], speed: 0.5 }]);
  rig.host.setRotationAngle(1001, 0.7);
  driveLocal(rig, 100);
  rig.endpoint.start();
  rig.bus.flush();
  assert.equal(rig.remote.sliceRotations.length, 1);
  close(rig.remote.getRotationAngles().get(1001), 0.7, 0.05);
  rig.host.setSliceRotations([{ id: 1001, type: "rotation", plane: [0, 3], speed: 0.5 }, { id: 1002, type: "rotation", plane: [1, 3], speed: 0 }]);
  rig.bus.flush();
  assert.equal(rig.remote.sliceRotations.length, 2);
});
