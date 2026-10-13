// Panel collapse, drag-to-resize and focus view for the controller page. Preferences live under their own key,
// never in presets or the session snapshot, so saved presets are unaffected.

const PREFS_KEY = "nd-projection-studio.ui.v1";
const DEFAULT_WIDTHS = { left: 280, right: 300 };
const WIDTH_LIMITS = { left: [220, 480], right: [260, 560] };
const MIN_CANVAS_WIDTH = 240;
const KEY_STEP = 16;
const SIDES = ["left", "right"];

function loadPrefs(storage) {
  const prefs = { leftCollapsed: false, rightCollapsed: false, leftWidth: DEFAULT_WIDTHS.left, rightWidth: DEFAULT_WIDTHS.right };
  try {
    const raw = JSON.parse(storage.getItem(PREFS_KEY) || "null");
    for (const side of SIDES) {
      const [min, max] = WIDTH_LIMITS[side];
      if (typeof raw?.[`${side}Collapsed`] === "boolean") prefs[`${side}Collapsed`] = raw[`${side}Collapsed`];
      const width = raw?.[`${side}Width`];
      if (Number.isFinite(width) && width >= min && width <= max) prefs[`${side}Width`] = width;
    }
  } catch {
    // Corrupt or unavailable storage: fall back to the default layout.
  }
  return prefs;
}

function isTypingTarget(target) {
  return target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']") !== null;
}

export function initLayout(storage = globalThis.localStorage) {
  const byId = (id) => document.getElementById(id);
  const main = byId("main-layout");
  const panels = { left: byId("structure-panel"), right: byId("projection-panel") };
  const toggles = { left: byId("toggle-left-btn"), right: byId("toggle-right-btn") };
  const resizers = { left: byId("left-resizer"), right: byId("right-resizer") };
  const focusButton = byId("focus-view-btn");
  const focusExit = byId("focus-exit-btn");
  const prefs = loadPrefs(storage);
  let focusView = false;

  const other = (side) => (side === "left" ? "right" : "left");
  const shown = (side) => !focusView && !prefs[`${side}Collapsed`];
  const effectiveWidth = (side) => (shown(side) ? prefs[`${side}Width`] : 0);

  function savePrefs() {
    try {
      storage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Layout simply isn't remembered when storage is unavailable.
    }
  }

  function clampWidth(side, value) {
    const [min, max] = WIDTH_LIMITS[side];
    const room = main.clientWidth - effectiveWidth(other(side)) - MIN_CANVAS_WIDTH;
    return Math.round(Math.max(min, Math.min(max, room, value)));
  }

  function render() {
    for (const side of SIDES) {
      const visible = shown(side);
      main.style.setProperty(`--${side}-w`, `${effectiveWidth(side)}px`);
      panels[side].classList.toggle("is-collapsed", !visible);
      panels[side].inert = !visible;
      resizers[side].hidden = !visible;
      resizers[side].setAttribute("aria-valuenow", String(prefs[`${side}Width`]));
      toggles[side].setAttribute("aria-pressed", String(!prefs[`${side}Collapsed`]));
    }
    document.body.classList.toggle("focus-view", focusView);
    focusButton.setAttribute("aria-pressed", String(focusView));
    focusExit.hidden = !focusView;
  }

  function setWidth(side, value, { persist }) {
    prefs[`${side}Width`] = clampWidth(side, value);
    render();
    if (persist) savePrefs();
  }

  function setFocusView(on) {
    focusView = on;
    render();
  }

  for (const side of SIDES) {
    toggles[side].addEventListener("click", () => {
      prefs[`${side}Collapsed`] = !prefs[`${side}Collapsed`];
      render();
      savePrefs();
    });

    const handle = resizers[side];
    handle.addEventListener("pointerdown", (event) => {
      handle.setPointerCapture(event.pointerId);
      handle.classList.add("dragging");
    });
    handle.addEventListener("pointermove", (event) => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      const rect = main.getBoundingClientRect();
      setWidth(side, side === "left" ? event.clientX - rect.left : rect.right - event.clientX, { persist: false });
    });
    const endDrag = (event) => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      handle.releasePointerCapture(event.pointerId);
      handle.classList.remove("dragging");
      savePrefs();
    };
    handle.addEventListener("pointerup", endDrag);
    handle.addEventListener("pointercancel", endDrag);
    handle.addEventListener("dblclick", () => setWidth(side, DEFAULT_WIDTHS[side], { persist: true }));
    handle.addEventListener("keydown", (event) => {
      const grow = side === "left" ? "ArrowRight" : "ArrowLeft";
      const shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
      if (event.key !== grow && event.key !== shrink) return;
      event.preventDefault();
      setWidth(side, prefs[`${side}Width`] + (event.key === grow ? KEY_STEP : -KEY_STEP), { persist: true });
    });
  }

  focusButton.addEventListener("click", () => setFocusView(!focusView));
  focusExit.addEventListener("click", () => setFocusView(false));
  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape" && focusView) setFocusView(false);
    else if ((event.key === "f" || event.key === "F") && !isTypingTarget(event.target)) setFocusView(!focusView);
  });

  render();
}
