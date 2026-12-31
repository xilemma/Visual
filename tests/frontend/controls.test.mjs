import assert from "node:assert/strict";
import { test } from "node:test";

import { bindSliderPair, RotationPanel } from "../../frontend/js/controls.js";

function fakeInput(value) {
  const listeners = new Map();
  return {
    value: String(value),
    addEventListener(type, callback) {
      listeners.set(type, [...(listeners.get(type) || []), callback]);
    },
    fire(type) {
      for (const callback of listeners.get(type) || []) callback();
    },
  };
}

function pair(options = {}) {
  const slider = fakeInput(options.start ?? 5);
  const number = fakeInput(options.start ?? 5);
  const changes = [];
  const binding = bindSliderPair(slider, number, {
    min: 1, max: 10, reset: 3, format: (v) => v.toFixed(1), onChange: (v) => changes.push(v), ...options.bind,
  });
  return { slider, number, changes, binding };
}

test("dragging the slider updates the number box and reports the value", () => {
  const { slider, number, changes, binding } = pair();
  slider.value = "7";
  slider.fire("input");
  assert.equal(number.value, "7.0");
  assert.deepEqual(changes, [7]);
  assert.equal(binding.get(), 7);
});

test("typing in the number box moves the slider, clamping what the slider shows but not rejecting the keystroke", () => {
  const { slider, number, changes, binding } = pair();
  number.value = "4.5";
  number.fire("input");
  assert.equal(slider.value, "4.5");
  number.value = "99";
  number.fire("input");
  assert.equal(binding.get(), 10);
  assert.equal(slider.value, "10");
  number.value = "";
  number.fire("input");
  assert.equal(changes.length, 2, "an empty box mid-edit is ignored");
});

test("leaving the number box snaps it to a valid formatted value, and an unreadable entry falls back to the reset value", () => {
  const { number, binding } = pair();
  number.value = "0.2";
  number.fire("blur");
  assert.equal(number.value, "1.0");
  number.value = "abc";
  number.fire("blur");
  assert.equal(binding.get(), 3);
  assert.equal(number.value, "3.0");
});

test("double-clicking the slider resets, and set() updates both controls without reporting a change", () => {
  const { slider, number, changes, binding } = pair();
  slider.fire("dblclick");
  assert.deepEqual(changes, [3]);
  binding.set(8);
  assert.equal(slider.value, "8");
  assert.equal(number.value, "8.0");
  assert.deepEqual(changes, [3]);
  binding.set(-5);
  assert.equal(binding.get(), 1, "programmatic values are clamped too");
});

test("posing into a hidden axis adds one rotation and later turns that same row", () => {
  const angles = [];
  const panel = new RotationPanel(null, null, (id, radians) => angles.push([id, radians]));
  panel._render = () => {}; // no DOM here
  panel.addRow();

  panel.poseInto(3, 20);
  assert.equal(panel.rows.length, 1, "a removed row is not brought back");

  panel.poseInto(3, 20, { add: true });
  panel.poseInto(3, 20, { add: true });
  assert.deepEqual(panel.rows.map((row) => row.plane), [[0, 1], [0, 3]]);
  assert.equal(panel.rows[1].angleDeg, 20);
  assert.deepEqual(angles.at(-1), [panel.rows[1].id, (20 * Math.PI) / 180]);
});
