const keyboardPage = 0x70000;
const consumerPage = 0xc0000;
export const leftShift = 0x02;
export const shiftMask = leftShift | 0x20;

const letterKeys = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((key, i) => [4 + i, key]);
const numberKeys = [..."1234567890"].map((key, i) => [30 + i, key]);
const functionKeys = Array.from({ length: 24 }, (_, i) => [i < 12 ? 58 + i : 104 + i - 12, `F${i + 1}`]);

const keyboardKeys = new Map([
  ...letterKeys, ...numberKeys, ...functionKeys,
  [40, "Enter"], [41, "Esc"], [42, "Backspace"], [43, "Tab"], [44, "Space"],
  [45, "-"], [46, "="], [47, "["], [48, "]"], [49, "\\"], [50, "非 US #"],
  [51, ";"], [52, "'"], [53, "`"], [54, ","], [55, "."], [56, "/"],
  [57, "Caps Lock"], [70, "Print Screen"], [71, "Scroll Lock"], [72, "Pause"],
  [73, "Insert"], [74, "Home"], [75, "Page Up"], [76, "Delete"], [77, "End"],
  [78, "Page Down"], [79, "→"], [80, "←"], [81, "↓"], [82, "↑"], [83, "Num Lock"],
  [84, "テンキー /"], [85, "テンキー *"], [86, "テンキー -"], [87, "テンキー +"],
  [88, "テンキー Enter"], ...Array.from({ length: 10 }, (_, i) => [89 + i, `テンキー ${(i + 1) % 10}`]),
  [99, "テンキー ."], [100, "非 US \\"], [101, "Application"], [135, "ろ"], [136, "ひらがな"],
  [137, "¥"], [138, "変換"], [139, "無変換"], [144, "かな"], [145, "英数"],
  [224, "左 Ctrl"], [225, "左 Shift"], [226, "左 Alt"], [227, "左 GUI"],
  [228, "右 Ctrl"], [229, "右 Shift"], [230, "右 Alt"], [231, "右 GUI"],
]);
const consumerKeys = new Map([
  [0x6f, "輝度アップ"], [0x70, "輝度ダウン"], [0xb5, "次のトラック"], [0xb6, "前のトラック"],
  [0xb7, "停止"], [0xcd, "再生 / 一時停止"], [0xe2, "ミュート"], [0xe9, "音量アップ"],
  [0xea, "音量ダウン"], [0x224, "戻る"], [0x225, "進む"],
]);

// USB usages describe physical positions. The host's JIS/US layout supplies the character.
const jisBase = new Map([
  [46, "^"], [47, "@"], [48, "["], [49, "]"], [52, ":"], [53, "半角/全角"],
]);
const usShift = new Map([
  ...[..."!@#$%^&*()"].map((key, i) => [30 + i, key]),
  [45, "_"], [46, "+"], [47, "{"], [48, "}"], [49, "|"], [50, "~"], [51, ":"],
  [52, '"'], [53, "~"], [54, "<"], [55, ">"], [56, "?"], [100, "|"],
]);
const jisShift = new Map([
  ...[..."!\"#$%&'()"].map((key, i) => [30 + i, key]),
  [45, "="], [46, "~"], [47, "`"], [48, "{"], [49, "}"], [51, "+"], [52, "*"],
  [54, "<"], [55, ">"], [56, "?"], [135, "_"], [137, "|"],
]);

export const modifierOptions = [
  [1, "左 Ctrl"], [2, "左 Shift"], [4, "左 Alt"], [8, "左 GUI"],
  [16, "右 Ctrl"], [32, "右 Shift"], [64, "右 Alt"], [128, "右 GUI"],
];

function keycodeLegend(value, { layout = "jis", resolveShift = false } = {}) {
  if (!value) return { key: "なし", modifiers: [] };
  const code = value & 0xffff;
  const page = value & 0xff0000;
  const mods = value >>> 24;
  if (page === keyboardPage || page === 0) {
    const shifted = code >= 4 && code <= 29
      ? keyboardKeys.get(code)
      : (layout === "jis" ? jisShift : usShift).get(code);
    if (resolveShift && mods !== 0 && (mods & ~shiftMask) === 0 && shifted) {
      return { key: shifted, modifiers: [] };
    }
  }

  const base = page === keyboardPage || (page === 0 && keyboardKeys.has(code))
    ? (layout === "jis" ? jisBase.get(code) : undefined) ?? keyboardKeys.get(code)
    : page === consumerPage ? consumerKeys.get(code) : undefined;
  const names = modifierOptions.filter(([bit]) => mods & bit).map(([, name]) => name.slice(2));
  return {
    key: base ?? `0x${(value & 0xffffff).toString(16).toUpperCase()}`,
    modifiers: [...new Set(names)],
  };
}

export function keycodeLabel(value, options) {
  const { key, modifiers } = keycodeLegend(value, options);
  return [...modifiers, key].join("+");
}

function keyBindingLabel(value, secondary, options) {
  const legend = keycodeLegend(value, options);
  const primary = [...legend.modifiers, legend.key].join("+");
  return legend.modifiers.length ? { primary, secondary, legend } : { primary, secondary };
}

export function keycodeOptions(layout) {
  return [...keyboardKeys.keys()].map((code) => [keyboardPage | code, keycodeLabel(keyboardPage | code, { layout })])
    .concat([...consumerKeys].map(([code, name]) => [consumerPage | code, name]));
}

export function shiftedKeycodeOptions(layout) {
  const symbols = layout === "jis" ? [...jisShift] : [...usShift].filter(([code]) => code !== 50 && code !== 100);
  const uppercase = letterKeys.map(([code, letter]) => [code, `${letter}（大文字）`]);
  return [...symbols, ...uppercase].map(([code, character]) => [
    (leftShift << 24) | keyboardPage | code, character,
  ]);
}

export function pickerBaseKeycode(value) {
  const base = value & 0xffffff;
  // Existing Rokibo bindings may omit the keyboard usage page.
  return keyboardKeys.has(base) ? keyboardPage | base : base;
}

function matches(choices, value) {
  return !choices.length || choices.some((item) => {
    if (item.kind === "constant") return item.value === value;
    if (item.kind === "nil") return value === 0;
    if (item.kind === "range") return value >= item.min && value <= item.max;
    return true;
  });
}

export function matchingSetIndex(sets, values) {
  return sets.findIndex((set) => set.every((choices, i) => matches(choices, values[i])));
}

export function bindingLabel(binding, behavior, layers, options) {
  if (!binding || binding.behaviorId < 0) return { primary: "—", secondary: "" };
  const name = behavior?.name ?? `Behavior ${binding.behaviorId}`;
  const kind = name.toLowerCase();
  if (kind === "transparent") return { primary: "▽", secondary: "透過" };
  if (kind === "none") return { primary: "—", secondary: "割り当てなし" };
  if (kind === "key press" || kind === "key toggle") {
    return keyBindingLabel(binding.param1, kind === "key toggle" ? "Toggle" : "", options);
  }
  if (kind === "mod-tap" || kind === "layer-tap") {
    const hold = kind === "mod-tap" ? keycodeLabel(binding.param1, options)
      : layers.find(({ id }) => id === binding.param1)?.name ?? `レイヤー ${binding.param1}`;
    return keyBindingLabel(binding.param2, hold, options);
  }

  const sets = behavior?.sets ?? [];
  const params = [binding.param1, binding.param2];
  const parameters = sets[Math.max(0, matchingSetIndex(sets, params))] ?? [];
  const values = params.map((value, index) => {
    const choices = parameters[index] ?? [];
    const constant = choices.find((item) => item.kind === "constant" && item.value === value);
    if (constant?.name) return constant.name;
    if (choices.some(({ kind }) => kind === "layer")) return layers.find(({ id }) => id === value)?.name ?? value;
    if (choices.some(({ kind }) => kind === "hid")) return keycodeLabel(value, options);
    return choices.some(({ kind }) => kind !== "nil") ? value : undefined;
  }).filter((value) => value !== undefined);
  // The definition's name says more than the behavior shared by all definitions.
  if (behavior?.definitions) return { primary: String(values[0] ?? binding.param1), secondary: name };
  if (kind === "bluetooth") {
    // Put the profile number in the larger first line; the command name can wrap below it.
    const [command, ...profile] = values;
    return { primary: ["BT", ...profile].join(" "), secondary: String(command ?? "") };
  }
  return { primary: name, secondary: values.join(" / ") };
}
