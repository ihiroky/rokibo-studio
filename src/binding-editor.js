import { keycodeOptions, leftShift, modifierOptions, pickerBaseKeycode, shiftedKeycodeOptions, shiftMask } from "./keycodes.js";

const label = (id, name) => Object.assign(document.createElement("label"), { htmlFor: id, textContent: name });
const control = (type, id) => Object.assign(document.createElement(type), { id, required: true });

function unsignedField(id, value, min = 0, max = 0xffffffff) {
  const input = control("input", id);
  Object.assign(input, { type: "number", min, max, step: 1, value, inputMode: "numeric" });
  return input;
}

function matches(choices, value) {
  return !choices.length || choices.some((item) => {
    if (item.kind === "constant") return item.value === value;
    if (item.kind === "nil") return value === 0;
    if (item.kind === "range") return value >= item.min && value <= item.max;
    return true;
  });
}

export function bindingEditor(behaviorSelect, container, layers, options, current) {
  // Hidden runtime behaviors are unused free slots; keep the current one selectable.
  const behaviors = [...options.behaviors.values()]
    .filter((behavior) => !behavior.hidden || behavior.id === current.behaviorId)
    .sort((a, b) => a.name.localeCompare(b.name));
  const defaultId = current.behaviorId < 0
    ? behaviors.find((behavior) => behavior.name === "Key Press")?.id ?? behaviors[0]?.id
    : current.behaviorId;
  behaviorSelect.replaceChildren(...behaviors.map(({ id, name }) => new Option(name, id)));
  if (!behaviors.some(({ id }) => id === defaultId)) {
    behaviorSelect.add(new Option(`Behavior ${defaultId}`, defaultId));
  }
  behaviorSelect.value = defaultId;
  let readers = [];

  function render(initial) {
    const behavior = options.behaviors.get(Number(behaviorSelect.value));
    const sets = behavior?.sets ?? [];
    const values = initial ? [current.param1, current.param2] : [0, 0];
    container.replaceChildren();
    const matching = sets.findIndex((set) => set.every((choices, i) => matches(choices, values[i])));
    const fields = document.createElement("div");
    if (sets.length > 1) {
      const picker = control("select", `${behaviorSelect.id}-variant`);
      for (const [i, set] of sets.entries()) {
        const name = set.flat().find(({ kind, name }) => kind === "constant" && name)?.name;
        picker.add(new Option(name || `設定 ${i + 1}`, i));
      }
      picker.value = Math.max(0, matching);
      picker.addEventListener("change", () => renderFields(sets[Number(picker.value)], [0, 0]));
      container.append(label(picker.id, "動作の種類"), picker);
    }

    function renderFields(set, selected) {
      fields.replaceChildren();
      readers = [0, 1].map((i) => {
        const choices = set?.[i] ?? (!behavior ? [{ kind: "raw" }] : []);
        return parameterField(fields, behaviorSelect.id, i, choices, selected[i], layers, options.layout);
      });
    }

    renderFields(sets[Math.max(0, matching)], values);
    container.append(fields);
  }

  render(current.behaviorId === defaultId);
  behaviorSelect.onchange = () => render(false);
  return () => ({
    behaviorId: Number(behaviorSelect.value), param1: readers[0](), param2: readers[1](),
  });
}

function parameterField(parent, prefix, index, choices, value, layers, layout) {
  if (!choices.length || choices.every(({ kind }) => kind === "nil")) return () => 0;
  const id = `${prefix}-param-${index + 1}`;
  const name = choices.length === 1 && choices[0].name ? choices[0].name : `引数 ${index + 1}`;
  const group = document.createElement("div");
  group.className = "binding-field";
  parent.append(group);

  if (choices.every(({ kind }) => kind === "constant" || kind === "nil")) {
    const list = control("select", id);
    for (const choice of choices) {
      const number = choice.value ?? 0;
      list.add(new Option(choice.name || String(number), number));
    }
    if ([...list.options].some((item) => Number(item.value) === value)) list.value = value;
    group.append(label(id, name), list);
    return () => Number(list.value);
  }

  if (choices.length === 1 && choices[0].kind === "layer" && layers.length) {
    const list = control("select", id);
    for (const layer of layers) list.add(new Option(layer.name, layer.id));
    if (layers.some(({ id }) => id === value)) list.value = value;
    group.append(label(id, name), list);
    return () => Number(list.value);
  }

  if (choices.length === 1 && choices[0].kind === "hid") return hidField(group, id, name, value, layout);

  const range = choices.length === 1 && choices[0].kind === "range" ? choices[0] : {};
  const input = unsignedField(id, value < (range.min ?? 0) ? range.min : value, range.min, range.max);
  group.append(label(id, name), input);
  return () => Number(input.value) >>> 0;
}

function hidField(group, id, name, value, layout) {
  const select = control("select", id);
  const codes = new Map(keycodeOptions(layout));
  const shifted = new Map(shiftedKeycodeOptions(layout));
  const base = pickerBaseKeycode(value);
  function choiceFor(code, mask) {
    const candidate = code | (leftShift << 24);
    return (mask & shiftMask) && shifted.has(candidate) ? candidate : code;
  }
  function optionGroup(caption, options) {
    const group = document.createElement("optgroup");
    group.label = caption;
    for (const [code, caption] of options) group.append(new Option(caption, code));
    return group;
  }
  select.replaceChildren(
    new Option("キーを選択", ""),
    optionGroup("Shift で入力する文字", shifted),
    optionGroup("キー", codes),
  );
  select.add(new Option("HID コードを直接入力", "raw"));
  select.value = codes.has(base) ? choiceFor(base, value >>> 24) : value ? "raw" : "";
  const raw = control("input", `${id}-raw`);
  raw.pattern = "0[xX][0-9a-fA-F]{1,8}|[0-9]{1,10}";
  raw.value = value ? `0x${value.toString(16)}` : "";
  const rawWrap = document.createElement("div");
  const validateRaw = () => raw.setCustomValidity(Number(raw.value) > 0xffffffff ? "32 ビットの HID コードを入力してください。" : "");
  raw.addEventListener("input", validateRaw);
  rawWrap.append(label(raw.id, "HID コード"), raw);

  const modifiers = document.createElement("fieldset");
  modifiers.className = "binding-modifiers";
  const legend = document.createElement("legend");
  legend.textContent = "修飾キー";
  modifiers.append(legend);
  const modifierInputs = new Map();
  for (const [valueBit, caption] of modifierOptions) {
    const item = document.createElement("label");
    const checkbox = document.createElement("input");
    Object.assign(checkbox, { type: "checkbox", value: valueBit, checked: Boolean((value >>> 24) & valueBit) });
    modifierInputs.set(valueBit, checkbox);
    item.append(checkbox, caption);
    modifiers.append(item);
  }

  function update() {
    const isRaw = select.value === "raw";
    rawWrap.hidden = raw.disabled = !isRaw;
    modifiers.hidden = isRaw;
    validateRaw();
  }

  const modifierValue = () => [...modifierInputs.entries()]
    .reduce((mask, [bit, input]) => input.checked ? mask | bit : mask, 0);
  let previousChoice = select.value;
  select.addEventListener("change", () => {
    if (shifted.has(Number(select.value))) {
      if (!(modifierValue() & shiftMask)) modifierInputs.get(leftShift).checked = true;
    } else if (codes.has(Number(select.value)) && shifted.has(Number(previousChoice))) {
      for (const [bit, input] of modifierInputs) {
        if (bit & shiftMask) input.checked = false;
      }
    }
    previousChoice = select.value;
    update();
  });
  modifiers.addEventListener("change", () => {
    if (!select.value || select.value === "raw") return;
    select.value = choiceFor(Number(select.value) & 0xffffff, modifierValue());
    previousChoice = select.value;
  });
  group.append(label(id, name), select, rawWrap, modifiers);
  update();
  return () => {
    if (select.value === "raw") return Number(raw.value) >>> 0;
    const selectedBase = Number(select.value) & 0xffffff;
    const code = selectedBase === base ? value & 0xffffff : selectedBase;
    return ((modifierValue() << 24) | code) >>> 0;
  };
}
