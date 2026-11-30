import assert from "node:assert/strict";
import { test } from "node:test";

import { bindSliderPair } from "../../frontend/js/controls.js";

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
