import { bindingEditor } from "./binding-editor.js";
import { comboGlobalFields, sameCombo } from "./combo-rpc.js";
import { renderKeyboard } from "./keyboard.js";
import { bindingLabel } from "./keycodes.js";
import { macroView } from "./macros.js";

const element = (id) => document.getElementById(id);
const page = element("combos");
const list = element("combo-list");
const status = element("combo-status");
const retry = element("combo-retry");
const add = element("combo-add");
const reload = element("combo-reload");
const discard = element("combo-discard");
const save = element("combo-save");
const globals = element("combo-globals");
const modal = element("combo-editor");
const form = element("combo-editor-form");
const board = element("combo-keyboard");
const previewLayer = element("combo-preview-layer");
const layerOptions = element("combo-layers");
const editorError = element("combo-editor-error");
const maxPositions = 16;

function displayOptions() {
  return { layout: element("character-layout").value, resolveShift: element("resolve-shift").checked };
}

function readGlobals() {
  return {
    timeout: globals.elements.timeout.valueAsNumber,
    priorIdle: globals.elements.priorIdle.valueAsNumber,
    slowRelease: globals.elements.slowRelease.checked,
  };
}

// The macro and combo page: runtime macros and runtime combos, saved together.
export function comboView({ working, busy, feedback, onSaved }) {
  let device;
  let attempted = false;
  let keymap;
  let original;
  let draft = new Map();
  let editing;
  let selected;
  let readBinding;
  const macros = macroView({ keymap: () => keymap, busy, onChange: () => render() });

  function openSlot() {
    for (let index = 0; index < original.maxSlots; index++) {
      if (!draft.has(index)) return index;
    }
  }

  const unsaved = () => combosUnsaved() || macros.unsaved();

  function combosUnsaved() {
    if (!original) return false;
    const settings = readGlobals();
    return draft.size !== original.combos.length
      || original.combos.some((combo) => !sameCombo(combo, draft.get(combo.index)))
      || comboGlobalFields.some((key) => original.globals[key] !== settings[key]);
  }

  function updateControls() {
    const pending = unsaved();
    if (original) {
      element("combo-count").textContent = `${draft.size} / ${original.maxSlots} 件${pending ? " · 未保存の変更あり" : ""}`;
      add.disabled = busy() || openSlot() === undefined || !keymap.behaviors.size || keymap.layout.keys.length < 2;
    }
    reload.disabled = retry.disabled = busy();
    save.disabled = discard.disabled = busy() || !pending;
    for (const input of globals.elements) input.disabled = busy();
    for (const button of list.querySelectorAll("button")) button.disabled = busy();
    macros.updateControls();
  }

  function describeBinding(binding) {
    return bindingLabel(binding, keymap.behaviors.get(binding?.behaviorId), keymap.layers, displayOptions());
  }

  function layerCaption(id) {
    return keymap.layers.find((layer) => layer.id === id)?.name ?? `レイヤー ${id}`;
  }

  function layerIds(mask) {
    return Array.from({ length: 32 }, (_, id) => id).filter((id) => mask & (1 << id));
  }

  function captionForPositions(positions, layer) {
    return positions.map((position) => {
      const binding = layer?.bindings[position];
      return binding?.behaviorId >= 0 ? describeBinding(binding).primary : `キー ${position + 1}`;
    }).join(" + ");
  }

  function render() {
    element("combo-content").hidden = !keymap;
    element("combo-section").hidden = !original;
    list.replaceChildren();
    if (!keymap) return;
    macros.render();
    if (!original) {
      updateControls();
      return;
    }
    element("combo-empty").hidden = Boolean(draft.size);
    for (const combo of [...draft.values()].sort((a, b) => a.index - b.index)) {
      const row = document.createElement("li");
      const edit = Object.assign(document.createElement("button"), { type: "button", className: "combo-entry secondary" });
      edit.dataset.slot = combo.index;
      const name = combo.name || `コンボ ${combo.index + 1}`;
      const title = document.createElement("strong");
      title.textContent = name;
      const summary = document.createElement("span");
      const ids = layerIds(combo.layerMask);
      const scope = combo.layerMask ? ids.map(layerCaption).join("、") : "全レイヤー";
      const preview = keymap.layers.find(({ id }) => ids.includes(id)) ?? keymap.layers[0];
      const { primary, secondary } = describeBinding(combo.binding);
      summary.textContent = !combo.positions.length ? "保存形式が異なるため、内容を読み取れません。編集して設定し直すか、削除してください。"
        : combo.binding.behaviorId < 0 ? "割り当てた動作がファームウェアにありません。編集して動作を選び直すか、削除してください。" : `${captionForPositions(combo.positions, preview)} → ${primary}${secondary ? ` / ${secondary}` : ""} · ${scope}${combo.enabled ? "" : " · 無効"}`;
      edit.append(title, summary);
      edit.addEventListener("click", () => openEditor(combo));
      row.append(edit);
      // Factory defaults can be disabled in the editor and retain their slot.
      if (combo.source !== 1 && combo.source !== 2) {
        const remove = Object.assign(document.createElement("button"), { type: "button", className: "text-button", textContent: "削除" });
        remove.setAttribute("aria-label", `${name}を削除`);
        remove.addEventListener("click", () => {
          if (!window.confirm(`「${name}」を削除しますか？`)) return;
          draft.delete(combo.index);
          render();
          (add.disabled ? list.querySelector("button") : add)?.focus();
        });
        row.append(remove);
      }
      list.append(row);
    }
    updateControls();
  }

  function setDraft(data, macroData) {
    draft = new Map((data?.combos ?? []).map((combo) => [combo.index, combo]));
    if (data) {
      globals.elements.timeout.value = data.globals.timeout;
      globals.elements.priorIdle.value = data.globals.priorIdle;
      globals.elements.slowRelease.checked = data.globals.slowRelease;
    }
    macros.set(macroData);
    render();
  }

  // Takes over what changed on the device where the draft had no change from `before`.
  function rebaseDraft(before) {
    for (let index = 0; index < original.maxSlots; index++) {
      const find = ({ combos }) => combos.find((combo) => combo.index === index);
      if (!sameCombo(draft.get(index), find(before))) continue;
      if (find(original)) draft.set(index, find(original));
      else draft.delete(index);
    }
    const settings = readGlobals();
    for (const key of comboGlobalFields) {
      if (settings[key] !== before.globals[key]) continue;
      const input = globals.elements[key];
      if (input.type === "checkbox") input.checked = original.globals[key];
      else input.value = original.globals[key];
    }
  }

  const supported = () => device?.supportsCombos || device?.supportsMacros;

  async function load() {
    if (!supported() || busy()) return;
    attempted = true;
    const current = device;
    await working(async () => {
      feedback("combo-status", "マクロとコンボを読み込んでいます。");
      retry.hidden = true;
      try {
        const updated = current.supportsCombos ? await current.readCombos() : undefined;
        const macroData = current.supportsMacros ? await current.readMacros() : undefined;
        const editor = await current.keymapEditor();
        if (device !== current) return;
        keymap = editor;
        original = updated;
        setDraft(original, macroData);
        feedback("combo-status");
      } catch (error) {
        if (device !== current) return;
        feedback("combo-status", "マクロとコンボを読み込めませんでした。");
        retry.hidden = Boolean(keymap);
        throw error;
      }
    });
  }

  function updatePositions() {
    for (const button of board.children) {
      button.setAttribute("aria-pressed", String(selected.has(Number(button.dataset.position))));
    }
    const positions = [...selected].sort((a, b) => a - b).map((position) => position + 1);
    element("combo-positions").textContent = positions.length ? `選択中のキー位置 ${positions.join("、")}` : "キーが選択されていません。";
  }

  function renderBoard() {
    const layer = keymap.layers.find(({ id }) => id === Number(previewLayer.value));
    renderKeyboard(board, keymap.layout.keys, (position) => ({
      ...describeBinding(layer?.bindings[position]),
      onClick: () => {
        if (selected.has(position)) selected.delete(position);
        else if (selected.size < maxPositions) selected.add(position);
        else {
          editorError.hidden = false;
          editorError.textContent = "選択できるキーは 16 個までです。";
          return;
        }
        editorError.hidden = true;
        updatePositions();
      },
    }));
    updatePositions();
  }

  function openEditor(combo) {
    editing = combo;
    selected = new Set(combo.positions);
    element("combo-editor-title").textContent = draft.has(combo.index) ? "コンボを編集" : "コンボを追加";
    form.elements.comboName.value = combo.name || `コンボ ${combo.index + 1}`;
    form.elements.enabled.checked = combo.enabled;
    form.elements.timeout.value = combo.timeout;
    form.elements.priorIdle.value = combo.priorIdle;
    form.elements.slowRelease.value = combo.slowRelease;
    element("combo-advanced").open = Boolean(combo.timeout || combo.priorIdle || combo.slowRelease);
    editorError.hidden = true;
    const ids = layerIds(combo.layerMask);
    previewLayer.replaceChildren(...keymap.layers.map(({ name, id }) => new Option(name, id)));
    previewLayer.value = keymap.layers.find(({ id }) => ids.includes(id))?.id ?? keymap.layers[0]?.id;
    const choices = new Set([...keymap.layers.map(({ id }) => id).filter((id) => id < 32), ...ids]);
    layerOptions.replaceChildren(...[...choices].map((id) => {
      const label = document.createElement("label");
      label.className = "layer-option";
      const input = Object.assign(document.createElement("input"), { type: "checkbox", value: id, checked: ids.includes(id) });
      label.append(input, layerCaption(id));
      return label;
    }));
    readBinding = bindingEditor(element("combo-behavior"), element("combo-binding-parameters"), keymap.layers, {
      behaviors: keymap.behaviors, layout: displayOptions().layout,
    }, combo.binding);
    renderBoard();
    modal.showModal();
  }

  add.addEventListener("click", () => {
    const index = openSlot();
    if (index === undefined || busy()) return;
    const keyPress = [...keymap.behaviors.values()].find(({ name }) => name === "Key Press");
    openEditor({
      index, name: "", positions: [0, 1],
      binding: { behaviorId: keyPress?.id ?? -1, param1: 0x70004, param2: 0 },
      layerMask: 0, enabled: true, timeout: 0, priorIdle: 0, slowRelease: 0, source: 3,
    });
  });
  previewLayer.addEventListener("change", renderBoard);
  for (const editor of [form, globals]) {
    editor.addEventListener("invalid", (event) => {
      const details = event.target.closest("details");
      if (details) details.open = true;
    }, true);
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = form.elements.comboName.value.trim();
    const positions = [...selected].sort((a, b) => a - b);
    const binding = readBinding();
    const error = !name || new TextEncoder().encode(name).length > 63 ? "名前は UTF-8 で 1〜63 バイトにしてください。"
      : positions.length < 2 || positions.length > maxPositions ? "発動するキーを 2〜16 個選んでください。"
      : binding.behaviorId <= 0 ? "発動時の動作を選んでください。" : "";
    if (error) {
      editorError.textContent = error;
      editorError.hidden = false;
      return;
    }
    const layerMask = [...layerOptions.querySelectorAll("input:checked")]
      .reduce((mask, input) => mask | (1 << Number(input.value)), 0) >>> 0;
    draft.set(editing.index, {
      ...editing, name, positions, binding, layerMask, enabled: form.elements.enabled.checked,
      timeout: form.elements.timeout.valueAsNumber, priorIdle: form.elements.priorIdle.valueAsNumber,
      slowRelease: Number(form.elements.slowRelease.value),
    });
    modal.close();
    render();
    list.querySelector(`[data-slot="${editing.index}"]`)?.focus();
  });
  element("combo-cancel").addEventListener("click", () => modal.close());
  globals.addEventListener("input", updateControls);
  globals.addEventListener("submit", (event) => { event.preventDefault(); });
  discard.addEventListener("click", () => setDraft(original, macros.original()));
  for (const button of [reload, retry]) {
    button.addEventListener("click", () => {
      if (!unsaved() || window.confirm("マクロとコンボの下書きを破棄して読み直しますか？")) void load();
    });
  }
  save.addEventListener("click", () => {
    if (busy() || !unsaved() || (original && !globals.reportValidity()) || !macros.validate()) return;
    const current = device;
    const saveCombos = combosUnsaved();
    const saveMacros = macros.unsaved();
    const changes = { globals: readGlobals(), combos: [...draft.values()] };
    const macroDraft = macros.draft();
    void working(async () => {
      if (saveCombos) {
        const before = original;
        try {
          original = await current.saveCombos(before, changes, () => window.confirm(
            "機器に、別の画面で保存していない変更が残っています。破棄してから保存しますか？ すべてのコンボとコンボの共通設定が、保存済みの内容に戻ります。",
          ));
        } catch (error) {
          // Some combos may be stored already. Keep the draft of the others.
          if (device === current && error.stored) {
            original = error.stored;
            rebaseDraft(before);
            render();
          }
          throw error;
        }
        if (device !== current) return;
        // Keep the macro draft if only the combo part was written.
        draft = new Map(original.combos.map((combo) => [combo.index, combo]));
        render();
      }
      let savedMacros = macros.original();
      if (saveMacros) {
        try {
          savedMacros = await current.saveMacros(savedMacros, macroDraft, () => window.confirm(
            "機器に、別の画面で保存していない変更が残っています。破棄してから保存しますか？ すべてのマクロとマクロの共通設定が、保存済みの内容に戻ります。",
          ));
        } catch (error) {
          // Some macros may be stored already. Keep the draft of the others.
          if (device === current && error.stored) {
            macros.rebase(error.stored);
            render();
          }
          throw error;
        }
      }
      if (device !== current) return;
      setDraft(original, savedMacros);
      // Combos pick macros by name, so refresh the choices.
      if (saveMacros) {
        const editor = await current.keymapEditor().catch(() => keymap);
        if (device !== current) return;
        keymap = editor;
        render();
      }
      onSaved?.();
      feedback("notice", "マクロとコンボを保存しました。");
    }, save);
  });

  return {
    // Behavior metadata changed on the device; reload it on the next visit unless a draft is open.
    markStale() {
      if (!unsaved()) attempted = false;
    },
    setDevice(next) {
      if (device === next) return;
      device = next;
      attempted = false;
      original = keymap = undefined;
      draft.clear();
      macros.set(undefined);
      modal.close();
      macros.close();
      render();
      retry.hidden = true;
      status.hidden = false;
      status.textContent = !next ? "接続すると、機器のマクロとコンボを表示します。"
        : next.supportsCombos || next.supportsMacros ? "マクロとコンボを読み込んでいます。"
          : "マクロとコンボの編集には対応ファームウェアが必要です。";
    },
    setLayers(layers) {
      if (!keymap) return;
      keymap.layers = layers;
      render();
    },
    update() {
      updateControls();
      if (!page.hidden && supported() && !attempted && !busy()) void load();
    },
  };
}
