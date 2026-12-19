// Runtime macros served by cormoran's zmk-feature-runtime-macro module, shown on
// the macro and combo page next to the combos.
import { bindingEditor } from "./binding-editor.js";
import { encodedMacroSize, maxSteps, sameSteps } from "./macro-rpc.js";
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
  let nextMacroId = -1;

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
      const previous = originalMacros.macros.find(({ slot }) => slot === macro.id);
      const pending = !previous || previous.name !== macro.name || !sameSteps(previous.steps, macro.steps);
      const slot = previous ? `スロット ${previous.slot}` : "保存時にスロットを割り当て";
      const steps = macro.steps.length ? macro.steps.map(stepSummary).join("、") : "手順なし";
      const row = entryButton(macro.name, `${slot} · ${steps}${pending ? " · 未保存" : ""}`, () => openMacro(macro), macro.id);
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
    element("macro-size").textContent = `${macroDraft.steps.length} / ${maxSteps} 手順 · ${size} / ${originalMacros.maxBytes} バイト`;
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
    element("macro-step-add").disabled = macroDraft.steps.length >= maxSteps;
    if (focusIndex !== undefined) macroSteps.children[focusIndex]?.querySelector("select")?.focus();
  }

  function openMacro(macro) {
    if (busy()) return;
    macroDraft = structuredClone(macro);
    element("macro-editor-title").textContent = macro.id >= 0 ? "マクロを編集" : "マクロを追加";
    macroForm.elements.macroName.value = macro.name;
    const previous = originalMacros.macros.find(({ slot }) => slot === macro.id);
    element("macro-slot").textContent = previous
      ? `キーマップでは「Runtime Macro」のスロット ${previous.slot} として割り当てます。名前を変えるとスロット番号が変わる場合があります。`
      : "保存すると空いているスロットを割り当てます。保存後に一覧でスロット番号を確認し、キーマップで「Runtime Macro」に指定してください。";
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
      : draftMacros.some((macro) => macro.id !== macroDraft.id && macro.name === name) ? "同じ名前のマクロがあります。"
      : macroDraft.steps.some((step) => step.binding && step.binding.behaviorId < 0) ? "手順のキー動作を選んでください。"
      : encodedMacroSize(macroDraft.steps) > originalMacros.maxBytes ? "手順が多すぎます。手順を減らしてください。" : "";
    if (error) {
      macroError.textContent = error;
      macroError.hidden = false;
      return;
    }
    const next = { ...macroDraft, name };
    const index = draftMacros.findIndex(({ id }) => id === next.id);
    if (index >= 0) draftMacros[index] = next;
    else draftMacros.push(next);
    macroEditor.close();
    onChange();
    element("macro-list").querySelector(`[data-slot="${next.id}"]`)?.focus();
  });
  element("macro-editor-cancel").addEventListener("click", () => macroEditor.close());

  macroAdd.addEventListener("click", () => {
    if (busy()) return;
    let number = draftMacros.length + 1;
    while (draftMacros.some(({ name }) => name === `macro${number}`)) number++;
    openMacro({ id: nextMacroId--, name: `macro${number}`, steps: [{ type: "tap", binding: defaultBinding() }] });
  });
  tapMs.addEventListener("input", onChange);

  return {
    get loaded() { return Boolean(originalMacros); },
    set(macros) {
      originalMacros = macros;
      draftMacros = (macros?.macros ?? []).map((macro) => ({ ...structuredClone(macro), id: macro.slot }));
      if (macros) tapMs.value = macros.tapMs;
    },
    unsaved() {
      if (!originalMacros) return false;
      return Number(tapMs.value) !== originalMacros.tapMs || draftMacros.length !== originalMacros.macros.length
        || draftMacros.some((macro) => {
          const previous = originalMacros.macros.find(({ slot }) => slot === macro.id);
          return !previous || previous.name !== macro.name || !sameSteps(previous.steps, macro.steps);
        });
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
