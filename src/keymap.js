import { renderKeyboard } from "./keyboard.js";
import { bindingEditor } from "./binding-editor.js";
import { bindingLabel } from "./keycodes.js";
import { sameBinding } from "./device.js";

const element = (id) => document.getElementById(id);
const keyboard = element("keyboard");
const page = element("keymap");
const layerPicker = element("keymap-layers");
const status = element("keymap-status");
const modal = element("key-editor");
const form = element("key-editor-form");
const mode = element("character-layout");
const resolve = element("resolve-shift");
const reload = element("keymap-reload");
const discard = element("keymap-discard");
const save = element("keymap-save");
const retry = element("keymap-retry");
const rename = element("rename-layer");
const layerEditor = element("layer-editor");
const layerName = element("layer-name");
export function keymapView({ working, busy, feedback, onLayersRead }) {
  let device;
  let data;
  let attempted = false;
  let activeLayer;
  let editing;
  let readEditor;
  const changes = new Map();
  const renames = new Map();

  try {
    mode.value = localStorage.getItem("keymap.characterLayout") === "us" ? "us" : "jis";
    resolve.checked = localStorage.getItem("keymap.resolveShift") === "true";
  } catch { /* The display settings still work for this session. */ }

  function updateControls() {
    for (const key of keyboard.children) key.disabled = busy();
    const count = changes.size + renames.size;
    reload.disabled = busy() || count > 0;
    retry.disabled = busy();
    rename.disabled = busy();
    discard.disabled = save.disabled = busy() || !count;
    element("keymap-count").textContent = count ? `未保存 ${count} 件` : "";
  }

  function currentOptions() {
    return { layout: mode.value, resolveShift: resolve.checked };
  }

  function renderBoard() {
    const layer = data?.layers.find(({ id }) => id === activeLayer);
    if (!layer) {
      keyboard.replaceChildren();
      return;
    }

    const layers = displayLayers();
    const options = currentOptions();
    renderKeyboard(keyboard, data.layout.keys, (position) => {
      const original = layer.bindings[position];
      if (!original) return;
      const draft = changes.get(`${layer.id}:${position}`);
      const binding = draft?.binding ?? original;
      return {
        ...bindingLabel(binding, data.behaviors.get(binding.behaviorId), layers, options),
        modified: Boolean(draft),
        onClick: () => openEditor(layer, position, binding, original),
      };
    });
    updateControls();
  }

  function render() {
    element("keymap-content").hidden = !data;
    if (!data) return;
    status.hidden = retry.hidden = true;
    if (!data.layers.some(({ id }) => id === activeLayer)) activeLayer = data.layers[0]?.id;
    layerPicker.replaceChildren();
    rename.hidden = !data.maxLayerNameLength || !data.layers.length;
    for (const layer of displayLayers()) {
      const label = document.createElement("label");
      label.className = "layer-option";
      const radio = document.createElement("input");
      Object.assign(radio, { type: "radio", value: layer.id, name: "keymap-layer", checked: activeLayer === layer.id });
      radio.addEventListener("change", () => {
        activeLayer = layer.id;
        renderBoard();
      });
      label.append(radio, layer.name);
      layerPicker.append(label);
    }
    element("physical-layout").textContent = data.layout.name || "物理レイアウト";
    renderBoard();
  }

  function displayLayers() {
    return data.layers.map((layer) => ({ ...layer, name: renames.get(layer.id)?.name ?? layer.name }));
  }

  async function load() {
    if (!device || busy()) return;
    attempted = true;
    const current = device;
    await working(async () => {
      status.hidden = false;
      status.textContent = "キーマップを読み込んでいます。";
      retry.hidden = true;
      try {
        const updated = await current.keymapEditor();
        if (device !== current) return;
        data = updated;
        onLayersRead(data.layers);
        render();
      } catch (error) {
        if (device !== current) return;
        status.textContent = "キーマップを読み込めませんでした。";
        retry.hidden = false;
        throw error;
      }
    });
  }

  function openEditor(layer, position, binding, original) {
    if (busy()) return;
    editing = { layerId: layer.id, position, original };
    element("key-editor-title").textContent = `${renames.get(layer.id)?.name ?? layer.name} · キー ${position + 1}`;
    readEditor = bindingEditor(element("binding-behavior"), element("binding-parameters"), displayLayers(), {
      behaviors: data.behaviors, layout: mode.value,
    }, binding);
    modal.showModal();
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!editing || !form.reportValidity()) return;
    const binding = readEditor();
    const { layerId, position, original } = editing;
    const id = `${layerId}:${position}`;
    if (sameBinding(binding, original)) changes.delete(id);
    else changes.set(id, { layerId, position, original, binding });
    modal.close();
    renderBoard();
    keyboard.querySelector(`[data-position="${position}"]`)?.focus();
  });
  element("key-editor-cancel").addEventListener("click", () => modal.close());
  modal.addEventListener("close", () => { editing = undefined; });
  rename.addEventListener("click", () => {
    layerName.value = displayLayers().find(({ id }) => id === activeLayer).name;
    layerName.setCustomValidity("");
    layerEditor.showModal();
    layerName.select();
  });
  layerName.addEventListener("input", () => layerName.setCustomValidity(""));
  element("layer-editor-cancel").addEventListener("click", () => layerEditor.close());
  element("layer-editor-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const name = layerName.value.trim();
    const length = new TextEncoder().encode(name).length;
    const maximum = data.maxLayerNameLength - 1;
    if (!length || length > maximum) {
      layerName.setCustomValidity(`レイヤー名は UTF-8 で 1〜${maximum} バイトで入力してください。`);
      layerName.reportValidity();
      return;
    }
    const original = data.layers.find(({ id }) => id === activeLayer).name;
    if (original === name) renames.delete(activeLayer);
    else renames.set(activeLayer, { layerId: activeLayer, original, name });
    layerEditor.close();
    render();
  });

  for (const input of [mode, resolve]) {
    input.addEventListener("change", () => {
      try {
        localStorage.setItem("keymap.characterLayout", mode.value);
        localStorage.setItem("keymap.resolveShift", String(resolve.checked));
      } catch { /* The display settings still work for this session. */ }
      renderBoard();
    });
  }

  for (const button of [reload, retry]) button.addEventListener("click", () => void load());
  discard.addEventListener("click", () => {
    changes.clear();
    renames.clear();
    render();
  });
  save.addEventListener("click", () => {
    if (!data || !device || busy() || !(changes.size || renames.size)) return;
    const current = device;
    const draft = [...changes.values()];
    const names = [...renames.values()];
    void working(async () => {
      const layers = await current.saveKeymap(draft, names);
      if (device !== current) return;
      for (const change of draft) {
        const actual = layers.find(({ id }) => id === change.layerId)?.bindings[change.position];
        if (sameBinding(change.binding, actual)) changes.delete(`${change.layerId}:${change.position}`);
      }
      for (const { layerId, name } of names) {
        if (layers.find(({ id }) => id === layerId)?.name === name) renames.delete(layerId);
      }
      data.layers = layers;
      onLayersRead(layers);
      render();
      if (changes.size || renames.size) throw new Error("一部の変更を保存後に確認できませんでした。");
      feedback("notice", "キーマップを保存しました。");
    });
  });

  return {
    // Behavior metadata changed on the device; reload it on the next visit.
    markStale() {
      attempted = false;
    },
    setDevice(next) {
      if (device === next) return;
      device = next;
      data = undefined;
      attempted = false;
      activeLayer = undefined;
      changes.clear();
      renames.clear();
      modal.close();
      layerEditor.close();
      status.hidden = false;
      status.textContent = next ? "キーマップを読み込んでいます。" : "USB 接続後にキーマップを読み取ります。";
      retry.hidden = true;
      render();
    },
    update() {
      updateControls();
      if (!page.hidden && device && !attempted && !busy()) void load();
    },
  };
}
