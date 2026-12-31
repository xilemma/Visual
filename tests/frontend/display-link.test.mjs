import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PROTOCOL_VERSION,
  WINDOW_NAME,
  applyOp,
  applyViewerState,
  captureViewerState,
  isMessage,
  loadDisplayPrefs,
  popupFeatures,
  saveDisplayPrefs,
  viewsEqual,
} from "../../frontend/js/display-protocol.js";
import {
  EDGES,
  LEGEND,
  POINTS,
  RECIPE,
  TestViewer,
  attached,
  driveDisplay,
  driveLocal,
  makeController,
  makeDisplay,
  makeRig,
  popupWindowId,
  seed,
} from "./helpers.mjs";

/** Same as attached(), but the display is opened by host.detach() so the controller holds a window handle. */
function attachedViaWindow() {
  const rig = makeRig();
  seed(rig.host);
  rig.host.setLegend(LEGEND);
  driveLocal(rig, 500);
  assert.deepEqual(rig.host.detach(), { ok: true });
  rig.endpoint.windowId = popupWindowId(rig);
  rig.endpoint.start();
  rig.bus.flush();
  return rig;
}

const phases = (viewer) => [...viewer.getRotationAngles()];

function prng(seedValue) {
  let s = seedValue >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Handshake and replication ----

test("attach hands the display an exact copy of the controller state, including phases and Infinity", () => {
  const rig = attached();
  assert.equal(rig.host.mode, "detached");
  assert.equal(rig.local.suspended, true);
  assert.equal(rig.endpoint.state, "attached");
  assert.equal(rig.host.remote.id, "disp-1");
  assert.equal(rig.remote.windowRadius, Infinity);
  assert.ok(phases(rig.remote).some(([, angle]) => angle !== 0), "phases were non-zero when the display took over");
  assert.deepEqual(captureViewerState(rig.remote, LEGEND), captureViewerState(rig.local, LEGEND));
  assert.deepEqual(rig.display.events.legends.at(-1), LEGEND);
});

test("a long random sequence of mirrored setter calls leaves both sides identical without any resync", async () => {
  const rig = attached();
  const random = prng(12345);
  const pick = (items) => items[Math.floor(random() * items.length)];
  const vec = (n) => Array.from({ length: n }, () => Math.round((random() * 6 - 3) * 100) / 100);
  const planes = [[0, 1], [0, 2], [1, 2], [2, 3], [1, 3]];
  const ops = [
    () => rig.host.setOffset(vec(4)),
    () => rig.host.setWindowRadius(pick([null, 0.8, 1.5, 3])),
    () => rig.host.setRotations([1, 2, 3].filter(() => random() > 0.3).map((id) => ({ id, type: "rotation", plane: pick(planes), speed: random() - 0.5 }))),
    () => rig.host.setRotationAngle(pick([1, 2, 3]), random() * 6),
    () => rig.host.resetRotations(),
    () => rig.host.setAnimating(random() > 0.5),
    () => rig.host.setView({ position: vec(3), target: vec(3) }),
    () => rig.host.setStructure(POINTS.map((p) => p.map((v) => v * (1 + random()))), EDGES, [0, 1, 2, 3, 4]),
    () => rig.host.setProjectionRecipe(pick([RECIPE, { kind: "perspective", camera_distance: 4 }])),
    () => rig.host.setLegend([`x${random()}`, "y", "z"]),
  ];
  for (let i = 0; i < 300; i++) {
    const result = pick(ops)();
    rig.bus.flush();
    await result;
  }
  assert.equal(rig.bus.count("resync"), 0);
  assert.deepEqual(captureViewerState(rig.remote, null), captureViewerState(rig.local, null));
});

test("the suspended controller never ticks; the display owns the clock and the mirror follows at 10 Hz", () => {
  const rig = attached();
  const localTicks = rig.local.tickCount;
  driveDisplay(rig, 1000);
  assert.equal(rig.local.tickCount, localTicks);
  const mirror = rig.local.getRotationAngles();
  for (const [id, angle] of rig.remote.getRotationAngles()) {
    const speed = rig.remote.rotations.find((r) => r.id === id).speed;
    assert.ok(Math.abs(angle - mirror.get(id)) <= Math.abs(speed) * 0.12, "the mirror lags by at most one push interval");
  }
  assert.ok(rig.events.angles.length >= 8);
});

// ---- Pause, resume, reset ----

test("pausing returns the display's exact phases, not the last 10 Hz push, and freezes both sides", async () => {
  const rig = attached();
  driveDisplay(rig, 1056);
  assert.notDeepEqual(phases(rig.local), phases(rig.remote), "the mirror lags between pushes");

  const exact = phases(rig.remote);
  const pending = rig.host.setAnimating(false);
  rig.bus.flush();
  assert.deepEqual([...(await pending)], exact);

  driveDisplay(rig, 500);
  assert.deepEqual(phases(rig.remote), exact);
  assert.deepEqual(phases(rig.local), exact);
});

test("resuming continues from the exact paused phases with no jump", async () => {
  const rig = attached();
  driveDisplay(rig, 700);
  const pending = rig.host.setAnimating(false);
  rig.bus.flush();
  await pending;
  driveDisplay(rig, 300);
  const paused = phases(rig.remote);

  assert.equal(rig.host.setAnimating(true) instanceof Map, true, "resuming needs no round trip");
  rig.bus.flush();
  driveDisplay(rig, 16);
  const after = rig.remote.getRotationAngles();
  for (const [id, angle] of paused) {
    const speed = rig.remote.rotations.find((r) => r.id === id).speed;
    assert.ok(Math.abs(after.get(id) - (angle + speed * 0.016)) < 1e-12);
  }
});

test("a phase push that was in flight when Reset was pressed is discarded", () => {
  const rig = attached();
  driveDisplay(rig, 400);
  rig.clock.advance(120);
  rig.remote.tick(rig.clock.now()); // queues a push under the old epoch; not delivered yet
  rig.host.resetRotations();

  const before = rig.events.angles.length;
  rig.bus.flush();
  assert.equal(rig.events.angles.length, before, "the stale push must not reach the UI");
  assert.ok([...rig.local.getRotationAngles().values()].every((angle) => angle === 0));
  assert.ok([...rig.remote.getRotationAngles().values()].every((angle) => angle === 0));

  driveDisplay(rig, 200);
  assert.ok(rig.events.angles.length > before, "pushes resume under the new epoch");
});

test("a detached scene commit never draws new-dimensional points with the previous recipe between messages", () => {
  const rig = attached();
  const points = [[1, 2, 3, 4, 5, 6], [-1, -2, -3, -4, -5, -6]];
  const recipe = {
    kind: "matrix", matrix: [[1, 0, 0, 0, 0, 0], [0, 1, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0]], mean: null,
  };
  rig.host.setScene(points, [[0, 1]], [0, 1], recipe);
  // Subsequent panel updates are separate events and must not be required to make the scene renderable.
  rig.host.setRotations([{ id: 3, type: "rotation", plane: [2, 5], speed: 0 }]);
  rig.host.setOffset(Array(6).fill(0));
  const controllerOps = rig.bus.queue.length;
  for (let i = 0; i < controllerOps; i++) {
    const { to, data } = rig.bus.queue.shift();
    to.onmessage({ data });
    // A real display can render after every BroadcastChannel event, rather than flushing all operations at once.
    rig.clock.advance(16);
    const frame = rig.remote.tick(rig.clock.now());
    assert.equal(frame.points.length, points.length);
    assert.deepEqual(frame.projected, [[1, 2, 3], [-1, -2, -3]], "Position resets inside the same scene event");
    assert.ok(frame.projected.every((point) => point.every(Number.isFinite)));
    assert.equal(rig.remote.basePoints[0].length, rig.remote.projectionRecipe.matrix[0].length);
  }
  rig.bus.flush();
  assert.deepEqual(rig.remote.computeSnapshot(), rig.local.computeSnapshot());
});

test("an atomic scene shrink drops obsolete transform axes before the first detached frame", () => {
  const rig = attached();
  const sixDimensional = POINTS.map((point) => [...point, 1, 2]);
  const sixDimensionalRecipe = { ...RECIPE, matrix: RECIPE.matrix.map((row) => [...row, 0, 0]) };
  rig.host.setScene(sixDimensional, EDGES, null, sixDimensionalRecipe);
  rig.host.setRotations([
    ...[[0, 1], [0, 2], [0, 3], [1, 2], [1, 3]].map((plane, i) => ({ id: i + 1, type: "rotation", plane, speed: 1 })),
    { id: 7, type: "rotation", plane: [0, 5], speed: 1 },
  ]);
  rig.host.setOffset([5, 4, 3, 2, 1, 0]);
  rig.bus.flush();
  driveDisplay(rig, 200);

  rig.host.setScene(POINTS, EDGES, [0, 1, 0, 1, 2], RECIPE);
  assert.equal(rig.local.rotations.length, 4);
  const { to, data } = rig.bus.queue.shift();
  to.onmessage({ data });
  rig.clock.advance(16);
  const frame = rig.remote.tick(rig.clock.now());
  assert.equal(rig.remote.rotations.length, 4);
  assert.ok(rig.remote.rotations.every((row) => row.plane.every((axis) => axis < 4)));
  assert.deepEqual(rig.remote.offset, Array(4).fill(0));
  assert.equal(frame.points.length, POINTS.length);
  assert.ok(frame.projected.every((point) => point.every(Number.isFinite)));
});

test("an atomic scene commit rebases all phases and rejects an earlier display push", () => {
  const rig = attached();
  driveDisplay(rig, 400);
  rig.clock.advance(120);
  rig.remote.tick(rig.clock.now()); // queues the display's old phases before the new scene is sent
  const angleEvents = rig.events.angles.length;
  rig.host.setScene(POINTS, EDGES, [0, 1, 0, 1, 2], RECIPE);
  rig.bus.flush();

  assert.equal(rig.events.angles.length, angleEvents);
  assert.ok(phases(rig.local).every(([, angle]) => angle === 0));
  assert.ok(phases(rig.remote).every(([, angle]) => angle === 0));
  driveDisplay(rig, 200);
  assert.ok(rig.events.angles.length > angleEvents, "the new scene's phase pushes still reach the controller");
});

test("a gap in the op sequence makes the display ask for a fresh full state", () => {
  const rig = attached();
  rig.host.setOffset([0.5, 0, 0, 0]);
  rig.bus.queue.length = 0; // this op is lost in transit
  rig.host.setOffset([0.9, 0.1, 0, 0]);
  rig.bus.flush();
  assert.equal(rig.bus.count("resync"), 1);
  assert.deepEqual(rig.remote.offset, [0.9, 0.1, 0, 0]);
  assert.deepEqual(captureViewerState(rig.remote, LEGEND), captureViewerState(rig.local, LEGEND));
});

// ---- Leakage snapshot ----

test("the detached leakage snapshot equals what the display drew at its exact phases, paused or animating", async () => {
  for (const paused of [false, true]) {
    const rig = attached();
    if (paused) {
      const pending = rig.host.setAnimating(false);
      rig.bus.flush();
      await pending;
    }
    driveDisplay(rig, 1056);
    const request = rig.host.getSnapshotForMetrics();
    rig.bus.flush();
    const snapshot = await request;

    const reference = new TestViewer();
    applyViewerState(reference, captureViewerState(rig.remote));
    assert.deepEqual(snapshot, reference.computeSnapshot());
    assert.deepEqual(snapshot, rig.remote.getSnapshotForMetrics());
    assert.equal(snapshot.pointsNd.length, snapshot.points3d.length);
    assert.ok(snapshot.pointsNd.length > 0);
  }
});

// ---- Closing, reloading, replacing ----

test("closing the display window resumes embedded from the exact final phases and camera", () => {
  const rig = attachedViaWindow();
  driveDisplay(rig, 700);
  rig.remote.orbit({ position: [4, 3, 2], target: [0.5, 0, 0] }); // still inside the push debounce
  rig.endpoint.handlePageHide();
  rig.handle.closed = true;
  rig.bus.flush();

  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.resumeCount, 1);
  assert.deepEqual(phases(rig.local), phases(rig.remote));
  assert.deepEqual(rig.local.getView(), rig.remote.getView());
});

test("a reloading display re-attaches within the grace period with exact phases and no embedded flash", () => {
  const rig = attachedViaWindow();
  driveDisplay(rig, 700);
  const finalPhases = phases(rig.remote);
  rig.endpoint.handlePageHide();
  rig.bus.flush();
  assert.equal(rig.host.mode, "recovering");
  assert.equal(rig.local.resumeCount, 0);

  const reloaded = makeDisplay(rig.bus, rig.clock, { id: "disp-2", windowId: popupWindowId(rig) });
  reloaded.endpoint.start();
  rig.bus.flush();
  assert.equal(rig.host.mode, "detached");
  assert.equal(rig.local.resumeCount, 0);
  assert.deepEqual(phases(reloaded.viewer), finalPhases);
  assert.equal(rig.host.hasWindowHandle, true, "the same popup keeps its handle after reload");
  rig.host.focusDisplay();
  assert.equal(rig.handle.focused, true);

  rig.clock.advance(5000);
  assert.equal(rig.host.mode, "detached");
});

test("without a window handle, a vanished display gets a grace period before the controller resumes", () => {
  const rig = attached();
  driveDisplay(rig, 300);
  rig.endpoint.handlePageHide();
  rig.bus.flush();
  assert.equal(rig.host.mode, "recovering");
  rig.clock.advance(1499);
  assert.equal(rig.host.mode, "recovering");
  rig.clock.advance(2);
  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.resumeCount, 1);
});

test("a window that closes without sending bye is noticed by polling", () => {
  const rig = attachedViaWindow();
  rig.handle.closed = true;
  rig.clock.advance(600);
  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.resumeCount, 1);
});

test("the newest display wins and the replaced one stays parked until the user reclaims it", () => {
  const rig = attached();
  const second = makeDisplay(rig.bus, rig.clock, { id: "disp-2" });
  second.endpoint.start();
  rig.bus.flush();
  assert.equal(rig.host.remote.id, "disp-2");
  assert.equal(rig.endpoint.state, "superseded");
  assert.deepEqual(rig.display.events.detached, ["superseded"]);

  const hellos = rig.bus.count("hello", "disp-1");
  rig.host.start();
  rig.bus.flush();
  assert.equal(rig.bus.count("hello", "disp-1"), hellos, "a parked display ignores who");
  assert.equal(rig.host.remote.id, "disp-2");

  rig.endpoint.claim();
  rig.bus.flush();
  assert.equal(rig.host.remote.id, "disp-1");
  assert.equal(second.endpoint.state, "superseded");
});

test("replacing a popup with a manual display forgets the old handle and ignores its later closure", () => {
  const rig = attachedViaWindow();
  const modeNotifications = rig.events.modes.length;
  const second = makeDisplay(rig.bus, rig.clock, { id: "manual-display" });
  second.endpoint.start();
  rig.bus.flush();

  assert.equal(rig.host.remote.id, "manual-display");
  assert.equal(rig.endpoint.state, "superseded");
  assert.equal(rig.host.hasWindowHandle, false);
  assert.equal(rig.handle.closed, false, "forgetting a superseded popup must not close it");
  assert.equal(rig.events.modes.length, modeNotifications + 1, "refresh controls even though mode stayed detached");
  rig.host.focusDisplay();
  assert.equal(rig.handle.focused, false, "focus must not raise the superseded popup");

  rig.handle.closed = true;
  rig.clock.advance(2000);
  rig.bus.flush();
  assert.equal(rig.host.mode, "detached");
  assert.equal(rig.host.remote.id, "manual-display");
  assert.equal(rig.local.suspended, true);
  assert.equal(rig.local.resumeCount, 0);
  assert.equal(second.endpoint.controllerId, rig.host.controllerId);
});

test("reattach targets the replacement display without closing the superseded popup", async () => {
  const rig = attachedViaWindow();
  const second = makeDisplay(rig.bus, rig.clock, { id: "manual-display" });
  second.endpoint.start();
  rig.bus.flush();
  driveDisplay(rig, 700, second.viewer);
  const finalPhases = phases(second.viewer);
  second.viewer.orbit({ position: [4, 3, 2], target: [0.5, 0, 0] });

  const done = rig.host.reattach();
  rig.bus.flush();
  await done;

  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.handle.closed, false);
  assert.deepEqual(rig.display.events.detached, ["superseded"]);
  assert.deepEqual(second.events.detached, ["reattach"]);
  assert.deepEqual(phases(rig.local), finalPhases);
  assert.deepEqual(rig.local.getView(), second.viewer.getView());
});

test("a manual display arriving during popup reload recovery does not inherit that popup's handle", () => {
  const rig = attachedViaWindow();
  rig.endpoint.handlePageHide();
  rig.bus.flush();
  assert.equal(rig.host.mode, "recovering");

  const second = makeDisplay(rig.bus, rig.clock, { id: "manual-display" });
  second.endpoint.start();
  rig.bus.flush();
  assert.equal(rig.host.hasWindowHandle, false);
  rig.handle.closed = true;
  rig.clock.advance(2000);
  assert.equal(rig.host.mode, "detached");
  assert.equal(rig.host.remote.id, "manual-display");
  assert.equal(rig.local.resumeCount, 0);
});

test("closing the same popup after reload is still detected by its retained handle", () => {
  const rig = attachedViaWindow();
  rig.endpoint.handlePageHide();
  rig.bus.flush();
  const reloaded = makeDisplay(rig.bus, rig.clock, { id: "reloaded", windowId: popupWindowId(rig) });
  reloaded.endpoint.start();
  rig.bus.flush();
  assert.equal(rig.host.hasWindowHandle, true);

  rig.handle.closed = true;
  rig.clock.advance(600);
  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.resumeCount, 1);
});

test("a newer controller takes the display and the older one gets its viewer back", () => {
  const rig = attached();
  const other = makeController(rig.bus, rig.clock, { id: "ctl-B" });
  seed(other.host);
  other.host.start();
  rig.bus.flush();

  assert.equal(other.host.mode, "detached");
  assert.equal(rig.endpoint.controllerId, "ctl-B");
  assert.equal(rig.endpoint.state, "attached");
  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.resumeCount, 1);
});

test("after a controller reload the new page adopts the still-open display and replaces its state", () => {
  const rig = attached();
  driveDisplay(rig, 300);
  rig.host.announceClosing();
  rig.host.dispose();
  rig.bus.flush();
  assert.equal(rig.endpoint.state, "controller-lost");

  const reloaded = makeController(rig.bus, rig.clock, { id: "ctl-C" });
  seed(reloaded.host);
  reloaded.host.start();
  rig.bus.flush();
  assert.equal(reloaded.host.mode, "detached");
  assert.equal(rig.endpoint.controllerId, "ctl-C");
  assert.deepEqual(captureViewerState(rig.remote), captureViewerState(reloaded.local));
});

test("reattach asks for the final state, closes the window, and leaves the display parked", async () => {
  const rig = attachedViaWindow();
  driveDisplay(rig, 700);
  const exact = phases(rig.remote);
  const done = rig.host.reattach();
  rig.bus.flush();
  await done;

  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.resumeCount, 1);
  assert.deepEqual(phases(rig.local), exact);
  assert.deepEqual(rig.display.events.detached, ["reattach"]);
  assert.equal(rig.handle.closed, true);

  const hellos = rig.bus.count("hello");
  rig.host.start();
  rig.bus.flush();
  assert.equal(rig.bus.count("hello"), hellos);
  assert.equal(rig.host.mode, "embedded");
});

// ---- Failure handling ----

test("a display that stops answering is dropped on the first request that needs it", async () => {
  const rig = attached();
  rig.bus.channels.delete(rig.endpoint.channel);
  const pending = rig.host.setAnimating(false);
  rig.bus.flush();
  rig.clock.advance(1500);
  const angles = await pending;

  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.resumeCount, 1);
  assert.deepEqual([...angles], phases(rig.local));
  assert.ok(rig.events.statuses.some((s) => s.kind === "warn" && /not responding/.test(s.message)));
});

test("a display that never acknowledges attach is dropped and the controller resumes from the snapshot it sent", () => {
  const rig = makeRig();
  seed(rig.host);
  driveLocal(rig, 300);
  const snapshot = phases(rig.local);
  rig.endpoint.start();
  rig.bus.channels.delete(rig.endpoint.channel);
  rig.bus.flush();
  assert.equal(rig.host.mode, "detached");

  rig.clock.advance(1500);
  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.resumeCount, 1);
  assert.deepEqual(phases(rig.local), snapshot);
});

test("reattach still completes when the display is unresponsive", async () => {
  const rig = attachedViaWindow();
  rig.bus.channels.delete(rig.endpoint.channel);
  const done = rig.host.reattach();
  rig.clock.advance(1500);
  await done;
  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.resumeCount, 1);
});

test("a blocked popup leaves the controller embedded and says so", () => {
  const rig = makeRig();
  seed(rig.host);
  rig.state.popup = null;
  assert.deepEqual(rig.host.detach(), { ok: false, reason: "blocked" });
  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.local.suspendCount, 0);
  assert.ok(rig.events.statuses.some((s) => s.kind === "warn" && /blocked/.test(s.message)));
});

test("detach opens one named window, keeps rendering until the display answers, and refocuses on repeat", () => {
  const rig = makeRig();
  seed(rig.host);
  assert.deepEqual(rig.host.detach(), { ok: true });
  assert.equal(rig.events.opened.length, 1);
  assert.equal(rig.events.opened[0][1], WINDOW_NAME);
  assert.equal(rig.host.mode, "connecting");
  assert.equal(rig.local.suspended, false);

  rig.host.detach();
  assert.equal(rig.events.opened.length, 1);
  assert.equal(rig.handle.focused, true);

  rig.endpoint.windowId = popupWindowId(rig);
  rig.endpoint.start();
  rig.bus.flush();
  assert.equal(rig.host.mode, "detached");
});

test("the popup URL carries its identity through relative paths and the endpoint reads it on reload", () => {
  const rig = makeRig({ controller: { host: { displayUrl: "display.html?capture=1#view" } } });
  seed(rig.host);
  rig.host.detach();
  const popupUrl = new URL(rig.events.opened[0][0]);
  const windowId = popupWindowId(rig);
  assert.ok(windowId);
  assert.equal(popupUrl.pathname, "/display.html");
  assert.equal(popupUrl.searchParams.get("capture"), "1");
  assert.equal(popupUrl.hash, "#view");

  const previousLocation = globalThis.location;
  try {
    globalThis.location = { search: popupUrl.search };
    const reloaded = makeDisplay(rig.bus, rig.clock, { id: "reloaded" });
    reloaded.endpoint.start();
    rig.bus.flush();
    assert.equal(reloaded.endpoint.windowId, windowId);
    assert.equal(rig.host.hasWindowHandle, true);
    assert.equal(rig.host.remote.id, "reloaded");
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});

test("a display window that is slow to connect times out with a warning but still attaches if it appears", () => {
  const rig = makeRig();
  seed(rig.host);
  rig.host.detach();
  rig.clock.advance(10_000);
  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.handle.closed, false);
  assert.ok(rig.events.statuses.some((s) => s.kind === "warn"));

  rig.endpoint.windowId = popupWindowId(rig);
  rig.endpoint.start();
  rig.bus.flush();
  assert.equal(rig.host.mode, "detached");
});

// ---- Camera, counts and commands ----

test("orbiting in the display updates the controller's camera mirror; controller-set views are not echoed back", () => {
  const rig = attached();
  const changes = [];
  rig.host.setViewChangeListener(() => changes.push(rig.local.getView()));

  rig.remote.orbit({ position: [3, 2, 1], target: [0, 0.5, 0] });
  rig.clock.advance(60);
  rig.bus.flush();
  assert.deepEqual(rig.local.getView(), rig.remote.getView());
  assert.ok(changes.length >= 1);

  const pushed = rig.bus.count("view");
  rig.host.setView({ position: [5, 5, 5], target: [0, 0, 0] });
  rig.bus.flush();
  rig.clock.advance(200);
  rig.bus.flush();
  assert.deepEqual(rig.remote.getView(), { position: [5, 5, 5], target: [0, 0, 0] });
  assert.equal(rig.bus.count("view"), pushed);

  for (let i = 0; i < 5; i++) rig.remote.fireViewChange(); // change events with no real movement
  rig.clock.advance(200);
  rig.bus.flush();
  assert.equal(rig.bus.count("view"), pushed);
});

test("window counts, legend, visibility and display commands reach the controller", () => {
  const rig = attached();
  driveDisplay(rig, 200);
  assert.deepEqual(rig.events.windows.at(-1), { visible: 5, total: 5 });

  rig.host.setLegend(["a", "b", "c"]);
  rig.bus.flush();
  assert.deepEqual(rig.display.events.legends.at(-1), ["a", "b", "c"]);

  rig.endpoint.setVisible(false);
  assert.equal(rig.endpoint.requestCommand("togglePause"), true);
  rig.bus.flush();
  assert.equal(rig.host.displayVisible, false);
  assert.deepEqual(rig.events.visibility, [false]);
  assert.deepEqual(rig.events.commands, ["togglePause"]);

  const idle = makeDisplay(rig.bus, rig.clock, { id: "idle" });
  assert.equal(idle.endpoint.requestCommand("togglePause"), false);
});

// ---- Protocol helpers ----

test("only allowlisted setter names with array arguments are applied", () => {
  const viewer = new TestViewer();
  assert.equal(applyOp(viewer, "setOffset", [[1, 2]]), true);
  assert.deepEqual(viewer.offset, [1, 2]);
  for (const name of ["constructor", "tick", "legend", "__proto__", "suspend"]) assert.equal(applyOp(viewer, name, []), false);
  assert.equal(applyOp(viewer, "setOffset", "not-an-array"), false);
});

test("view comparison tolerates ulp-level jitter but not real movement", () => {
  const view = { position: [1, 2, 3], target: [0, 0, 0] };
  assert.equal(viewsEqual(view, { position: [1 + 1e-12, 2, 3], target: [0, 0, 1e-12] }), true);
  assert.equal(viewsEqual(view, { position: [1.000001, 2, 3], target: [0, 0, 0] }), false);
  assert.equal(viewsEqual(null, null), true);
  assert.equal(viewsEqual(view, null), false);
});

test("messages need the protocol version and a type", () => {
  assert.equal(isMessage({ v: PROTOCOL_VERSION, t: "who" }), true);
  for (const bad of [null, "x", {}, { v: 1, t: "who" }, { v: PROTOCOL_VERSION }]) assert.equal(isMessage(bad), false);
});

test("an old display cannot attach to a controller that requires atomic scene updates", () => {
  const rig = makeRig();
  seed(rig.host);
  const oldDisplay = rig.bus.channel();
  oldDisplay.postMessage({ v: 1, t: "hello", id: "legacy-display", visible: true });
  rig.bus.flush();
  assert.equal(rig.host.mode, "embedded");
  assert.equal(rig.host.remote, null);
  assert.equal(rig.local.suspended, false);

  rig.endpoint.start();
  rig.bus.flush();
  assert.equal(rig.host.remote.id, rig.endpoint.displayId);
  assert.equal(rig.endpoint.state, "attached");
});

test("popupFeatures reopens where the user left the window and falls back to sane defaults", () => {
  assert.equal(popupFeatures({ left: -1920, top: 40, width: 1600, height: 900 }), "popup=yes,width=1600,height=900,left=-1920,top=40");
  assert.equal(popupFeatures(undefined, { availWidth: 1920, availHeight: 1040 }), "popup=yes,width=1280,height=800");
  assert.equal(popupFeatures({ width: 5, height: NaN, left: "x", top: 1 }, { availWidth: 1000, availHeight: 700 }), "popup=yes,width=920,height=580");
});

test("display prefs merge patches and survive corrupt storage", () => {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  assert.deepEqual(loadDisplayPrefs(storage), {});
  saveDisplayPrefs({ hud: false }, storage);
  saveDisplayPrefs({ bounds: { left: 1, top: 2, width: 800, height: 600 } }, storage);
  assert.deepEqual(loadDisplayPrefs(storage), { hud: false, bounds: { left: 1, top: 2, width: 800, height: 600 } });
  data.set([...data.keys()][0], "{broken");
  assert.deepEqual(loadDisplayPrefs(storage), {});
});

test("surface options reach the display, both at attach and afterwards", () => {
  const rig = makeRig();
  seed(rig.host);
  rig.host.setSurfaceOptions({ mode: "hybrid", opacity: 0.5 });
  rig.host.detach();
  rig.endpoint.windowId = popupWindowId(rig);
  rig.endpoint.start();
  rig.bus.flush();
  assert.deepEqual(rig.remote.surface, { mode: "hybrid", opacity: 0.5, lighting: 0.8, colorAxis: null });

  rig.host.setSurfaceOptions({ mode: "surface", colorAxis: 0 });
  rig.bus.flush();
  assert.deepEqual(rig.remote.surface, rig.local.surface);
  assert.equal(rig.remote.surface.mode, "surface");
});

test("the colour field reaches the display, which owns its clock and returns exact phases on pause", async () => {
  const rig = makeRig();
  seed(rig.host);
  rig.host.setScene(POINTS.map((p) => p.slice()), EDGES, null, RECIPE, null, { kind: "surface", triangles: [[0, 1, 2]] });
  rig.host.setSurfaceOptions({ mode: "surface" });
  rig.host.setFieldOptions({ mode: "mobius", seeds: 9 });
  rig.host.setFieldPhases({ angleA: 1, angleB: 2, phase: 3, flow: 4 });
  rig.host.detach();
  rig.endpoint.windowId = popupWindowId(rig);
  rig.endpoint.start();
  rig.bus.flush();
  assert.deepEqual(rig.remote.field, rig.local.field);
  assert.deepEqual(rig.remote.getFieldPhases(), { angleA: 1, angleB: 2, phase: 3, flow: 4 });

  driveDisplay(rig, 1056);
  assert.ok(rig.remote.getFieldPhases().angleA > 1);
  const pending = rig.host.setFieldRunning(false);
  rig.bus.flush();
  await pending;
  assert.deepEqual(rig.local.getFieldPhases(), rig.remote.getFieldPhases());

  rig.host.resetFieldAnimation();
  rig.bus.flush();
  assert.deepEqual(rig.remote.getFieldPhases(), { angleA: 0, angleB: 0, phase: 0, flow: 0 });
});
