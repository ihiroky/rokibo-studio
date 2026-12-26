import { blankDefinition } from "./behavior-rpc.js";

const hid = (name) => [{ kind: "hid", name }];
const layer = (name) => [{ kind: "layer", name }];

export function demoKeymap() {
  const definitions = [
    [1, "Key Press", [[hid("キーコード"), []]]],
    [2, "Transparent", []],
    [3, "None", []],
    [4, "Mod-Tap", [[hid("長押し"), hid("タップ")]]],
    [5, "Layer-Tap", [[layer("長押しのレイヤー"), hid("タップ")]]],
    [6, "Momentary Layer", [[layer("レイヤー"), []]]],
    [7, "Mouse Key Press", [[[
      { kind: "constant", name: "左クリック", value: 1 }, { kind: "constant", name: "右クリック", value: 2 },
      { kind: "constant", name: "中クリック", value: 4 }, { kind: "constant", name: "戻る (MB4)", value: 8 },
      { kind: "constant", name: "進む (MB5)", value: 16 },
    ], []]]],
    [10, "Runtime Hold-Tap 1", [[hid("長押し"), hid("タップ")]]],
    [14, "Runtime Hold-Tap 2", [[hid("長押し"), hid("タップ")]]],
    [15, "Runtime Hold-Tap 3", [[hid("長押し"), hid("タップ")]]],
    [16, "Runtime Hold-Tap 4", [[hid("長押し"), hid("タップ")]]],
    [23, "Runtime Hold-Tap 5", [[hid("長押し"), hid("タップ")]]],
    [24, "Runtime Hold-Tap 6", [[hid("長押し"), hid("タップ")]]],
    [25, "Runtime Hold-Tap 7", [[hid("長押し"), hid("タップ")]]],
    [26, "Runtime Hold-Tap 8", [[hid("長押し"), hid("タップ")]]],
    [11, "Runtime Mod-Morph", []],
    [12, "Runtime Tap Dance", []],
    [13, "Runtime Macro", [[[{ kind: "range", name: "Macro", min: 0, max: 7 }], []]]],
  ];
  const behaviors = new Map(definitions.map(([id, name, sets]) => [id, { id, name, sets }]));
  const binding = (behaviorId, param1 = 0, param2 = 0) => ({ behaviorId, param1, param2 });
  const press = (code, shift = false) => binding(1, 0x70000 | code | (shift ? 0x02000000 : 0));
  const base = [..."QWERTYUIOPASDFGHJKLZXCVBNM"].map((letter) => press(letter.charCodeAt(0) - 61));
  base.splice(19, 0, binding(5, 5, 0x70028));
  base.push(press(54), press(55), binding(5, 6, 0x70038));
  base.push(binding(4, 0x700e0, 0x70029), press(226), press(227), binding(5, 2, 0x7002a),
    binding(4, 0x700e1, 0x7002c), binding(5, 3, 0x70091), binding(4, 0x700e4, 0x70090),
    binding(5, 1, 0x7002b), press(47), press(135));
  const layers = ["Base", "Symbol", "Function / Cursor", "Number", "Settings", "Mouse", "Scroll / Macro"].map((name, id) => {
    let bindings = Array.from({ length: 40 }, () => binding(2));
    if (id === 0) bindings = base;
    if (id === 1) bindings.splice(0, 10, press(47), press(33, true), press(32, true), press(137, true),
      press(45, true), press(36, true), press(48), press(49), press(54, true), press(55, true));
    if (id === 3) bindings.splice(0, 10, ...Array.from({ length: 10 }, (_, i) => press(30 + i)));
    return { id, name, bindings, keys: bindings.length };
  });

  const x = [0, 97, 194, 291, 388, 915, 1012, 1109, 1206, 1303];
  const y = [84, 20, 0, 20, 45, 45, 20, 0, 20, 84];
  const bottomX = [0, 97, 194, 291, 388, 492, 811, 915, 1206, 1303];
  const bottomY = [356, 292, 272, 334, 334, 348, 348, 334, 292, 356];
  const keys = Array.from({ length: 40 }, (_, index) => {
    const column = index % 10;
    if (index < 30) {
      return { width: 100, height: 100, x: x[column], y: y[column] + Math.floor(index / 10) * 91,
        rotation: 0, originX: 0, originY: 0 };
    }
    const rotation = column === 5 ? 1500 : column === 6 ? -1500 : 0;
    return { width: 100, height: 100, x: bottomX[column], y: bottomY[column], rotation,
      originX: bottomX[column] + 50, originY: bottomY[column] + 50 };
  });
  return { layers, behaviors, maxLayerNameLength: 20, layout: { name: "Rokibo Rev.2 (デモ)", keys } };
}

export function demoBehaviorSettings() {
  const definitions = (kind, behaviorId, capacity) =>
    Array.from({ length: 16 }, (_, id) => blankDefinition({ kind, behaviorId, capacity }, id));
  const holdTap = (behaviorId, holdBehaviorId, fixedBindings) => ({
    key: String(behaviorId), kind: "hold-tap", behaviorId, customized: false, fixedBindings, unsaved: false, name: "",
    flavor: 0, tappingTermMs: 200, quickTapMs: fixedBindings ? 200 : -1, requirePriorIdleMs: -1,
    holdWhileUndecided: false, holdWhileUndecidedLinger: false, retroTap: false, holdTriggerOnRelease: false,
    holdBehaviorId, tapBehaviorId: 1,
  });
  return [
    holdTap(10, 1, false),
    holdTap(14, 1, false),
    holdTap(15, 1, false),
    holdTap(16, 1, false),
    holdTap(23, 1, false),
    holdTap(24, 1, false),
    holdTap(25, 1, false),
    holdTap(26, 1, false),
    holdTap(5, 6, true),
    holdTap(4, 1, true),
    ...definitions("mod-morph", 11),
    ...definitions("tap-dance", 12, 5),
  ];
}
