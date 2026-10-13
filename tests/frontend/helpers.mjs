// Shared fixtures for the display-sync tests: an in-memory BroadcastChannel stand-in, a fake clock, and a SceneCore-based viewer.
import { DisplayEndpoint } from "../../frontend/js/display-endpoint.js";
import { DisplayHost } from "../../frontend/js/display-host.js";
import { SceneCore } from "../../frontend/js/scene-core.js";
import { DISPLAY_WINDOW_PARAM } from "../../frontend/js/display-protocol.js";

export const POINTS = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
  [-2, 0.5, 0, 0],
];
export const EDGES = [[0, 1], [1, 2], [2, 3], [3, 4]];
export const RECIPE = { kind: "matrix", matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], mean: null };
export const LEGEND = ["dim 1", "dim 2", "dim 3"];

/** Delivers a structured clone to every channel except the sender, in global FIFO order, like BroadcastChannel. */
export class FakeBus {
  constructor() {
    this.channels = new Set();
    this.queue = [];
    this.log = [];
  }

  channel() {
    const bus = this;
    const channel = {
      onmessage: null,
      postMessage(data) {
        const copy = structuredClone(data);
        bus.log.push(copy);
        for (const other of bus.channels) if (other !== channel) bus.queue.push({ to: other, data: copy });
      },
      close() {
        bus.channels.delete(channel);
      },
    };
    this.channels.add(channel);
    return channel;
  }

  flush() {
    for (let guard = 0; this.queue.length; guard++) {
      if (guard > 10000) throw new Error("message storm");
      const { to, data } = this.queue.shift();
      if (this.channels.has(to)) to.onmessage?.({ data });
    }
  }

  count(type, from) {
    return this.log.filter((m) => m.t === type && (from === undefined || m.id === from)).length;
  }
}

export class FakeClock {
  constructor() {
    this.t = 0;
    this.timers = new Map();
    this.nextId = 1;
    this.setTimer = (fn, ms) => {
      const id = this.nextId++;
      this.timers.set(id, { at: this.t + ms, fn });
      return id;
    };
    this.clearTimer = (id) => {
      this.timers.delete(id);
    };
  }

  now() {
    return this.t;
  }

  advance(ms) {
    const target = this.t + ms;
    for (;;) {
      const due = [...this.timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.t = Math.max(this.t, due[1].at);
      due[1].fn();
    }
    this.t = target;
  }
}

/** SceneCore plus the camera/suspend surface of the real Viewer; ticking while suspended is a test failure. */
export class TestViewer extends SceneCore {
  constructor() {
    super();
    this.view = { position: [2.6, 2, 3.4], target: [0, 0, 0] };
    this.viewListeners = [];
    this.suspendedFlag = false;
    this.suspendCount = 0;
    this.resumeCount = 0;
    this.tickCount = 0;
  }

  get suspended() {
    return this.suspendedFlag;
  }

  suspend() {
    this.suspendedFlag = true;
    this.suspendCount += 1;
  }

  resume() {
    this.suspendedFlag = false;
    this.resumeCount += 1;
    this.resetClock();
  }

  tick(now) {
    if (this.suspendedFlag) throw new Error("tick() while suspended: two clocks are running");
    this.tickCount += 1;
    return super.tick(now);
  }

  getView() {
    return { position: [...this.view.position], target: [...this.view.target] };
  }

  setView(view) {
    const changed = JSON.stringify(view) !== JSON.stringify(this.view);
    this.view = { position: [...view.position], target: [...view.target] };
    if (changed) this.fireViewChange();
  }

  setViewChangeListener(listener) {
    this.viewListeners.push(listener);
  }

  fireViewChange() {
    for (const listener of this.viewListeners) listener();
  }

  /** What a user drag does: move the camera and let OrbitControls announce it. */
  orbit(view) {
    this.view = { position: [...view.position], target: [...view.target] };
    this.fireViewChange();
  }
}

export function seed(target) {
  target.setStructure(POINTS.map((p) => p.slice()), EDGES, [0, 1, 0, 1, 2]);
  target.setProjectionRecipe(RECIPE);
  target.setRotations([
    { id: 1, type: "rotation", plane: [0, 1], speed: 0.7 },
    { id: 2, type: "rotation", plane: [0, 2], speed: -0.4 },
  ]);
  target.setOffset([0.1, 0, 0, 0]);
  target.setWindowRadius(Infinity);
}

export function makeController(bus, clock, options = {}) {
  const local = new TestViewer();
  const handle = { closed: false, focused: false, focus() { this.focused = true; }, close() { this.closed = true; } };
  const events = { modes: [], statuses: [], commands: [], visibility: [], angles: [], windows: [], opened: [] };
  const state = { popup: handle };
  const host = new DisplayHost(local, {
    channel: bus.channel(),
    controllerId: options.id ?? "ctl-A",
    openWindow: (...args) => {
      events.opened.push(args);
      return state.popup;
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onModeChange: (mode) => events.modes.push(mode),
    onStatus: (message, kind) => events.statuses.push({ message, kind }),
    onRemoteCommand: (name) => events.commands.push(name),
    onDisplayVisibility: (visible) => events.visibility.push(visible),
    ...options.host,
  });
  host.setTransformStateListener((angles) => events.angles.push(angles));
  host.setWindowStateListener((counts) => events.windows.push(counts));
  return { host, local, handle, events, state };
}

export function makeDisplay(bus, clock, options = {}) {
  const viewer = new TestViewer();
  const events = { states: [], legends: [], detached: [] };
  const endpoint = new DisplayEndpoint(viewer, {
    channel: bus.channel(),
    displayId: options.id ?? "disp-1",
    windowId: options.windowId ?? null,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onStatus: (state) => events.states.push(state),
    onLegend: (legend) => events.legends.push(legend),
    onDetached: (reason) => events.detached.push(reason),
    ...options.endpoint,
  });
  return { endpoint, viewer, events };
}

/** A popup reload keeps the URL token supplied by the controller, while a manually opened display has no token. */
export function popupWindowId(controller) {
  return new URL(controller.events.opened.at(-1)[0]).searchParams.get(DISPLAY_WINDOW_PARAM);
}

export function makeRig(options = {}) {
  const bus = new FakeBus();
  const clock = new FakeClock();
  const controller = makeController(bus, clock, options.controller);
  const display = makeDisplay(bus, clock, options.display);
  return { bus, clock, ...controller, display, remote: display.viewer, endpoint: display.endpoint };
}

/** Runs the display's render loop for `ms`, delivering its pushes after every frame. */
export function driveDisplay(rig, ms, viewer = rig.remote, step = 16) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    rig.clock.advance(step);
    viewer.tick(rig.clock.now());
    rig.bus.flush();
  }
}

/** Runs the controller's own render loop (embedded mode) for `ms`. */
export function driveLocal(rig, ms, step = 16) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    rig.clock.advance(step);
    rig.local.tick(rig.clock.now());
  }
}

/** Seeds the controller, starts a display and lets the handshake finish. */
export function attached(options) {
  const rig = makeRig(options);
  seed(rig.host);
  rig.host.setLegend(LEGEND);
  driveLocal(rig, 500);
  rig.endpoint.start();
  rig.bus.flush();
  return rig;
}
