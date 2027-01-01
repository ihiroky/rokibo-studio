import { RokiboDevice } from "./device.js";
import { isUnreachable, sensorFields } from "./sensor-rpc.js";
import { demoBehaviorSettings, demoKeymap } from "./demo-keymap.js";
import { sameBehavior, sameRules } from "./behavior-rpc.js";
import { applyMacros, applyRuntimeBehaviors, usedBehaviorKeys } from "./behavior-catalog.js";
import { keymapView } from "./keymap.js";
import { comboView } from "./combos.js";
import { behaviorView } from "./behaviors.js";
import { connectionView } from "./connection.js";
import { displayView } from "./display.js";
import { touchpadView } from "./touchpad.js";
import { StudioBluetoothPort } from "./bluetooth.js";

const element = (id) => document.getElementById(id);
const form = element("settings");
const connectButton = element("connection-button");
const connectionPicker = element("connection-picker");
const connectionToggle = connectionPicker.querySelector("summary");
const connectionOptions = connectionPicker.querySelectorAll("[data-connect]");
const reloadButton = element("reload");
const saveButton = element("save");
const resetButton = element("reset-settings");
const resetProgress = element("reset-progress");
const cpi = element("cpi");
const cursor = element("cursor-scale");
const scroll = element("scroll-scale");
const sensorInputs = new Map(sensorFields.map((field) => [field, field === "cpi" ? cpi : form.elements[field]]));
const layerOptions = element("layer-options");
const transports = {
  usb: { label: "USB", select: () => navigator.serial?.requestPort() },
  ble: { label: "Bluetooth", select: () => navigator.bluetooth && StudioBluetoothPort.request() },
};
const labels = {
  cpi: "CPI", mouse: "カーソル感度", scrollLayers: "スクロールするレイヤー", scroll: "スクロール倍率",
  report_interval_min_ms: "最小報告間隔", force_awake: "操作中はセンサーを休止させない",
  run_downshift_ms: "休止1に移るまで", rest1_downshift_ms: "休止1から休止2に移るまで",
  rest2_downshift_ms: "休止2から休止3に移るまで",
  rest1_sample_ms: "休止1の読み取り間隔", rest2_sample_ms: "休止2の読み取り間隔", rest3_sample_ms: "休止3の読み取り間隔",
};
const pages = {
  trackball: ["トラックボール", "カーソル移動とスクロールの設定を調整します。"],
  touchpad: ["タッチパッド", "ボールで行うスクロール、ズーム、スワイプの感度と慣性を調整します。"],
  keymap: ["キーマップ", "レイヤーを選び、キーをクリックして割り当てを編集します。"],
  behaviors: ["キー動作", "Hold-Tap、Mod-Morph、Tap Dance の定義を編集します。"],
  combos: ["マクロとコンボ", "キー操作を順に実行するマクロと、複数のキーを同時に押したときの動作を設定します。"],
  display: ["ディスプレイ", "IPS 付きドングルの画面の表示を調整します。"],
  connection: ["その他", "キーボードの入力先と Bluetooth のペアリングの管理と、設定の初期化を行います。"],
};

let device;
let mode;
let snapshot;
let busy = false;
let connectionProgress;
let connectionGeneration = 0;
// Most saves are done sooner, and a brief flash would only distract.
const savingDelay = 300;
const keymap = keymapView({ working, busy: () => busy, feedback, onLayersRead });
const combos = comboView({
  working, busy: () => busy, feedback,
  // Macros and combos decide which key behaviors count as unused.
  onSaved: () => {
    keymap.markStale();
    behaviors.markStale();
  },
});
const behaviors = behaviorView({
  working, busy: () => busy, feedback,
  // Hold-tap parameter types follow their hold and tap behaviors.
  onBehaviorsSaved: () => {
    keymap.markStale();
    combos.markStale();
  },
});
const connection = connectionView({ working, busy: () => busy, feedback });
const display = displayView({ working, busy: () => busy, feedback });
const touchpad = touchpadView({ working, busy: () => busy, feedback });

function navigate(focus = false) {
  const hash = location.hash.slice(1);
  const page = Object.hasOwn(pages, hash) ? hash : "keymap";
  for (const id of Object.keys(pages)) element(id).hidden = page !== id;
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === `#${page}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const [title, description] = pages[page];
  element("page-title").textContent = title;
  element("page-description").textContent = description;
  document.title = `${title} | Rokibo Studio`;
  if (focus) element("page-title").focus();
  keymap.update();
  combos.update();
  behaviors.update();
  connection.loadIfNeeded();
  display.loadIfNeeded();
  touchpad.loadIfNeeded();
}

function feedback(id, message) {
  const target = element(id);
  target.hidden = !message;
  target.textContent = message;
}

function cpiOptions(current) {
  cpi.replaceChildren(new Option("USB 接続後に取得", ""));
  if (current === undefined) return;
  cpi.replaceChildren();
  for (let value = 200; value <= 3200; value += 200) cpi.add(new Option(String(value), value));
  if (![...cpi.options].some((option) => Number(option.value) === current)) {
    cpi.add(new Option(String(current), current));
  }
  cpi.value = current;
}

function render(data) {
  snapshot = data;
  cpiOptions(data?.sensor.get("cpi")?.value);
  for (const [field, input] of sensorInputs) {
    const value = data?.sensor.get(field)?.value;
    if (input.type === "checkbox") input.checked = value ?? false;
    else if (input !== cpi) input.value = value ?? "";
  }
  if (data && !data.sensor.has("cpi")) cpi.replaceChildren(new Option("取得できません", ""));
  const cpiState = element("cpi-state");
  cpiState.hidden = !data || data.sensor.size > 0;
  cpiState.textContent = data?.sensorState?.error ?? "";
  cursor.value = data ? displayedScale(data, "mouse") : "";
  scroll.value = data ? displayedScale(data, "scroll") : "";
  renderLayerOptions();
}

function renderLayerOptions(mask = snapshot?.scrollLayers?.value) {
  const data = snapshot;
  layerOptions.replaceChildren();

  if (!data?.scrollLayers) {
    const hint = document.createElement("p");
    hint.className = "field-state";
    hint.textContent = data ? data.trackballError : "USB 接続後にレイヤーを取得します。";
    layerOptions.append(hint);
  } else {
    for (const layer of data.layers) {
      if (layer.id > 30) continue;
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      label.className = "layer-option";
      checkbox.type = "checkbox";
      checkbox.value = layer.id;
      checkbox.checked = (mask & (1 << layer.id)) !== 0;
      label.append(checkbox, layer.name);
      layerOptions.append(label);
    }
  }
  updateControls();
}

function onLayersRead(layers) {
  combos.setLayers(layers);
  behaviors.setLayers(layers);
  if (!snapshot) return;
  const draft = currentChanges().get("scrollLayers");
  snapshot.layers = layers;
  renderLayerOptions(draft);
}

function displayedScale(data, name) {
  const scale = data.processors.get(name);
  return scale ? (scale.multiplier / scale.divisor).toFixed(2) : "";
}

function currentChanges() {
  const changes = new Map();
  if (!snapshot) return changes;
  for (const [field, { value }] of snapshot.sensor) {
    const input = sensorInputs.get(field);
    if (input.type === "checkbox") {
      if (input.checked !== value) changes.set(field, input.checked);
      continue;
    }
    // An empty field counts as a change so that saving reports it as missing.
    if (input.value === "" || Number(input.value) !== value) changes.set(field, Number(input.value));
  }
  for (const [name, input] of [["mouse", cursor], ["scroll", scroll]]) {
    if (input.value !== "" && Number(input.value) !== Number(displayedScale(snapshot, name))) {
      changes.set(name, Number(input.value));
    }
  }
  if (snapshot.scrollLayers) {
    const options = [...layerOptions.querySelectorAll("input")];
    const shown = options.reduce((mask, item) => mask | (1 << Number(item.value)), 0);
    const selected = options.filter((item) => item.checked)
      .reduce((mask, item) => mask | (1 << Number(item.value)), 0);
    const mask = (snapshot.scrollLayers.value & ~shown) | selected;
    if (mask !== snapshot.scrollLayers.value) changes.set("scrollLayers", mask);
  }
  return changes;
}

function updateControls() {
  const enabled = !!snapshot && !busy;
  for (const [field, input] of sensorInputs) input.disabled = !enabled || !snapshot.sensor.has(field);
  updateRestState();
  for (const [name, input] of [["mouse", cursor], ["scroll", scroll]]) {
    input.disabled = !enabled || !snapshot.processors.has(name);
  }
  for (const input of layerOptions.querySelectorAll("input")) input.disabled = !enabled;
  saveButton.disabled = !enabled || !currentChanges().size;
  reloadButton.disabled = busy || !device;
  resetButton.disabled = busy || !device;
  connectButton.disabled = busy;
  connectButton.textContent = mode === "demo" ? "デモを終了" : mode ? "切断" : "USB 接続";
  for (const button of connectionOptions) {
    button.disabled = busy || mode === button.dataset.connect;
  }
  const transport = transports[mode];
  const status = connectionProgress || (transport ? `${transport.label} 接続中` : mode === "demo" ? "デモ" : "未接続");
  if (element("device-status").textContent !== status) element("device-status").textContent = status;
  element("status-dot").dataset.state = connectionProgress ? "idle" : transport ? "connected" : mode || "idle";
  connection.update(device);
  display.update(device);
  touchpad.update(device);
  keymap.setDevice(device);
  keymap.update();
  combos.setDevice(device);
  combos.update();
  behaviors.setDevice(device);
  behaviors.update();
}

// The sensor limits the time before the next rest stage to 1-255 steps, whose length follows the
// current stage's sample time. The device refuses other values, but only for settings that change.
function updateRestState() {
  const messages = [];
  const changes = currentChanges();
  for (const [stage, factor] of [[1, 16], [2, 128]]) {
    const downshift = sensorInputs.get(`rest${stage}_downshift_ms`);
    const sample = sensorInputs.get(`rest${stage}_sample_ms`);
    downshift.setCustomValidity("");
    if (!downshift.value || !sample.value || !downshift.validity.valid || !sample.validity.valid) continue;
    const step = factor * Number(sample.value);
    if (Number(downshift.value) >= step && Number(downshift.value) <= step * 255) continue;
    const text = `休止${stage}の読み取り間隔が ${sample.value} ms のとき、休止${stage}から休止${stage + 1}に移るまでの時間は ${Math.max(step, downshift.min)}〜${Math.min(step * 255, downshift.max)} ms にしてください。`;
    messages.push(text);
    if (changes.has(downshift.name) || changes.has(sample.name)) downshift.setCustomValidity(text);
  }
  const state = element("rest-state");
  const text = messages.join("\n");
  if (state.textContent !== text) state.textContent = text;
  state.hidden = !text;
}

// Shows on the button that a save takes a moment. Returns a function that ends it.
function showSaving(button) {
  const label = button.textContent;
  const timer = setTimeout(() => {
    button.classList.add("saving");
    button.textContent = "保存中…";
    element("saving-status").textContent = "保存しています。";
  }, savingDelay);
  return () => {
    clearTimeout(timer);
    button.classList.remove("saving");
    button.textContent = label;
    element("saving-status").textContent = "";
  };
}

// Pass the save button if the action is a save.
async function working(action, button) {
  const savingDone = button && showSaving(button);
  busy = true;
  feedback("error");
  feedback("notice");
  updateControls();
  try {
    await action();
  } catch (error) {
    if (error.name !== "NotFoundError") feedback("error", error.message);
  } finally {
    savingDone?.();
    busy = false;
    updateControls();
    connection.loadIfNeeded();
    display.loadIfNeeded();
    touchpad.loadIfNeeded();
  }
}

async function disconnect() {
  const previous = device;
  ++connectionGeneration;
  device = undefined;
  mode = undefined;
  render(undefined);
  await previous?.close();
}

async function connect(method) {
  const transport = transports[method];
  const selection = transport.select();
  if (!selection) {
    const requirement = window.isSecureContext ? "対応ブラウザと機器" : "HTTPS または localhost";
    throw new Error(`${transport.label} 接続には ${requirement}が必要です。`);
  }
  const port = await selection;
  connectionProgress = "機器を読み取り中…";
  updateControls();
  if (device) await disconnect();

  const generation = ++connectionGeneration;
  const opened = await RokiboDevice.open(port, () => {
    if (generation !== connectionGeneration) return;
    connectionProgress = undefined;
    void disconnect().catch(() => {});
    feedback("error", `${transport.label} 接続が切れました。`);
  });

  if (generation !== connectionGeneration) {
    await opened.close().catch(() => {});
    return;
  }

  device = opened;
  mode = method;
  try {
    const data = await device.read();
    if (device === opened) render(data);
  } catch (error) {
    if (device === opened) {
      await disconnect().catch(() => {});
      throw error;
    }
  }
}

function performConnection(action, progress) {
  if (busy) return;
  connectionPicker.open = false;
  connectionProgress = progress;
  return working(async () => {
    try {
      await action();
    } finally {
      connectionProgress = undefined;
    }
  });
}

connectButton.addEventListener("click", () => {
  if (device) void performConnection(disconnect, "切断中…");
  else void performConnection(() => connect("usb"), "USB ポートを選択中…");
});

for (const button of connectionOptions) {
  button.addEventListener("click", () => {
    connectionToggle.focus();
    if (button.dataset.connect === "demo") void performConnection(startDemo);
    else void performConnection(() => connect("ble"), "Bluetooth 機器を選択中…");
  });
}

document.addEventListener("click", (event) => {
  if (connectionPicker.open && !connectionPicker.contains(event.target)) connectionPicker.open = false;
});
connectionPicker.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !connectionPicker.open) return;
  connectionPicker.open = false;
  connectionToggle.focus();
});

reloadButton.addEventListener("click", () => working(async () => {
  const current = device;
  const data = await current.read();
  if (device === current) {
    render(data);
    feedback("notice", mode === "demo" ? "デモの設定を読み直しました。" : "機器の設定を読み直しました。");
  }
}));

// The device cannot cancel a reset. Browsers without closedby would close the dialog on Escape.
resetProgress.addEventListener("cancel", (event) => event.preventDefault());

resetButton.addEventListener("click", async () => {
  if (busy || !device) return;
  if (!window.confirm("キーマップ、キー動作、マクロ、コンボ、トラックボール、タッチパッド、ディスプレイの設定をすべて初期値に戻しますか？ 保存していない編集も破棄します。この操作は取り消せません。")) return;
  await working(async () => {
    const current = device;
    const step = element("reset-progress-step");
    step.textContent = "保存された設定を消去しています…";
    resetProgress.showModal();
    let complete;
    try {
      complete = await current.resetSettings();
      step.textContent = "初期化後の設定を読み込んでいます…";
    } finally {
      // Even a failed reset may have changed some settings. Detach the views so that they drop their
      // data; render() attaches them again. The connection settings are not part of the reset.
      if (device === current) {
        for (const view of [keymap, combos, behaviors]) view.setDevice(undefined);
        display.update(undefined);
        touchpad.update(undefined);
        render(undefined);
      }
    }
    if (device !== current) return;
    let data;
    try {
      data = await current.read();
    } catch {
      throw new Error("設定を初期化しましたが、初期化後の設定を読み取れませんでした。読み直してください。");
    }
    if (device !== current) return;
    render(data);
    if (data.sensor.size) feedback("notice", mode === "demo" ? "デモの設定を初期化しました。"
      : `すべての設定を初期化しました。${complete ? "" : "変更したレイヤー名は、キーボードを再起動すると初期値に戻ります。"}`);
    else feedback("error", "設定を初期化しましたが、右側のセンサーから応答がありません。センサーの設定は残っている場合があります。右側を接続してから、もう一度初期化してください。");
  });
  resetProgress.close();
  // The button is at the bottom of the page and the result at the top.
  element("page-title").focus();
});

form.addEventListener("input", updateControls);
// The browser cannot focus an invalid field inside a closed section.
form.addEventListener("invalid", (event) => {
  const section = event.target.closest("details");
  if (section) section.open = true;
}, true);
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy || !device || !form.reportValidity()) return;
  const current = device;
  const changes = currentChanges();
  if (!changes.size) return;
  void working(async () => {
    const results = await current.save(snapshot, changes, (kind) => window.confirm(kind === "sensor"
      ? "ほかのアプリで変えたセンサーの設定が、保存されないまま機器に残っています。残っている変更を破棄して、今回の変更を保存しますか？"
      : "ほかのアプリで変えたトラックボールの設定が、保存されないまま機器に残っています。回転や慣性など、この画面にない設定も含みます。残っている変更を破棄して、今回の変更を保存しますか？",
    ));
    if (device !== current) return;

    // Waiting for a half that is not there would only delay the message.
    const sensorChanged = sensorFields.some((field) => results.has(field) && !isUnreachable(results.get(field)));
    let data;
    try {
      data = await current.read(sensorChanged ? undefined : snapshot);
    } catch {
      throw new Error("保存後の設定を読み取れませんでした。読み直して、反映された値を確認してください。");
    }
    if (device !== current) return;
    render(data);
    const failures = [];
    for (const [field, error] of results) {
      const actual = sensorInputs.has(field) ? data.sensor.get(field)?.value
        : field === "scrollLayers" ? data.scrollLayers?.value : Number(displayedScale(data, field));
      if (error || actual !== changes.get(field)) {
        failures.push(`${labels[field]}: ${error || "保存した値を確認できませんでした。"}`);
        restoreDraft(field, changes.get(field));
      }
    }
    updateRestState();
    if (failures.length) feedback("error", failures.join("\n"));
    else feedback("notice", mode === "demo" ? "デモの設定に反映しました。" : "設定を保存しました。");
  }, saveButton);
});

function restoreDraft(field, value) {
  if (field === "scrollLayers") {
    for (const item of layerOptions.querySelectorAll("input")) item.checked = (value & (1 << Number(item.value))) !== 0;
  } else {
    const input = sensorInputs.get(field) ?? { mouse: cursor, scroll }[field];
    if (sensorInputs.has(field) && !snapshot.sensor.has(field)) return;
    if (input.options && ![...input.options].some((option) => Number(option.value) === value)) return;
    if (input.type === "checkbox") input.checked = value;
    else input.value = value;
  }
}

const demoConnection = {
  priority: "usb",
  profiles: [
    { index: 0, name: "デモ PC", connected: true, active: true, open: false },
    { index: 1, name: "", connected: false, active: false, open: true },
  ],
};

function demoDevice(connectionSettings = structuredClone(demoConnection)) {
  const keymap = demoKeymap();
  let comboSettings = {
    maxSlots: 8,
    globals: { timeout: 50, priorIdle: 0, slowRelease: false },
    combos: [],
  };
  const values = {
    sensor: new Map(Object.entries({
      cpi: 600, report_interval_min_ms: 8,
      run_downshift_ms: 128, rest1_downshift_ms: 5000, rest2_downshift_ms: 17000,
      rest1_sample_ms: 40, rest2_sample_ms: 100, rest3_sample_ms: 500,
      force_awake: false,
    }).map(([field, value]) => [field, { value }])),
    scrollLayers: { value: 1 << 6 },
    processors: new Map([
      ["mouse", { multiplier: 1, divisor: 1 }],
      ["scroll", { multiplier: 1, divisor: 1 }],
    ]),
    layers: keymap.layers,
  };
  const behaviorDefaults = demoBehaviorSettings();
  let behaviorSettings = structuredClone(behaviorDefaults);
  // "fzf" written as the firmware's packed key sequence: $ ( f z F )
  const packed = [0x80 | 33, 0x80 | 37, 9, 29, 0x80 | 9, 0x80 | 38];
  let macroSettings = {
    tapMs: 30, maxEntries: 8, keyPressBehaviorId: 1, poolBytes: 1024, maxBytes: 256, maxNameLength: 24,
    macros: [{ slot: 0, name: "fzf", steps: [{ type: "keys", packed }], unsaved: false }],
  };
  const displaySettings = { auto_off_seconds: 15, logo_ms: 3000, battery_good: 50, battery_low: 20, layout_us: false };
  const touchpadSettings = {
    scroll_scale_percent: 400, swipe_scale_percent: 800, zoom_counts: 400,
    invert_x: true, invert_y: true, invert_zoom: false,
    start_threshold: 8, min_contact_ms: 350, settle_ms: 80, settle_max_ms: 1000,
    coast_speed: 70, coast_drop_percent: 80, coast_boost_percent: 100, coast_stop: 100, coast_ms: 0, inertia_ms: 3000,
  };
  return {
    supportsConnectionSettings: true,
    supportsCombos: true,
    supportsRuntimeBehaviors: true,
    supportsMacros: true,
    supportsDisplaySettings: true,
    supportsTouchpadSettings: true,
    async readDisplaySettings() { return { values: { ...displaySettings } }; },
    async saveDisplaySettings(_before, changes) {
      return { values: { ...Object.assign(displaySettings, Object.fromEntries(changes)) } };
    },
    async readTouchpadSettings() { return { values: { ...touchpadSettings } }; },
    async saveTouchpadSettings(_before, changes) {
      return { values: { ...Object.assign(touchpadSettings, Object.fromEntries(changes)) } };
    },
    async readBehaviorSettings() { return structuredClone(behaviorSettings); },
    async saveBehaviorSettings(_original, draft) {
      behaviorSettings = draft.map((entry) => {
        const { reset, added, ...value } = entry;
        const previous = behaviorSettings.find(({ key }) => key === entry.key);
        const defaults = behaviorDefaults.find(({ key }) => key === entry.key);
        if (reset) return structuredClone(defaults);
        if (!added && sameBehavior(previous, value)) return previous;
        // Like the firmware, rules stay stored once written, until a reset.
        const storedRules = Boolean(added || previous.storedRules || !sameRules(defaults, value));
        return { ...structuredClone(value), storedRules, customized: storedRules || Boolean(value.name), unsaved: false };
      });
      return this.readBehaviorSettings();
    },
    async readMacros() { return structuredClone(macroSettings); },
    async saveMacros(_original, draft) {
      const used = new Set(draft.macros.filter(({ id }) => id >= 0).map(({ id }) => id));
      const macros = draft.macros.map(({ id, name, steps }) => {
        let slot = id;
        if (slot < 0) {
          slot = 0;
          while (used.has(slot)) slot++;
          used.add(slot);
        }
        return { slot, name, steps: structuredClone(steps), unsaved: false };
      });
      macroSettings = { ...macroSettings, tapMs: draft.tapMs, macros: macros.sort((a, b) => a.slot - b.slot) };
      return { ...structuredClone(macroSettings), moved: [] };
    },
    async readCombos() { return structuredClone(comboSettings); },
    async saveCombos(_original, draft) {
      comboSettings = structuredClone({ ...comboSettings, ...draft });
      return this.readCombos();
    },
    async readConnectionSettings() { return structuredClone(connectionSettings); },
    async setOutputPriority(priority) { connectionSettings.priority = priority; },
    async switchProfile(index) {
      for (const profile of connectionSettings.profiles) profile.active = profile.index === index;
    },
    async setProfileName(index, name) { connectionSettings.profiles[index].name = name; },
    async unpairProfile(index) {
      Object.assign(connectionSettings.profiles[index], { name: "", connected: false, open: true });
    },
    async read() { return structuredClone(values); },
    async keymapEditor() {
      const data = structuredClone(keymap);
      const used = usedBehaviorKeys({ layers: data.layers, combos: comboSettings, macros: macroSettings.macros });
      applyRuntimeBehaviors(data.behaviors, behaviorSettings, used);
      applyMacros(data.behaviors, macroSettings, used);
      return data;
    },
    async saveKeymap(changes, renames) {
      for (const { layerId, name } of renames) keymap.layers.find(({ id }) => id === layerId).name = name;
      for (const { layerId, position, binding } of changes) {
        keymap.layers.find(({ id }) => id === layerId).bindings[position] = binding;
      }
      return structuredClone(keymap.layers);
    },
    async save(_snapshot, changes) {
      for (const [field, value] of changes) {
        if (field === "scrollLayers") values.scrollLayers.value = value;
        else if (values.sensor.has(field)) values.sensor.get(field).value = value;
        else values.processors.set(field, { multiplier: value, divisor: 1 });
      }
      return new Map([...changes.keys()].map((field) => [field, null]));
    },
    async resetSettings() { Object.assign(this, demoDevice(connectionSettings)); },
    async close() {},
  };
}

async function startDemo() {
  if (device) await disconnect();
  device = demoDevice();
  mode = "demo";
  render(await device.read());
  feedback("notice", "デモ表示中です。変更はこのページ内で確認できます。");
}

window.addEventListener("hashchange", () => navigate(true));
navigate();
updateControls();
