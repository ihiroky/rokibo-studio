import test from "node:test";
import assert from "node:assert/strict";
import { bindingLabel, keycodeLabel, pickerBaseKeycode, shiftedKeycodeOptions } from "../src/keycodes.js";

test("uses the selected host layout to render Shift-only combinations", () => {
  const jis = { layout: "jis", resolveShift: true };
  const us = { ...jis, layout: "us" };
  assert.equal(keycodeLabel(0x0207001f, jis), '"');
  assert.equal(keycodeLabel(0x0207001f, us), "@");
  assert.equal(keycodeLabel(0x0207001f, { ...jis, resolveShift: false }), "Shift+2");
  assert.equal(keycodeLabel(0x2007002d, jis), "=");
  assert.equal(keycodeLabel(0x02000089, jis), "|");
  assert.equal(keycodeLabel(0x0307001f, jis), "Ctrl+Shift+2");
  assert.equal(keycodeLabel(0x02070028, jis), "Shift+Enter");
});

test("resolves a Shift keycode in a layer-tap tap action", () => {
  assert.deepEqual(
    bindingLabel(
      { behaviorId: 1, param1: 6, param2: 0x0207001f },
      { name: "Layer-Tap" },
      [{ id: 6, name: "SCROLL_MACRO" }],
      { layout: "jis", resolveShift: true },
    ),
    { primary: '"', secondary: "SCROLL_MACRO" },
  );
});

test("keeps modifiers separate from the key legend and preserves the full label", () => {
  const label = bindingLabel(
    { behaviorId: 1, param1: 0x0307001f },
    { name: "Key Press" },
    [],
    { layout: "jis", resolveShift: true },
  );
  assert.equal(label.primary, "Ctrl+Shift+2");
  assert.deepEqual(label.legend, { key: "2", modifiers: ["Ctrl", "Shift"] });
});

test("selectable shifted characters use the selected layout's physical keycodes", () => {
  const codes = (layout) => new Map(shiftedKeycodeOptions(layout).map(([code, label]) => [label, code]));
  assert.equal(codes("jis").get('"'), 0x0207001f);
  assert.equal(codes("us").get('"'), 0x02070034);
  assert.equal(codes("jis").get("|"), 0x02070089);
  assert.equal(codes("us").get("|"), 0x02070031);
  assert.equal(codes("us").get("~"), 0x02070035);
  assert.equal(codes("jis").get("A（大文字）"), 0x02070004);
  assert.equal(pickerBaseKeycode(0x02000089), 0x70089);
});
