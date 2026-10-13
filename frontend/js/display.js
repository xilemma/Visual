import { DisplayEndpoint } from "./display-endpoint.js";
import { CHANNEL_NAME, loadDisplayPrefs, saveDisplayPrefs } from "./display-protocol.js";
import { initTooltips } from "./tooltip.js";
import { Viewer } from "./viewer.js";

initTooltips();

const byId = (id) => document.getElementById(id);
const els = {
  container: byId("viewer-container"),
  canvas: byId("viewer-canvas"),
  legend: [byId("axis-legend-x"), byId("axis-legend-y"), byId("axis-legend-z")],
  hud: byId("display-hud"),
  fullscreenBtn: byId("display-fullscreen-btn"),
  hideBtn: byId("display-hide-btn"),
  reattachBtn: byId("display-reattach-btn"),
  status: byId("display-status"),
  idle: byId("display-idle"),
  idleTitle: byId("display-idle-title"),
  idleText: byId("display-idle-text"),
  claimBtn: byId("display-claim-btn"),
};

const ORIGIN_HINT = `This page only talks to a controller opened at ${location.origin}/ (127.0.0.1 and localhost count as different addresses).`;
const IDLE_COPY = {
  idle: ["Waiting for the controller", `Open N-D Projection Studio in another window; this display attaches automatically. ${ORIGIN_HINT}`, false],
  released: ["Returned to the controller", "The visualization is back in the controller window. You can close this window or reconnect it.", true],
  superseded: ["Replaced by another display", "Another display window took over rendering. Close this one or take rendering back.", true],
};

const viewer = new Viewer(els.canvas);
const endpoint = new DisplayEndpoint(viewer, {
  channel: new BroadcastChannel(CHANNEL_NAME),
  isVisible: () => document.visibilityState === "visible",
  onStatus: renderState,
  onLegend: (legend) => {
    els.legend.forEach((el, i) => {
      el.textContent = Array.isArray(legend) ? legend[i] ?? "\u2013" : "\u2013";
    });
  },
  // Only script-opened windows may close themselves; otherwise the "released" overlay stays up.
  onDetached: (reason) => {
    if (reason === "reattach") window.close();
  },
});

function renderState(state) {
  const copy = IDLE_COPY[state];
  els.idle.hidden = !copy;
  if (copy) {
    [els.idleTitle.textContent, els.idleText.textContent] = copy;
    els.claimBtn.hidden = !copy[2];
  }
  const lost = state === "controller-lost";
  els.status.hidden = !lost;
  els.status.textContent = lost ? `Controller disconnected. Reload or reopen it at ${location.origin}/ and this display reconnects by itself.` : "";
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else els.container.requestFullscreen().catch(() => {});
}

function setClean(clean) {
  document.body.classList.toggle("display-clean", clean);
  els.hideBtn.setAttribute("aria-pressed", String(clean));
  saveDisplayPrefs({ clean });
}

function returnToController() {
  if (!endpoint.requestCommand("reattach")) window.close();
}

els.fullscreenBtn.addEventListener("click", (event) => {
  toggleFullscreen();
  event.currentTarget.blur();
});
els.hideBtn.addEventListener("click", (event) => {
  setClean(!document.body.classList.contains("display-clean"));
  event.currentTarget.blur();
});
els.reattachBtn.addEventListener("click", returnToController);
els.claimBtn.addEventListener("click", () => endpoint.claim());

window.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === "f") toggleFullscreen();
  else if (key === "h") setClean(!document.body.classList.contains("display-clean"));
  else if (key === " " && (event.target === document.body || event.target === els.canvas)) {
    event.preventDefault();
    endpoint.requestCommand("togglePause");
  }
});

// The HUD fades while the pointer is still so it never sits on a capture.
let hudTimer = null;
function wakeHud() {
  els.hud.classList.remove("idle");
  clearTimeout(hudTimer);
  hudTimer = setTimeout(() => els.hud.classList.add("idle"), 2500);
}
window.addEventListener("pointermove", wakeHud);
window.addEventListener("pointerdown", wakeHud);
wakeHud();

// Remember where the user put this window so the controller can reopen it there (not while fullscreen).
let boundsTimer = null;
function saveBounds() {
  if (document.fullscreenElement) return;
  saveDisplayPrefs({ bounds: { left: window.screenX, top: window.screenY, width: window.innerWidth, height: window.innerHeight } });
}
window.addEventListener("resize", () => {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(saveBounds, 400);
});

document.addEventListener("visibilitychange", () => endpoint.setVisible(document.visibilityState === "visible"));
document.addEventListener("fullscreenchange", () => {
  els.fullscreenBtn.textContent = document.fullscreenElement ? "\u26F6 Exit fullscreen" : "\u26F6 Fullscreen";
});
window.addEventListener("pagehide", () => {
  saveBounds();
  endpoint.handlePageHide();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) endpoint.announce();
});

setClean(Boolean(loadDisplayPrefs().clean));
endpoint.start();

// Handles for manual inspection and scripted checks.
window.ndDebug = { viewer, endpoint };
