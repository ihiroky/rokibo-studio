// Runtime macros served by cormoran's zmk-feature-runtime-macro module, shown on
// the macro and combo page next to the combos.
import { bindingEditor } from "./binding-editor.js";
import { countActions, encodedMacroSize, maxActions, sameMacro, usedPoolBytes } from "./macro-rpc.js";
import { bindingLabel, keycodeLabel } from "./keycodes.js";
import { displayOptions, element, labeled, nextId, numberInput } from "./fields.js";

const macroEditor = element("macro-editor");
const macroForm = element("macro-editor-form");
const macroSteps = element("macro-steps");
const macroError = element("macro-editor-error");
const macroAdd = element("macro-add");
const tapMs = element("macro-tap-ms");
const stepLabels = { tap: "タップ", press: "押す", release: "離す", delay: "待つ", keys: "文字入力" };

function entryButton(title, detail, onClick, slot) {
  const row = document.createElement("li");
  const button = Object.assign(document.createElement("button"), { type: "button", className: "combo-entry secondary" });
  button.dataset.slot = slot;
  const heading = document.createElement("strong");
  heading.textContent = title;
  const text = document.createElement("span");
  text.textContent = detail;
  button.append(heading, text);
  button.addEventListener("click", onClick);
  row.append(button);
  return row;
}

// `keymap()` returns the keymap editor data; `onChange` runs after the draft changes.
export function macroView({ keymap, busy, onChange }) {
  let originalMacros;
  let draftMacros = [];

  const originalOf = (slot) => originalMacros.macros.find((macro) => macro.slot === slot);
  const describe = (binding) => {
    const { primary, secondary } = bindingLabel(binding, keymap().behaviors.get(binding.behaviorId), keymap().layers, displayOptions());
    return secondary ? `${primary}（${secondary}）` : primary;
  };
  // Runtime hold-tap, mod-morph and tap-dance definitions are not offered as macro steps.
  const selectableBehaviors = () => new Map([...keymap().behaviors].filter(([, behavior]) => !behavior.runtime));

  function bindingField(caption, binding) {
    const wrap = document.createElement("div");
    wrap.className = "behavior-binding";
    const select = Object.assign(document.createElement("select"), { id: nextId("behavior"), required: true });
    const parameters = document.createElement("div");
    wrap.append(labeled(caption, select), parameters);
    const read = bindingEditor(select, parameters, keymap().layers, {
      behaviors: selectableBehaviors(), layout: displayOptions().layout,
    }, binding);
    return { element: wrap, read };
  }

  function stepSummary(step) {
    if (step.type === "delay") return `${step.ms} ms 待つ`;
    if (step.type === "keys") {
      const options = { ...displayOptions(), resolveShift: true };
      const keys = step.packed.map((byte) => {
        const label = keycodeLabel(0x70000 | (byte & 0x7f) | (byte & 0x80 ? 0x02000000 : 0), options);
        // Letters without Shift type lowercase.
        return byte < 0x80 && (byte & 0x7f) >= 4 && (byte & 0x7f) <= 29 ? label.toLowerCase() : label;
      });
      return `文字入力 ${keys.join(" ")}`;
    }
    return `${describe(step.binding)}を${stepLabels[step.type]}`;
  }

  function renderMacros() {
    const list = element("macro-list");
    list.replaceChildren();
    element("macro-empty").hidden = Boolean(draftMacros.length);
    for (const macro of draftMacros) {
      const pending = !sameMacro(originalOf(macro.slot), macro);
      const steps = macro.steps.length ? macro.steps.map(stepSummary).join("、") : "手順なし";
      const row = entryButton(macro.name, `スロット ${macro.slot} · ${steps}${pending ? " · 未保存" : ""}`, () => openMacro(macro), macro.slot);
      const remove = Object.assign(document.createElement("button"), { type: "button", className: "text-button", textContent: "削除" });
      remove.setAttribute("aria-label", `${macro.name}を削除`);
      remove.addEventListener("click", () => {
        if (!window.confirm(`「${macro.name}」を削除しますか？ このマクロを割り当てたキーは動作しなくなります。`)) return;
        draftMacros = draftMacros.filter((item) => item !== macro);
        onChange();
        macroAdd.focus();
      });
      row.append(remove);
      list.append(row);
    }
  }

  let macroDraft;
  let stepReaders = [];

  function defaultBinding() {
    const keyPress = originalMacros.keyPressBehaviorId;
    return { behaviorId: keymap().behaviors.has(keyPress) ? keyPress : -1, param1: 0x70004, param2: 0 };
  }

  function collectSteps() {
    macroDraft.steps = stepReaders.map((read) => read());
  }

  function updateMacroSize() {
    const size = encodedMacroSize(macroDraft.steps);
    element("macro-size").textContent = `${countActions(macroDraft.steps)} / ${maxActions} 手順 · ${size} / ${originalMacros.maxBytes} バイト`;
  }

  function renderSteps(focusIndex) {
    macroSteps.replaceChildren();
    stepReaders = macroDraft.steps.map((step, index) => {
      const item = document.createElement("li");
      item.className = "macro-step";
      const type = Object.assign(document.createElement("select"), { id: nextId("step-type") });
      for (const [value, caption] of Object.entries(stepLabels)) {
        if (value !== "keys" || step.type === "keys") type.add(new Option(caption, value));
      }
      type.value = step.type;
      const body = document.createElement("div");
      body.className = "macro-step-body";
      let readBody;
      if (step.type === "delay") {
        const ms = numberInput(step.ms, 0, 100000);
        body.append(labeled("待ち時間（ms）", ms));
        readBody = () => ({ type: "delay", ms: ms.valueAsNumber });
      } else if (step.type === "keys") {
        body.append(Object.assign(document.createElement("p"), { className: "hint", textContent: `${stepSummary(step)}（DYA Studio で作成した手順です。そのまま保持します）` }));
        readBody = () => step;
      } else {
        const field = bindingField("キー動作", step.binding);
        body.append(field.element);
        readBody = () => ({ type: type.value, binding: field.read() });
      }
      type.addEventListener("change", () => {
        collectSteps();
        const previous = macroDraft.steps[index];
        macroDraft.steps[index] = type.value === "delay" ? { type: "delay", ms: originalMacros.tapMs || 30 }
          : { type: type.value, binding: previous.binding ?? defaultBinding() };
        renderSteps(index);
      });
      const controls = document.createElement("div");
      controls.className = "macro-step-controls";
      const actions = [
        ["上へ", index > 0, () => [index - 1, index]],
        ["下へ", index < macroDraft.steps.length - 1, () => [index, index + 1]],
      ];
      for (const [caption, enabled, swap] of actions) {
        const button = Object.assign(document.createElement("button"), { type: "button", className: "text-button", textContent: caption, disabled: !enabled });
        button.setAttribute("aria-label", `手順 ${index + 1} を${caption}移動`);
        button.addEventListener("click", () => {
          collectSteps();
          const [a, b] = swap();
          [macroDraft.steps[a], macroDraft.steps[b]] = [macroDraft.steps[b], macroDraft.steps[a]];
          renderSteps(a === index ? b : a);
        });
        controls.append(button);
      }
      const remove = Object.assign(document.createElement("button"), { type: "button", className: "text-button", textContent: "削除" });
      remove.setAttribute("aria-label", `手順 ${index + 1} を削除`);
      remove.addEventListener("click", () => {
        collectSteps();
        macroDraft.steps.splice(index, 1);
        renderSteps(Math.min(index, macroDraft.steps.length - 1));
      });
      controls.append(remove);
      item.append(labeled(`手順 ${index + 1}`, type), body, controls);
      macroSteps.append(item);
      return readBody;
    });
    updateMacroSize();
    element("macro-step-add").disabled = countActions(macroDraft.steps) >= maxActions;
    if (focusIndex !== undefined) macroSteps.children[focusIndex]?.querySelector("select")?.focus();
  }

  function openMacro(macro) {
    if (busy()) return;
    macroDraft = structuredClone(macro);
    element("macro-editor-title").textContent = draftMacros.some(({ slot }) => slot === macro.slot) ? "マクロを編集" : "マクロを追加";
    macroForm.elements.macroName.value = macro.name;
    element("macro-slot").textContent = originalOf(macro.slot)
      ? `スロット ${macro.slot} に保存されています。`
      : `スロット ${macro.slot} に保存します。保存すると、キーマップとコンボの「Runtime Macro」で選べるようになります。`;
    macroError.hidden = true;
    renderSteps();
    macroEditor.showModal();
  }

  element("macro-step-add").addEventListener("click", () => {
    collectSteps();
    macroDraft.steps.push({ type: "tap", binding: defaultBinding() });
    renderSteps(macroDraft.steps.length - 1);
  });
  macroSteps.addEventListener("input", () => {
    collectSteps();
    updateMacroSize();
  });
  macroForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!macroForm.reportValidity()) return;
    collectSteps();
    const name = macroForm.elements.macroName.value.trim();
    const bytes = new TextEncoder().encode(name).length;
    const error = !bytes || bytes > originalMacros.maxNameLength ? `名前は UTF-8 で 1〜${originalMacros.maxNameLength} バイトにしてください。`
      : draftMacros.some((macro) => macro.slot !== macroDraft.slot && macro.name === name) ? "同じ名前のマクロがあります。"
      : macroDraft.steps.some((step) => step.binding && step.binding.behaviorId < 0) ? "手順のキー動作を選んでください。"
      : countActions(macroDraft.steps) > maxActions || encodedMacroSize(macroDraft.steps) > originalMacros.maxBytes ? "手順が多すぎます。手順を減らしてください。"
      : usedPoolBytes([...draftMacros.filter(({ slot }) => slot !== macroDraft.slot), { ...macroDraft, name }]) > originalMacros.poolBytes ? "マクロ全体の容量が足りません。手順かほかのマクロを減らしてください。" : "";
    if (error) {
      macroError.textContent = error;
      macroError.hidden = false;
      return;
    }
    const next = { ...macroDraft, name };
    const index = draftMacros.findIndex(({ slot }) => slot === next.slot);
    if (index >= 0) draftMacros[index] = next;
    else draftMacros.push(next);
    macroEditor.close();
    onChange();
    element("macro-list").querySelector(`[data-slot="${next.slot}"]`)?.focus();
  });
  element("macro-editor-cancel").addEventListener("click", () => macroEditor.close());

  // Prefers a slot that no key can refer to because a macro was there until now.
  function openSlot() {
    const slots = Array.from({ length: originalMacros.maxEntries }, (_, slot) => slot);
    const free = slots.filter((slot) => !draftMacros.some((macro) => macro.slot === slot));
    return free.find((slot) => !originalOf(slot)) ?? free[0];
  }

  macroAdd.addEventListener("click", () => {
    const slot = openSlot();
    if (slot === undefined || busy()) return;
    let number = draftMacros.length + 1;
    while (draftMacros.some(({ name }) => name === `macro${number}`)) number++;
    openMacro({ slot, name: `macro${number}`, steps: [{ type: "tap", binding: defaultBinding() }] });
  });
  tapMs.addEventListener("input", onChange);

  return {
    set(macros) {
      originalMacros = macros;
      draftMacros = structuredClone(macros?.macros ?? []);
      if (macros) tapMs.value = macros.tapMs;
    },
    // Takes over what changed on the device where the draft had no change.
    rebase(stored) {
      const before = originalMacros;
      const merged = stored.revisions.map((_, index) => {
        const find = (macros) => macros.find(({ slot }) => slot === index);
        return sameMacro(find(draftMacros), find(before.macros)) ? find(stored.macros) : find(draftMacros);
      });
      draftMacros = structuredClone(merged.filter(Boolean));
      if (Number(tapMs.value) === before.tapMs) tapMs.value = stored.tapMs;
      originalMacros = stored;
    },
    unsaved() {
      if (!originalMacros) return false;
      return Number(tapMs.value) !== originalMacros.tapMs || draftMacros.length !== originalMacros.macros.length
        || draftMacros.some((macro) => !sameMacro(originalOf(macro.slot), macro));
    },
    validate: () => !originalMacros || tapMs.reportValidity(),
    original: () => originalMacros,
    draft: () => ({ tapMs: Number(tapMs.value), macros: draftMacros }),
    render() {
      element("macro-section").hidden = !originalMacros;
      if (originalMacros) renderMacros();
    },
    updateControls() {
      tapMs.disabled = busy();
      for (const button of element("macro-list").querySelectorAll("button")) button.disabled = busy();
      if (!originalMacros) return;
      macroAdd.disabled = busy() || draftMacros.length >= originalMacros.maxEntries;
      element("macro-count").textContent = `${draftMacros.length} / ${originalMacros.maxEntries} 件`;
    },
    close() { macroEditor.close(); },
  };
}
