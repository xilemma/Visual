import {
  ANGLE_EPOCH_OPS,
  DISPLAY_WINDOW_PARAM,
  PROTOCOL_VERSION,
  WINDOW_NAME,
  captureViewerState,
  isMessage,
  makeId,
  viewsEqual,
} from "./display-protocol.js";

/**
 * Controller-side facade with the same method surface as Viewer. The local viewer stays the controller's state mirror in
 * every mode: all setters hit it, and while a display is attached it is suspended (no rendering, no clock) and only adopts
 * what the display reports, so exactly one window ever advances the animation.
 * Modes: embedded | connecting (popup opened, waiting for it) | detached | recovering (display gone, waiting to see if it reloads).
 */
export class DisplayHost {
  constructor(local, options = {}) {
    this.local = local;
    this.channel = options.channel;
    this.controllerId = options.controllerId ?? makeId();
    this._openWindow = options.openWindow ?? ((url, name, features) => window.open(url, name, features));
    this._displayUrl = options.displayUrl ?? "display.html";
    this._getFeatures = options.getWindowFeatures ?? (() => "popup=yes,width=1280,height=800");
    this._setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this._clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));
    this._requestTimeoutMs = options.requestTimeoutMs ?? 1500;
    this._graceMs = options.graceMs ?? 1500;
    this._connectTimeoutMs = options.connectTimeoutMs ?? 10000;
    this._closedPollMs = options.closedPollMs ?? 500;
    this._onModeChange = options.onModeChange ?? (() => {});
    this._onStatus = options.onStatus ?? (() => {});
    this._onRemoteCommand = options.onRemoteCommand ?? (() => {});
    this._onDisplayVisibility = options.onDisplayVisibility ?? (() => {});

    this.mode = "embedded";
    this.remote = null; // { id, seq } while a display is attached
    this.angleEpoch = 0;
    this.displayVisible = true;
    this._legend = null;
    this._handle = null;
    this._handleWindowId = null;
    this._localSuspended = false;
    this._pending = new Map();
    this._nextRequest = 1;
    this._reattachWaiter = null;
    this._timers = { connect: null, grace: null, attach: null, detach: null, closed: null };
    this._transformListener = null;
    this._windowListener = null;
    this._sectionListener = null;
    this._fieldListener = null;

    this.channel.onmessage = (event) => this._onMessage(event.data);
  }

  /** Solicits `hello` from any display that is already open, e.g. one that survived a reload of this page. */
  start() {
    this._postRaw({ t: "who" });
  }

  /** Lets a display know this page is going away; it keeps rendering its last state. */
  announceClosing() {
    this._postRaw({ t: "controller-bye" });
  }

  dispose() {
    this._clearTimers();
    this._closeHandle();
    this.channel.onmessage = null;
  }

  get basePoints() {
    return this.local.basePoints;
  }

  get hasWindowHandle() {
    return this._handle !== null;
  }

  // ---- Viewer surface: every mutator updates the local mirror first, then the display ----

  setScene(points, edges, labels, recipe, halfspaces = null, mesh = null) {
    this.local.setScene(points, edges, labels, recipe, halfspaces, mesh);
    this._mirror("setScene", [points, edges, labels, recipe, halfspaces, mesh]);
  }

  setStructure(points, edges, labels, halfspaces = null, mesh = null) {
    this.local.setStructure(points, edges, labels, halfspaces, mesh);
    this._mirror("setStructure", [points, edges, labels, halfspaces, mesh]);
  }

  setSliceOptions(options) {
    this.local.setSliceOptions(options);
    this._mirror("setSliceOptions", [options]);
  }

  get slice() {
    return this.local.slice;
  }

  get sliceAvailable() {
    return this.local.sliceAvailable;
  }

  setSurfaceOptions(options) {
    this.local.setSurfaceOptions(options);
    this._mirror("setSurfaceOptions", [options]);
  }

  get surface() {
    return this.local.surface;
  }

  get surfaceAvailable() {
    return this.local.surfaceAvailable;
  }

  get surfaceRadius() {
    return this.local.surfaceRadius;
  }

  setFieldOptions(options) {
    this.local.setFieldOptions(options);
    this._mirror("setFieldOptions", [options]);
  }

  get field() {
    return this.local.field;
  }

  get fieldRunning() {
    return this.local.fieldRunning;
  }

  /** Like setAnimating: pausing a detached view resolves once the display's exact phases have arrived. */
  setFieldRunning(flag) {
    this.local.setFieldRunning(flag);
    this._mirror("setFieldRunning", [flag]);
    return flag || !this.remote ? Promise.resolve(true) : this.syncState();
  }

  setFieldPhases(phases) {
    this.local.setFieldPhases(phases);
    this._mirror("setFieldPhases", [phases]);
  }

  getFieldPhases() {
    return this.local.getFieldPhases();
  }

  resetFieldAnimation() {
    this.local.resetFieldAnimation();
    this._mirror("resetFieldAnimation", []);
  }

  setFieldStateListener(listener) {
    this._fieldListener = listener;
    this.local.setFieldStateListener(listener);
  }

  setProjectionRecipe(recipe) {
    this.local.setProjectionRecipe(recipe);
    this._mirror("setProjectionRecipe", [recipe]);
  }

  setRotations(rotations) {
    this.local.setRotations(rotations);
    this._mirror("setRotations", [rotations]);
  }

  setSliceRotations(rotations) {
    this.local.setSliceRotations(rotations);
    this._mirror("setSliceRotations", [rotations]);
  }

  setRotationAngle(id, radians) {
    this.local.setRotationAngle(id, radians);
    this._mirror("setRotationAngle", [id, radians]);
  }

  setOffset(offset) {
    this.local.setOffset(offset);
    this._mirror("setOffset", [offset]);
  }

  setWindowRadius(radius) {
    this.local.setWindowRadius(radius);
    this._mirror("setWindowRadius", [radius]);
  }

  resetRotations() {
    this.local.resetRotations();
    this._mirror("resetRotations", []);
  }

  setView(view) {
    this.local.setView(view);
    if (view) this._mirror("setView", [view]);
  }

  /** Axis-legend labels shown by the display's overlay. */
  setLegend(legend) {
    this._legend = legend;
    this._mirror("legend", [legend]);
  }

  /** Returns the live phases: immediately when playing or embedded, after the display's exact answer when pausing a detached view. */
  setAnimating(flag) {
    this.local.setAnimating(flag);
    this._mirror("setAnimating", [flag]);
    if (flag || !this.remote) return this.local.getRotationAngles();
    return this.syncState().then(() => this.local.getRotationAngles());
  }

  getRotationAngles() {
    return this.local.getRotationAngles();
  }

  getView() {
    return this.local.getView();
  }

  setTransformStateListener(listener) {
    this._transformListener = listener;
    this.local.setTransformStateListener(listener);
  }

  setWindowStateListener(listener) {
    this._windowListener = listener;
    this.local.setWindowStateListener(listener);
  }

  setSectionStateListener(listener) {
    this._sectionListener = listener;
    this.local.setSectionStateListener(listener);
  }

  setViewChangeListener(listener) {
    this.local.setViewChangeListener(listener);
  }

  /** Pulls exact phases and camera from the display so the mirror is current; resolves false if the display fails to answer. */
  async syncState() {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!this.remote) return true;
      const reply = await this._requestState();
      if (!reply) return false;
      if (reply.epoch === this.angleEpoch) {
        this._adoptState(reply);
        return true;
      }
    }
    return false;
  }

  /** Embedded: the last drawn frame. Otherwise: exact phases from the display, then the same pipeline the render loop uses. */
  getSnapshotForMetrics() {
    if (!this._localSuspended) return this.local.getSnapshotForMetrics();
    return this.syncState().then(() => this.local.computeSnapshot());
  }

  // ---- Display mode control ----

  /** Opens the display window. Must run synchronously inside a user gesture or the browser will block the popup. */
  detach() {
    if (this.mode !== "embedded") {
      this.focusDisplay();
      return { ok: true };
    }
    if (this._handle && !this._handle.closed) {
      this.focusDisplay();
      return { ok: true };
    }
    const windowId = makeId();
    const popupUrl = new URL(this._displayUrl, globalThis.location?.href ?? "http://localhost/");
    popupUrl.searchParams.set(DISPLAY_WINDOW_PARAM, windowId);
    const handle = this._openWindow(popupUrl.href, WINDOW_NAME, this._getFeatures());
    if (!handle) {
      this._status("The browser blocked the display window. Allow pop-ups for this address, or open the display page manually.", "warn");
      return { ok: false, reason: "blocked" };
    }
    this._handle = handle;
    this._handleWindowId = windowId;
    this._setMode("connecting");
    this._timers.connect = this._setTimer(() => this._connectTimedOut(), this._connectTimeoutMs);
    this._pollHandle();
    return { ok: true };
  }

  /** Brings the visualization back into this window, resuming from the display's exact phases and camera. */
  reattach() {
    if (this.mode === "connecting") {
      this._closeHandle();
      this._resumeEmbedded();
      return Promise.resolve();
    }
    if (!this.remote) {
      this._closeHandle();
      this._resumeEmbedded();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this._reattachWaiter = resolve;
      this._post({ t: "detach", to: this.remote.id, seq: this.remote.seq++, reason: "reattach" });
      this._timers.detach = this._setTimer(() => this._finishReattach(), this._requestTimeoutMs);
    });
  }

  focusDisplay() {
    try {
      this._handle?.focus?.();
    } catch {
      // Focus is best-effort; browsers may refuse it.
    }
  }

  // ---- Incoming messages ----

  _onMessage(message) {
    if (!isMessage(message)) return;
    if (message.t === "hello") {
      this._onHello(message);
      return;
    }
    if (message.ctl !== this.controllerId || !this.remote || message.id !== this.remote.id) return;
    switch (message.t) {
      case "state":
        this._onState(message);
        break;
      case "angles":
        if (message.epoch === this.angleEpoch) {
          this._applyAngles(message.angles);
          this._transformListener?.(this.local.getRotationAngles());
        }
        break;
      case "field":
        if (message.epoch === this.angleEpoch) {
          this.local.setFieldPhases(message.phases);
          this._fieldListener?.(this.local.getFieldPhases());
        }
        break;
      case "window":
        this._windowListener?.({ visible: message.visible, total: message.total });
        break;
      case "section":
        this._sectionListener?.(message.stats);
        break;
      case "view":
        this._adoptView(message.view);
        break;
      case "vis":
        this.displayVisible = message.visible !== false;
        this._onDisplayVisibility(this.displayVisible);
        break;
      case "cmd":
        this._onRemoteCommand(message.name);
        break;
      case "bye":
        this._onBye(message);
        break;
      case "resync":
        this.remote.seq = 1;
        this.angleEpoch += 1;
        this._sendAttach();
        break;
      case "released":
        this._dropDisplay("was taken over by another controller window");
        break;
      default:
        break;
    }
  }

  _onHello(message) {
    if (this.remote && this.remote.id === message.id) {
      this.displayVisible = message.visible !== false;
      return;
    }
    this._attach(message.id, message.visible, message.windowId);
  }

  _onState(message) {
    if (message.reqId === 0) {
      this._clearTimer(this._timers.attach);
      this._timers.attach = null;
      this._status("Display connected.", "info");
      return;
    }
    const pending = this._pending.get(message.reqId);
    if (!pending) return;
    this._pending.delete(message.reqId);
    this._clearTimer(pending.timer);
    pending.resolve(message);
  }

  _onBye(message) {
    this._adoptState(message);
    this.remote = null;
    this._clearTimer(this._timers.attach);
    this._timers.attach = null;
    this._rejectPending();
    if (this._reattachWaiter) {
      this._finishReattach();
      return;
    }
    if (this._handle && this._handle.closed) {
      this._closeHandle();
      this._resumeEmbedded();
      this._status("Display window closed; the visualization is back in this window.", "info");
      return;
    }
    // The display page may just be reloading (or this page lost its window handle): give it a moment to announce itself again.
    this._setMode("recovering");
    this._timers.grace = this._setTimer(() => {
      this._timers.grace = null;
      this._resumeEmbedded();
      this._status("Display window closed; the visualization is back in this window.", "info");
    }, this._graceMs);
  }

  // ---- Attach / detach internals ----

  _attach(displayId, visible, windowId) {
    // A displayId identifies one page load. Only the popup's stable URL token can tie a new page load to our window handle.
    const forgetHandle = this._handle !== null && windowId !== this._handleWindowId;
    const alreadyDetached = this.mode === "detached";
    if (forgetHandle) this._forgetHandle();
    this._clearTimer(this._timers.connect);
    this._timers.connect = null;
    this._clearTimer(this._timers.grace);
    this._timers.grace = null;
    if (this.remote) this._postRaw({ t: "detach", to: this.remote.id, seq: this.remote.seq++, reason: "superseded" });
    this._rejectPending();
    this.angleEpoch += 1;
    this.remote = { id: displayId, seq: 1 };
    this.displayVisible = visible !== false;
    this._suspendLocal();
    this._sendAttach();
    this._setMode("detached");
    // The mode can stay detached while the handle changes; refresh controls such as "Bring display to front" as well.
    if (forgetHandle && alreadyDetached) this._onModeChange(this.mode);
    this._timers.attach = this._setTimer(() => this._dropDisplay("did not respond"), this._requestTimeoutMs);
    this._pollHandle();
  }

  _sendAttach() {
    this._post({ t: "attach", to: this.remote.id, state: captureViewerState(this.local, this._legend), epoch: this.angleEpoch });
  }

  /** Gives the visualization back to this window from the last state the mirror knows. */
  _dropDisplay(reason) {
    const old = this.remote;
    this.remote = null;
    this._clearTimer(this._timers.attach);
    this._timers.attach = null;
    this._rejectPending();
    if (old) this._postRaw({ t: "detach", to: old.id, seq: old.seq, reason: "timeout" });
    if (this.mode === "embedded") return;
    this._resumeEmbedded();
    this._status(`The display window ${reason}; the visualization is back in this window.`, "warn");
  }

  _finishReattach() {
    this._clearTimer(this._timers.detach);
    this._timers.detach = null;
    const waiter = this._reattachWaiter;
    this._reattachWaiter = null;
    this.remote = null;
    this._closeHandle();
    this._resumeEmbedded();
    waiter?.();
  }

  _connectTimedOut() {
    this._timers.connect = null;
    if (this.mode !== "connecting") return;
    this._setMode("embedded");
    this._status("The display window has not connected yet. It must open at this same address; it will attach if it appears later.", "warn");
  }

  _resumeEmbedded() {
    this._clearTimer(this._timers.grace);
    this._timers.grace = null;
    this._clearTimer(this._timers.connect);
    this._timers.connect = null;
    if (this._localSuspended) {
      this.local.resume();
      this._localSuspended = false;
    }
    this._setMode("embedded");
  }

  _suspendLocal() {
    if (this._localSuspended) return;
    this.local.suspend();
    this._localSuspended = true;
  }

  _setMode(mode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this._onModeChange(mode);
  }

  _status(message, kind) {
    this._onStatus(message, kind);
  }

  // ---- Window handle watching ----

  _pollHandle() {
    this._clearTimer(this._timers.closed);
    this._timers.closed = null;
    if (!this._handle) return;
    if (this._handle.closed) {
      this._onHandleClosed();
      return;
    }
    this._timers.closed = this._setTimer(() => this._pollHandle(), this._closedPollMs);
  }

  _onHandleClosed() {
    this._forgetHandle();
    if (this.mode === "connecting") {
      this._resumeEmbedded();
      this._status("The display window was closed before it connected.", "warn");
    } else if (this.remote) {
      this.remote = null;
      this._clearTimer(this._timers.attach);
      this._timers.attach = null;
      this._rejectPending();
      this._resumeEmbedded();
      this._status("Display window closed; the visualization is back in this window.", "info");
    } else if (this.mode === "recovering") {
      this._resumeEmbedded();
      this._status("Display window closed; the visualization is back in this window.", "info");
    }
  }

  _closeHandle() {
    try {
      if (this._handle && !this._handle.closed) this._handle.close();
    } catch {
      // The window may already be gone.
    }
    this._forgetHandle();
  }

  /** Releases an obsolete popup handle without closing a display that has been superseded. */
  _forgetHandle() {
    this._clearTimer(this._timers.closed);
    this._timers.closed = null;
    this._handle = null;
    this._handleWindowId = null;
  }

  // ---- Messaging helpers ----

  _mirror(name, args) {
    if (ANGLE_EPOCH_OPS.has(name)) this.angleEpoch += 1;
    if (!this.remote) return;
    this._post({ t: "op", to: this.remote.id, seq: this.remote.seq++, name, args, epoch: this.angleEpoch });
  }

  _requestState() {
    if (!this.remote) return Promise.resolve(null);
    return new Promise((resolve) => {
      const reqId = this._nextRequest++;
      const timer = this._setTimer(() => {
        this._pending.delete(reqId);
        resolve(null);
        this._dropDisplay("is not responding");
      }, this._requestTimeoutMs);
      this._pending.set(reqId, { resolve, timer });
      this._post({ t: "sync", to: this.remote.id, seq: this.remote.seq++, reqId });
    });
  }

  _rejectPending() {
    for (const { resolve, timer } of this._pending.values()) {
      this._clearTimer(timer);
      resolve(null);
    }
    this._pending.clear();
  }

  _adoptState(message) {
    if (message.epoch === this.angleEpoch) {
      this._applyAngles(message.angles);
      if (message.fieldPhases) this.local.setFieldPhases(message.fieldPhases);
    }
    if (message.view) this._adoptView(message.view);
  }

  _applyAngles(pairs) {
    for (const [id, radians] of pairs) this.local.setRotationAngle(id, radians);
  }

  _adoptView(view) {
    if (view && !viewsEqual(this.local.getView(), view)) this.local.setView(view);
  }

  _clearTimers() {
    for (const [name, id] of Object.entries(this._timers)) {
      this._clearTimer(id);
      this._timers[name] = null;
    }
  }

  _post(message) {
    try {
      this.channel.postMessage({ v: PROTOCOL_VERSION, ctl: this.controllerId, ...message });
      return true;
    } catch {
      if (this.remote) this._dropDisplay("could not be reached");
      return false;
    }
  }

  _postRaw(message) {
    try {
      this.channel.postMessage({ v: PROTOCOL_VERSION, ctl: this.controllerId, ...message });
    } catch {
      // Best effort only.
    }
  }
}
