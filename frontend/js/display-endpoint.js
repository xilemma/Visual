import { DISPLAY_WINDOW_PARAM, PROTOCOL_VERSION, applyOp, applyViewerState, isMessage, makeId, viewsEqual } from "./display-protocol.js";

const VIEW_PUSH_INTERVAL_MS = 50;

/**
 * Display-window side of the sync protocol. While attached, this window's viewer owns the animation clock and the camera;
 * everything else is mirrored from the controller. `viewer` needs the SceneCore surface plus getView/setView/setViewChangeListener.
 */
export class DisplayEndpoint {
  constructor(viewer, options = {}) {
    this.viewer = viewer;
    this.channel = options.channel;
    this.displayId = options.displayId ?? makeId();
    this.windowId = options.windowId ?? new URLSearchParams(globalThis.location?.search ?? "").get(DISPLAY_WINDOW_PARAM);
    this._isVisible = options.isVisible ?? (() => true);
    this._setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this._clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));
    this._onStatus = options.onStatus ?? (() => {});
    this._onLegend = options.onLegend ?? (() => {});
    this._onDetached = options.onDetached ?? (() => {});

    this.state = "idle"; // idle | attached | controller-lost | superseded | released
    this.controllerId = null;
    this.expectedSeq = 1;
    this.appliedEpoch = 0;
    this._parked = false; // after an explicit detach, stay quiet until the user chooses "Connect here"
    this._resyncRequested = false;
    this._applyingRemote = false;
    this._lastPushedView = null;
    this._viewTimer = null;
  }

  start() {
    this.channel.onmessage = (event) => this._onMessage(event.data);
    this.viewer.setTransformStateListener((angles) => this._push({ t: "angles", epoch: this.appliedEpoch, angles: [...angles] }));
    this.viewer.setWindowStateListener(({ visible, total }) => this._push({ t: "window", visible, total }));
    this.viewer.setSectionStateListener((stats) => this._push({ t: "section", stats }));
    this.viewer.setFieldStateListener((phases) => this._push({ t: "field", epoch: this.appliedEpoch, phases }));
    this.viewer.setViewChangeListener(() => this._scheduleViewPush());
    this._setState("idle");
    this.announce();
  }

  /** Tells any listening controller this display exists; the newest announcer is the one a controller attaches to. */
  announce() {
    if (!this._parked) this._post({ t: "hello", visible: this._isVisible(), windowId: this.windowId });
  }

  /** The user asked this idle or replaced display to take over rendering again. */
  claim() {
    this._parked = false;
    this.announce();
  }

  setVisible(visible) {
    this._push({ t: "vis", visible });
  }

  /** Asks the attached controller to act on the user's behalf ("togglePause" | "reattach"); false when unattached. */
  requestCommand(name) {
    if (!this.controllerId) return false;
    this._push({ t: "cmd", name });
    return true;
  }

  /** Best-effort final state for the controller when this page goes away, so it can resume from the exact pose. */
  handlePageHide() {
    if (this.controllerId) this._push({ t: "bye", reason: "closed", ...this._exactState() });
  }

  dispose() {
    this._clearTimer(this._viewTimer);
    this._viewTimer = null;
    this.channel.onmessage = null;
  }

  _post(message) {
    this.channel.postMessage({ v: PROTOCOL_VERSION, id: this.displayId, ...message });
  }

  _push(message) {
    if (this.controllerId) this._post({ ctl: this.controllerId, ...message });
  }

  _setState(state) {
    this.state = state;
    this._onStatus(state);
  }

  _exactState() {
    return {
      epoch: this.appliedEpoch,
      angles: [...this.viewer.getRotationAngles()],
      fieldPhases: this.viewer.getFieldPhases(),
      view: this.viewer.getView(),
      animating: this.viewer.animating,
    };
  }

  _onMessage(message) {
    if (!isMessage(message)) return;
    switch (message.t) {
      case "who":
        this.announce();
        break;
      case "controller-bye":
        if (message.ctl === this.controllerId) {
          this.controllerId = null;
          this._setState("controller-lost");
        }
        break;
      case "attach":
        if (message.to === this.displayId) this._onAttach(message);
        break;
      case "op":
      case "sync":
      case "detach":
        if (message.to === this.displayId && message.ctl === this.controllerId) this._onSequenced(message);
        break;
      default:
        break;
    }
  }

  _onAttach(message) {
    if (this.controllerId && this.controllerId !== message.ctl) this._post({ t: "released", ctl: this.controllerId });
    this.controllerId = message.ctl;
    this.expectedSeq = 1;
    this._resyncRequested = false;
    this.appliedEpoch = message.epoch;
    this._withRemoteView(() => applyViewerState(this.viewer, message.state));
    this._onLegend(message.state.legend ?? null);
    this._setState("attached");
    this._push({ t: "state", reqId: 0, ...this._exactState() });
  }

  _onSequenced(message) {
    if (message.seq !== this.expectedSeq) {
      // A gap means a message was lost; ask for a fresh full state instead of guessing.
      if (!this._resyncRequested) {
        this._resyncRequested = true;
        this._push({ t: "resync" });
      }
      return;
    }
    this.expectedSeq += 1;
    if (message.t === "op") this._applyOp(message);
    else if (message.t === "sync") this._push({ t: "state", reqId: message.reqId, ...this._exactState() });
    else this._onDetach(message);
  }

  _applyOp(message) {
    if (message.name === "legend") {
      this._onLegend(message.args?.[0] ?? null);
    } else if (message.name === "setView") {
      this._withRemoteView(() => applyOp(this.viewer, message.name, message.args));
    } else if (!applyOp(this.viewer, message.name, message.args)) {
      return;
    }
    this.appliedEpoch = message.epoch;
  }

  _onDetach(message) {
    this._push({ t: "bye", reason: "detached", ...this._exactState() });
    this.controllerId = null;
    this._parked = message.reason === "reattach" || message.reason === "superseded";
    this._setState({ superseded: "superseded", reattach: "released" }[message.reason] ?? "idle");
    this._onDetached(message.reason);
  }

  /** Runs a camera change that came from the controller without echoing it back as if the user had orbited. */
  _withRemoteView(apply) {
    this._applyingRemote = true;
    try {
      apply();
    } finally {
      this._applyingRemote = false;
    }
    this._lastPushedView = this.viewer.getView();
  }

  _scheduleViewPush() {
    if (!this.controllerId || this._applyingRemote || this._viewTimer !== null) return;
    this._viewTimer = this._setTimer(() => {
      this._viewTimer = null;
      const view = this.viewer.getView();
      if (this._lastPushedView && viewsEqual(view, this._lastPushedView)) return;
      this._lastPushedView = view;
      this._push({ t: "view", view });
    }, VIEW_PUSH_INTERVAL_MS);
  }
}
