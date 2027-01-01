import { decode, first, message, nested, sint, string, text, uint, zigzag } from "./protobuf.js";
import { StudioSerial } from "./serial.js";
import { readCombos, saveCombos } from "./combo-rpc.js";
import { readBehaviors, saveBehaviors, subsystem as runtimeBehaviors } from "./behavior-rpc.js";
import { readMacros, saveMacros } from "./macro-rpc.js";
import { conflict, invalidArgument, locked, stateUnknown, storageFailed, unsavedChanges } from "./error-codes.js";
import { applyMacros, applyRuntimeBehaviors, usedBehaviorKeys } from "./behavior-catalog.js";

// Tags from the ZMK Studio, cormoran custom settings and runtime input processor
// protobuf schemas pinned by the firmware manifest.
const customTag = 100;
const coreTag = 3;
const keymapTag = 5;
const behaviorsTag = 4;
const bluetooth = "cormoran_ble";
const runtimeCombo = "cormoran__runtime_combo";
const runtimeMacro = "cormoran__runtime_macro";
const trackball = "rokibo__trackball";
const display = "rokibo__display";
const touchpad = "ihiroky__virtual_touchpad";
const customSettings = "cormoran_custom_settings";
const sensor = "cormoran__pmw3610";
const allSources = 0xffffffff;
const processorNames = ["mouse", "scroll"];
// Setting keys without the "@<sensor id>" suffix.
export const sensorFields = [
  "cpi", "report_interval_min_ms",
  "run_downshift_ms", "rest1_downshift_ms", "rest2_downshift_ms",
  "rest1_sample_ms", "rest2_sample_ms", "rest3_sample_ms",
  "force_awake",
];
// Missing from firmware with an older sensor driver.
export const optionalSensorFields = ["force_awake"];
const displayFields = ["auto_off_seconds", "logo_ms", "battery_good", "battery_low", "layout_us"];
const touchpadFields = [
  "scroll_scale_percent", "swipe_scale_percent", "zoom_counts", "invert_x", "invert_y", "invert_zoom",
  "start_threshold", "min_contact_ms", "settle_ms", "settle_max_ms",
  "coast_speed", "coast_drop_percent", "coast_boost_percent", "coast_stop", "coast_ms", "inertia_ms",
];
// A relayed list arrives item by item. After this pause, the rest is considered lost.
const listPause = 1000;
// Deleting every stored record from flash may take longer than an ordinary request.
const resetTimeout = 30000;

const applyErrors = new Map([
  [locked, "キーボードで Studio をアンロックしてください。"],
  [invalidArgument, "機器が値を受け付けませんでした。"],
  [conflict, "機器側の設定が変わりました。読み直してください。"],
  [unsavedChanges, "機器に未保存の変更が残っているため、保存しませんでした。"],
  [storageFailed, "機器が保存に失敗しました。設定は元の値のままです。"],
  [stateUnknown, "保存に失敗し、一部の設定だけが変わった可能性があります。読み直して確認してください。"],
]);

class NoSettingsError extends Error {}

export class RokiboDevice {
  #serial;
  #subsystems = new Map();
  #listeners = new Set();

  static async open(port, onDisconnect) {
    await port.open({ baudRate: 115200 });
    const device = new RokiboDevice(port, onDisconnect);
    try {
      const response = await device.#serial.request(customTag, message(1));
      for (const entry of nested(response, 1).get(1) ?? []) {
        const info = decode(entry);
        device.#subsystems.set(text(info, 2), first(info, 1, 0));
      }
      for (const required of ["cormoran_rip", "cormoran_custom_settings", "cormoran__pmw3610"]) {
        if (!device.#subsystems.has(required)) {
          throw new Error("Rokibo のトラックボール設定に対応した機器を選んでください。");
        }
      }
      return device;
    } catch (error) {
      await device.close().catch(() => {});
      throw error;
    }
  }

  constructor(port, onDisconnect) {
    this.#serial = new StudioSerial(port, {
      onDisconnect,
      onNotification: (envelope) => {
        const notification = nested(nested(envelope, customTag), 1);
        if (!notification.has(2)) return;
        const index = first(notification, 1, 0);
        const payload = nested(notification, 2);
        for (const listener of this.#listeners) listener(index, payload);
      },
    });
  }

  close() {
    return this.#serial.close();
  }

  async #call(name, requestTag, responseTag, body) {
    const index = this.#subsystems.get(name);
    const call = [...uint(1, index), ...message(2, message(requestTag, body))];
    const response = await this.#serial.request(customTag, message(2, call));
    const result = nested(nested(response, 2), 2);
    if (result.has(1)) {
      const error = nested(result, 1);
      throw Object.assign(new Error(text(error, 1) || "機器が操作を拒否しました。"), { code: first(error, 2) });
    }
    if (!result.has(responseTag)) throw new Error("機器から設定の応答がありません。");
    return nested(result, responseTag);
  }

  // ZMK's settings reset covers the keymap and every custom setting, and a dongle relays it to both
  // halves. Bluetooth pairings and profile names are kept.
  // Returns whether the defaults are all in effect without a restart.
  async resetSettings() {
    // Firmware from version 2 on loads the defaults as part of the reset.
    const complete = this.#subsystems.has(trackball) && first(await this.#call(trackball, 1, 2), 5, 0) >= 2;
    const response = await this.#serial.request(coreTag, uint(4, 1), resetTimeout);
    if (first(response, 4) !== 1) {
      throw new Error("機器が初期化を完了できませんでした。一部の設定だけが初期値に戻っている場合があります。");
    }
    if (complete) return true;
    // Older firmware leaves these modules running on their old values. Discarding makes them load the
    // stored ones, which are now the defaults. Layer names alone keep their old value until a restart.
    try {
      await this.#serial.request(keymapTag, uint(5, 1));
      await this.#call("cormoran_rip", 21, 22);
      if (this.supportsCombos) await this.#call(runtimeCombo, 10, 4);
    } catch (error) {
      throw new Error(`保存済みの設定は消去しましたが、動作への反映を確認できませんでした。キーボードを再起動してください。 ${error.message}`);
    }
    return false;
  }

  get supportsConnectionSettings() {
    return this.#subsystems.has(bluetooth);
  }

  get supportsDisplaySettings() {
    return this.#subsystems.has(display);
  }

  get supportsTouchpadSettings() {
    return this.#subsystems.has(touchpad);
  }

  readDisplaySettings() {
    return this.#readLocalSettings(display, displayFields);
  }

  saveDisplaySettings(changes) {
    return this.#saveLocalSettings(display, changes);
  }

  readTouchpadSettings() {
    return this.#readLocalSettings(touchpad, touchpadFields);
  }

  saveTouchpadSettings(changes) {
    return this.#saveLocalSettings(touchpad, changes);
  }

  // Settings of the connected part itself, not of a split half behind it.
  async #readLocalSettings(name, keys) {
    const namespace = this.#subsystems.get(name);
    const values = {};
    for (const key of keys) {
      const reference = [...uint(1, namespace), ...string(2, key)];
      const response = await this.#call(customSettings, 2, 3, message(1, reference));
      values[key] = parseSetting(nested(response, 1)).value;
    }
    return values;
  }

  async #saveLocalSettings(name, changes) {
    const namespace = this.#subsystems.get(name);
    for (const [key, value] of changes) await this.#writeSetting({ namespace, key, source: 0 }, value);
  }

  get supportsCombos() {
    return this.#subsystems.has(runtimeCombo);
  }

  get supportsRuntimeBehaviors() {
    return this.#subsystems.has(runtimeBehaviors);
  }

  get supportsMacros() {
    return this.#subsystems.has(runtimeMacro);
  }

  readMacros() {
    return readMacros((...args) => this.#call(runtimeMacro, ...args));
  }

  saveMacros(original, draft) {
    return saveMacros((...args) => this.#call(runtimeMacro, ...args), original, draft);
  }

  readBehaviorSettings() {
    return readBehaviors((...args) => this.#call(runtimeBehaviors, ...args));
  }

  // `draft` entries may set `reset` to return to the devicetree definition.
  // `confirmDiscard` decides whether to drop changes another client left unsaved on the device.
  saveBehaviorSettings(original, draft, confirmDiscard) {
    return saveBehaviors((...args) => this.#call(runtimeBehaviors, ...args), original, draft, confirmDiscard);
  }

  readCombos() {
    return readCombos((...args) => this.#call(runtimeCombo, ...args));
  }

  saveCombos(original, draft) {
    return saveCombos((...args) => this.#call(runtimeCombo, ...args), original, draft);
  }

  async readConnectionSettings() {
    const profiles = await this.#call(bluetooth, 1, 2);
    const output = await this.#call(bluetooth, 8, 9);
    return {
      priority: first(output, 1, 0) === 0 ? "usb" : "ble",
      profiles: (profiles.get(1) ?? []).map((entry) => {
        const profile = decode(entry);
        return {
          index: first(profile, 1, 0),
          name: text(profile, 2),
          address: text(profile, 3),
          connected: first(profile, 4, 0) === 1,
          open: first(profile, 5, 0) === 1,
          active: first(profile, 6, 0) === 1,
        };
      }),
    };
  }

  async #changeConnectionSettings(tag, payload) {
    const result = await this.#call(bluetooth, tag, tag + 1, payload);
    if (first(result, 1, 0) !== 1) throw new Error("機器が接続設定の変更を拒否しました。");
  }

  setOutputPriority(priority) {
    return this.#changeConnectionSettings(7, uint(1, priority === "usb" ? 0 : 1));
  }

  setProfileName(index, name) {
    return this.#changeConnectionSettings(2, [...uint(1, index), ...string(2, name)]);
  }

  switchProfile(index) {
    return this.#changeConnectionSettings(3, uint(1, index));
  }

  unpairProfile(index) {
    return this.#changeConnectionSettings(4, uint(1, index));
  }

  // `partial` returns what has arrived so far, for replies that may lose some of their items.
  async #collect(name, readNotification, request, partial = () => undefined, timeout = this.#serial.requestTimeout + 500) {
    const index = this.#subsystems.get(name);
    let timer;
    let listener;
    const notifications = new Promise((resolve, reject) => {
      listener = (source, payload) => {
        if (source !== index) return;
        const result = readNotification(payload);
        if (result !== undefined) resolve(result);
        else if (partial() !== undefined) wait(listPause);
      };
      const wait = (time) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const result = partial();
          if (result !== undefined) resolve(result);
          else reject(new NoSettingsError("機器から設定を取得できませんでした。"));
        }, time);
      };
      this.#listeners.add(listener);
      wait(timeout);
    });
    try {
      const [result] = await Promise.all([notifications, request()]);
      return result;
    } finally {
      clearTimeout(timer);
      this.#listeners.delete(listener);
    }
  }

  async keymap() {
    return (await this.#readKeymap()).layers;
  }

  async #readKeymap() {
    const response = await this.#serial.request(keymapTag, uint(1, 1));
    if (!response.has(1)) throw new Error("キーマップを取得できませんでした。");
    const keymap = nested(response, 1);
    const layers = (keymap.get(1) ?? []).map((entry) => {
      const layer = decode(entry);
      const id = first(layer, 1, 0);
      const bindings = (layer.get(3) ?? []).map((entry) => {
        const binding = decode(entry);
        return {
          behaviorId: zigzag(first(binding, 1, 0)),
          param1: first(binding, 2, 0),
          param2: first(binding, 3, 0),
        };
      });
      return { id, name: text(layer, 2) || `レイヤー ${id}`, bindings, keys: bindings.length };
    });
    return { layers, maxLayerNameLength: first(keymap, 3, 0) };
  }

  async keymapEditor() {
    const keymap = await this.#readKeymap();
    const response = await this.#serial.request(keymapTag, uint(6, 1));
    const layouts = nested(response, 6);
    const active = first(layouts, 1, 0);
    const physical = (layouts.get(2) ?? []).map((entry) => {
      const layout = decode(entry);
      return {
        name: text(layout, 1),
        keys: (layout.get(2) ?? []).map((entry) => {
          const key = decode(entry);
          const dimensions = ["width", "height", "x", "y", "rotation", "originX", "originY"];
          return Object.fromEntries(dimensions.map((name, i) => [name, zigzag(first(key, i + 1, 0))]));
        }),
      };
    });
    if (!physical[active]?.keys.length) throw new Error("実機の物理レイアウトを取得できませんでした。");

    const list = await this.#serial.request(behaviorsTag, uint(1, 1));
    const behaviors = new Map();
    for (const id of nested(list, 1).get(1) ?? []) {
      const response = await this.#serial.request(behaviorsTag, message(2, uint(1, id)));
      const detail = nested(response, 2);
      if (!response.has(2)) continue;
      behaviors.set(id, {
        id,
        name: text(detail, 2) || `Behavior ${id}`,
        sets: (detail.get(3) ?? []).map((set) => {
          const fields = decode(set);
          return [1, 2].map((field) => (fields.get(field) ?? []).map(parseParameter));
        }),
      });
    }
    await this.#applyRuntimeBehaviors(behaviors, keymap.layers);
    return { ...keymap, layout: physical[active], behaviors };
  }

  // Stored names replace devicetree names; unused free slots are marked hidden.
  async #applyRuntimeBehaviors(behaviors, layers) {
    if (!this.supportsRuntimeBehaviors && !this.supportsMacros) return;
    const optional = (supported, read) => supported ? read().catch(() => null) : undefined;
    const runtime = await optional(this.supportsRuntimeBehaviors, () => this.readBehaviorSettings());
    const combos = await optional(this.supportsCombos, () => this.readCombos());
    const macros = await optional(this.supportsMacros, () => this.readMacros());
    // Without every reference, nothing counts as unused.
    const used = combos === null || macros === null ? null
      : usedBehaviorKeys({ layers, combos, macros: macros?.macros });
    if (runtime) applyRuntimeBehaviors(behaviors, runtime, used);
    if (macros) applyMacros(behaviors, macros, used);
  }

  async saveKeymap(changes, renames = []) {
    const dirty = await this.#serial.request(keymapTag, uint(3, 1));
    if (first(dirty, 3, 0)) {
      throw new Error("機器に未保存のキー編集があります。元の画面で保存または破棄してから再試行してください。");
    }
    const current = await this.keymap();
    for (const { layerId, original } of renames) {
      if (current.find(({ id }) => id === layerId)?.name !== original) {
        throw new Error("機器側のレイヤー名が変わりました。読み直してください。");
      }
    }
    for (const { layerId, position, original } of changes) {
      const binding = current.find((layer) => layer.id === layerId)?.bindings[position];
      if (!sameBinding(binding, original)) throw new Error("機器側の割り当てが変わりました。読み直してください。");
    }
    try {
      for (const { layerId, name } of renames) {
        const response = await this.#serial.request(keymapTag, message(12, [
          ...uint(1, layerId), ...string(2, name),
        ]));
        if (first(response, 12) !== 0) throw new Error("レイヤー名を機器が受け付けませんでした。");
      }
      for (const { layerId, position, binding } of changes) {
        const response = await this.#serial.request(keymapTag, message(2, [
          ...uint(1, layerId),
          ...uint(2, position),
          ...message(3, [...sint(1, binding.behaviorId), ...uint(2, binding.param1), ...uint(3, binding.param2)]),
        ]));
        if (first(response, 2) !== 0) {
          throw new Error(`キー ${position + 1} の割り当てを機器が受け付けませんでした。`);
        }
      }
      const saved = await this.#serial.request(keymapTag, uint(4, 1));
      if (!first(nested(saved, 4), 1)) throw new Error("キーマップを保存できませんでした。");
    } catch (error) {
      try {
        const discarded = await this.#serial.request(keymapTag, uint(5, 1));
        if (!first(discarded, 5)) throw new Error();
      } catch {
        throw new Error(`${error.message} 機器の一時変更を破棄できたか確認できませんでした。`);
      }
      throw error;
    }
    return this.keymap();
  }

  async #processors() {
    const processors = new Map();
    return this.#collect("cormoran_rip", (payload) => {
      const processor = nested(nested(payload, 1), 1);
      const name = text(processor, 2);
      if (!processorNames.includes(name)) return;
      processors.set(name, {
        id: first(processor, 1, 0),
        multiplier: first(processor, 3, 0),
        divisor: first(processor, 4, 1),
      });
      if (processors.size === processorNames.length) return processors;
    }, () => this.#call("cormoran_rip", 1, 2));
  }

  async #listSensorSettings(fields, prefix, timeout) {
    const namespace = this.#subsystems.get(sensor);
    const scope = [...uint(1, namespace), ...(prefix ? string(3, prefix) : []), ...uint(4, allSources)];
    const found = new Map();
    return this.#collect(customSettings, (payload) => {
      const notification = nested(payload, 1);
      if (first(notification, 1, 0) !== 0) return;
      const setting = nested(notification, 2);
      const field = text(setting, 2).split("@")[0];
      if (first(setting, 1, 0) !== namespace || !fields.includes(field)) return;
      found.set(field, parseSetting(setting));
      if (found.size === fields.length) return found;
    }, () => this.#call(customSettings, 1, 2, message(1, scope)), () => found.size ? found : undefined, timeout);
  }

  // On a dongle these come from the right half over BLE, which may drop part of a long list.
  async #sensorSettings() {
    const found = await this.#listSensorSettings(sensorFields);
    for (const field of sensorFields) {
      if (found.has(field)) continue;
      // The sensor has just answered, so do not wait long for a setting it may not have.
      const timeout = optionalSensorFields.includes(field) ? listPause : undefined;
      const retried = await this.#listSensorSettings([field], `${field}@`, timeout).catch(() => null);
      if (!retried) break;
      found.set(field, retried.get(field));
    }
    return found;
  }

  // zmk-module-runtime-input-processor: GetInfo (1) and SetConfig (2) answer with Info (2); Save is 3.
  // Firmware with Apply (5) also reports the scales and a revision.
  async #trackballInfo() {
    if (!this.#subsystems.has(trackball)) return {};
    const info = await this.#call(trackball, 1, 2);
    const config = nested(info, 1);
    const scrollLayers = {
      value: first(config, 1, 0),
      config: { scrollTick: first(config, 2, 0), invertScrollX: Boolean(first(config, 3, 0)) },
    };
    if (!first(info, 5, 0) || !config.has(4) || !config.has(5)) return { scrollLayers };
    const scale = (field) => {
      const ratio = nested(config, field);
      return { multiplier: first(ratio, 1, 0), divisor: first(ratio, 2, 1) };
    };
    return {
      scrollLayers,
      processors: new Map([["mouse", scale(4)], ["scroll", scale(5)]]),
      revision: first(info, 6, 0),
    };
  }

  // The device stores all of the values or none of them.
  async #applyTrackball(snapshot, changes, confirmDiscard) {
    const ratio = (tag, value) => {
      const [numerator, denominator] = toFraction(value);
      return message(tag, [...uint(1, numerator), ...uint(2, denominator)]);
    };
    const apply = (expected) => this.#call(trackball, 5, 2, [
      ...uint(1, expected),
      ...(changes.has("scrollLayers") ? uint(2, changes.get("scrollLayers")) : []),
      ...(changes.has("mouse") ? ratio(3, changes.get("mouse")) : []),
      ...(changes.has("scroll") ? ratio(4, changes.get("scroll")) : []),
    ]);
    try {
      await apply(snapshot.revision).catch(async (error) => {
        if (error.code !== unsavedChanges || !confirmDiscard()) throw error;
        await this.#call(trackball, 4, 2);
        // The snapshot may be from before or after the discarded changes, so compare the values.
        const stored = await this.#trackballInfo();
        const same = (field) => field === "scrollLayers"
          ? stored.scrollLayers.value === snapshot.scrollLayers.value
          : ["multiplier", "divisor"].every((part) => stored.processors.get(field)[part] === snapshot.processors.get(field)[part]);
        if (![...changes.keys()].filter((field) => ["mouse", "scroll", "scrollLayers"].includes(field)).every(same)) {
          throw Object.assign(new Error(), { code: conflict });
        }
        await apply(stored.revision);
      });
    } catch (error) {
      throw new Error(applyErrors.get(error.code) ?? error.message);
    }
  }

  async #writeScrollLayers(setting, value) {
    const { scrollTick, invertScrollX } = setting.config;
    const config = [...uint(1, value), ...uint(2, scrollTick), ...uint(3, invertScrollX ? 1 : 0)];
    try {
      await this.#call(trackball, 2, 2, message(1, config));
      await this.#call(trackball, 3, 2);
    } catch (error) {
      await this.#call(trackball, 4, 2).catch(() => {});
      throw error;
    }
  }

  async read() {
    const layers = await this.keymap();
    let scrollLayerError;
    const info = await this.#trackballInfo().catch((error) => {
      scrollLayerError = `スクロールレイヤーを取得できませんでした。 ${error.message}`;
      return {};
    });
    const processors = info.processors ?? await this.#processors();
    // With a dongle the sensor may be asleep or disconnected. Keep other fields usable.
    const sensor = await this.#sensorSettings().catch(() => new Map());
    const { scrollLayers = null, revision } = info;
    return { layers, processors, scrollLayers, scrollLayerError, sensor, revision };
  }

  async #writeSetting(setting, value) {
    const reference = [...uint(1, setting.namespace), ...string(2, setting.key), ...uint(3, setting.source)];
    const encoded = typeof value === "boolean" ? uint(3, value ? 1 : 0) : uint(2, value);
    await this.#call(customSettings, 3, 2, [
      ...message(1, reference), ...message(2, encoded), ...uint(3, 1),
    ]);
  }

  // A dongle acknowledges the write before the right half has received it, so read the value back.
  // This also keeps several writes from overflowing the right half's request queue.
  async #writeSensorSetting(field, setting, value) {
    await this.#writeSetting(setting, value);
    const actual = await this.#listSensorSettings([field], `${field}@`);
    if (actual.get(field).value !== value) throw new Error("機器が値を受け付けませんでした。");
  }

  async #writeScaling(processor, value) {
    const [multiplier, divisor] = toFraction(value);
    const fields = [
      [4, divisor, processor.divisor],
      [3, multiplier, processor.multiplier],
    ].filter(([, next, previous]) => next !== previous);
    const writeMemory = (tag, number) => this.#call("cormoran_rip", tag, tag + 1, [
      ...uint(1, processor.id), ...uint(2, number), ...uint(3, 1),
    ]);
    // Stage both parts of the ratio in RAM before saving them together.
    try {
      for (const [tag, next] of fields) await writeMemory(tag, next);
      await this.#call("cormoran_rip", 20, 21);
    } catch (error) {
      try {
        for (const [tag, , previous] of fields) await writeMemory(tag, previous);
        await this.#call("cormoran_rip", 20, 21);
      } catch {
        throw new Error(`${error.message} 元の倍率に戻せたか確認できませんでした。`);
      }
      throw error;
    }
  }

  // `confirmDiscard` decides whether to drop changes another client left unsaved on the device.
  async save(snapshot, changes, confirmDiscard = () => false) {
    const results = new Map();
    let applying;
    const apply = () => applying ??= this.#applyTrackball(snapshot, changes, confirmDiscard);
    const operations = [
      ...sensorFields.map((field) => [
        field, (value) => this.#writeSensorSetting(field, snapshot.sensor.get(field), value),
      ]),
      ...(snapshot.revision === undefined ? [
        ["mouse", (value) => this.#writeScaling(snapshot.processors.get("mouse"), value)],
        ["scrollLayers", (value) => this.#writeScrollLayers(snapshot.scrollLayers, value)],
        ["scroll", (value) => this.#writeScaling(snapshot.processors.get("scroll"), value)],
      ] : ["mouse", "scrollLayers", "scroll"].map((field) => [field, apply])),
    ];
    let sensorLost;
    for (const [field, write] of operations) {
      if (!changes.has(field)) continue;
      if (sensorLost && sensorFields.includes(field)) {
        results.set(field, sensorLost);
        continue;
      }
      try {
        await write(changes.get(field));
        results.set(field, null);
      } catch (error) {
        results.set(field, error.message);
        // Do not wait for a timeout on every remaining field.
        if (error instanceof NoSettingsError) sensorLost = error.message;
      }
    }
    return results;
  }
}

export function sameBinding(a, b) {
  return !!a && !!b && a.behaviorId === b.behaviorId && a.param1 === b.param1 && a.param2 === b.param2;
}

function parseParameter(entry) {
  const fields = decode(entry);
  const name = text(fields, 1);
  if (fields.has(3)) return { kind: "constant", name, value: first(fields, 3) };
  if (fields.has(4)) {
    const range = nested(fields, 4);
    return { kind: "range", name, min: first(range, 1, 0) | 0, max: first(range, 2, 0) | 0 };
  }
  if (fields.has(5)) return { kind: "hid", name };
  if (fields.has(6)) return { kind: "layer", name };
  return { kind: "nil", name };
}

function parseSetting(setting) {
  const encoded = nested(setting, 9);
  const value = encoded.has(3) ? first(encoded, 3) === 1 : first(encoded, 2);
  if (value === undefined) throw new Error("設定値を読み取れませんでした。");
  return {
    namespace: first(setting, 1, 0),
    key: text(setting, 2),
    source: first(setting, 10, 0),
    value,
  };
}

export function toFraction(value) {
  const numerator = Math.round(value * 100);
  let a = numerator;
  let b = 100;
  while (b) [a, b] = [b, a % b];
  return [numerator / a, 100 / a];
}
