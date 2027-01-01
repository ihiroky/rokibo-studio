import assert from "node:assert/strict";
import test from "node:test";
import { RokiboDevice } from "../src/device.js";
import { decode, first, message, nested, repeatedUint, sint, string, text, uint, zigzag } from "../src/protobuf.js";
import { frame, frameDecoder } from "../src/serial.js";
import { decodeBehavior, encodeRules } from "../src/behavior-rpc.js";
import { bindingLabel } from "../src/keycodes.js";
import { applyMacros, applyRuntimeBehaviors, isFreeSlot, isUnused, usedBehaviorKeys } from "../src/behavior-catalog.js";

const custom = 100;
const rip = 9;
const settings = 3;
const sensor = 19;
const trackball = 12;
const display = 14;
const touchpad = 15;
const bluetooth = 21;
const comboSubsystem = 23;
const behaviorSubsystem = 30;
const macroSubsystem = 31;

function mockPort({ scrollLayers = true, apply = false, applyError, unsavedMask, failScrollLayerRead = false, failFirstMultiplier = false, connection = false, comboHandler, behaviorHandler, macroHandler, dropFromList = [], rejectWrites = [], silentSensor = () => false, forceAwake = true, displayValues, touchpadValues, resetResult = 1, failDiscard = false } = {}) {
  let output;
  const sensorValues = {
    cpi: 600, report_interval_min_ms: 8,
    run_downshift_ms: 128, rest1_downshift_ms: 5000, rest2_downshift_ms: 17000,
    rest1_sample_ms: 40, rest2_sample_ms: 100, rest3_sample_ms: 500,
    ...(forceAwake && { force_awake: false }),
  };
  let mask = 64;
  let stagedMask = mask;
  let revision = 0xfffffff0;
  const processors = [
    { id: 1, name: "mouse", multiplier: 1, divisor: 1 },
    { id: 0, name: "scroll", multiplier: 1, divisor: 1 },
  ];
  const localValues = new Map([[display, displayValues], [touchpad, touchpadValues]]);
  const persisted = [];
  const resets = [];
  let baseName = "Base";
  let baseKey = { behaviorId: 7, param1: 0x70004, param2: 0 };
  let priority = 0;
  let profileName = "Laptop";
  let active = 0;
  let paired = true;

  const send = (body) => {
    const bytes = frame(body);
    for (let offset = 0; offset < bytes.length; offset += 3) {
      output.enqueue(bytes.slice(offset, offset + 3));
    }
  };
  const customBody = (index, payload) => [...uint(1, index), ...message(2, payload)];
  const notify = (index, payload) => send(message(2, message(custom, message(1, customBody(index, payload)))));
  const setting = (index, key, value, source) => [
    ...uint(1, index), ...string(2, key), ...message(9, typeof value === "boolean" ? uint(3, Number(value)) : uint(2, value)), ...uint(10, source),
  ];

  function readRequest(index, data) {
    if (index === comboSubsystem) return comboHandler(data);
    if (index === macroSubsystem) return macroHandler(data);
    if (index === behaviorSubsystem) return behaviorHandler(data);
    if (index === trackball) {
      // zmk-module-runtime-input-processor: GetInfo 1, SetConfig 2, Save 3, Discard 4; Info is 2.
      // With Apply 5, Info also carries the scales 4 and 5, an API version 5 and a revision 6.
      const scale = (tag, name) => {
        const { multiplier, divisor } = processors.find((processor) => processor.name === name);
        return message(tag, [...uint(1, multiplier), ...uint(2, divisor)]);
      };
      const info = () => message(2, [
        ...message(1, [
          ...uint(1, mask), ...uint(2, 16), ...uint(3, 1), ...(apply ? [...scale(4, "mouse"), ...scale(5, "scroll")] : []),
        ]),
        ...(apply ? [...uint(5, Number(apply)), ...uint(6, revision)] : []),
      ]);
      if (apply && data.has(4)) {
        unsavedMask = undefined;
        revision++;
        persisted.push("discard");
        return info();
      }
      if (data.has(5)) {
        assert.ok(apply);
        const request = nested(data, 5);
        if (unsavedMask !== undefined) return message(1, [...string(1, "unsaved"), ...uint(2, 4)]);
        assert.equal(first(request, 1), revision);
        if (applyError) return message(1, [...string(1, "device error"), ...uint(2, applyError)]);
        mask = first(request, 2, mask);
        for (const [tag, name] of [[3, "mouse"], [4, "scroll"]]) {
          if (!request.has(tag)) continue;
          const processor = processors.find((processor) => processor.name === name);
          [processor.multiplier, processor.divisor] = [1, 2].map((field) => first(nested(request, tag), field));
        }
        revision++;
        persisted.push("apply");
        return info();
      }
      if (data.has(1)) return failScrollLayerRead ? message(1, string(1, "read failed")) : info();
      if (data.has(2)) {
        const config = nested(nested(data, 2), 1);
        assert.equal(first(config, 2), 16);
        assert.equal(first(config, 3), 1);
        stagedMask = first(config, 1, 0);
        return info();
      }
      if (data.has(3)) {
        mask = stagedMask;
        persisted.push("scrollLayers");
      }
      return info();
    }
    if (index === bluetooth) {
      if (data.has(1)) return message(2, [
        ...message(1, [...string(2, profileName), ...uint(4, Number(paired)), ...uint(5, Number(!paired)), ...uint(6, Number(active === 0))]),
        ...message(1, [...uint(1, 2), ...uint(5, 1), ...uint(6, Number(active === 2))]),
      ]);
      if (data.has(8)) return message(9, priority ? uint(1, priority) : []);
      if (data.has(7)) {
        priority = first(nested(data, 7), 1);
        return message(8, uint(1, 1));
      }
      if (data.has(2)) {
        assert.equal(first(nested(data, 2), 1), 0);
        if (!paired) return message(3);
        profileName = text(nested(data, 2), 2);
        return message(3, uint(1, 1));
      }
      if (data.has(3)) {
        active = first(nested(data, 3), 1);
        return message(4, uint(1, 1));
      }
      assert.equal(first(nested(data, 4), 1), 0);
      paired = false;
      profileName = "";
      return message(5, uint(1, 1));
    }
    if (index === rip) {
      assert.ok(!apply || data.has(21), "Apply replaces the other trackball requests");
      if (data.has(1)) {
        for (const { id, name, multiplier, divisor } of processors) {
          notify(rip, message(1, message(1, [
            ...uint(1, id), ...string(2, name), ...uint(3, multiplier), ...uint(4, divisor),
          ])));
        }
        return message(2);
      }
      if (data.has(21)) {
        resets.push("scaling");
        return failDiscard ? message(1, string(1, "discard failed")) : message(22);
      }
      if (data.has(20)) {
        persisted.push("scaling");
        return message(21);
      }
      const tag = data.has(3) ? 3 : 4;
      const update = nested(data, tag);
      assert.equal(first(update, 3), 1);
      if (tag === 3 && failFirstMultiplier) {
        failFirstMultiplier = false;
        return message(1, string(1, "write failed"));
      }
      const processor = processors.find(({ id }) => id === first(update, 1));
      processor[tag === 3 ? "multiplier" : "divisor"] = first(update, 2);
      return message(tag + 1);
    }

    assert.equal(index, settings);
    if (data.has(1)) {
      const scope = nested(nested(data, 1), 1);
      assert.equal(first(scope, 1), sensor);
      assert.equal(first(scope, 4), 0xffffffff);
      const prefix = scope.has(3) ? text(scope, 3) : "";
      if (silentSensor()) return message(2);
      for (const [field, value] of Object.entries(sensorValues)) {
        const key = `${field}@right`;
        if (!key.startsWith(prefix) || (!prefix && dropFromList.includes(field))) continue;
        notify(settings, message(1, message(2, setting(sensor, key, value, 2))));
      }
      // An older driver also lists settings that Studio does not edit.
      if (!prefix) notify(settings, message(1, message(2, setting(sensor, "smart_algorithm@right", 1, 2))));
      return message(2, uint(1, 1));
    }
    if (data.has(2)) {
      const reference = nested(nested(data, 2), 1);
      const index = first(reference, 1);
      const value = localValues.get(index)[text(reference, 2)];
      if (value === undefined) return message(1, string(1, "Setting not found"));
      const encoded = typeof value === "boolean" ? uint(3, Number(value)) : uint(2, value);
      return message(3, message(1, [...uint(1, index), ...string(2, text(reference, 2)), ...message(9, encoded)]));
    }
    const write = nested(data, 3);
    assert.equal(first(write, 3), 1);
    const reference = nested(write, 1);
    const values = localValues.get(first(reference, 1));
    if (values) {
      const value = nested(write, 2);
      values[text(reference, 2)] = value.has(3) ? first(value, 3) === 1 : first(value, 2);
      return message(2, uint(1, 1));
    }
    assert.equal(first(reference, 1), sensor);
    assert.equal(first(reference, 3), 2);
    const [field] = text(reference, 2).split("@");
    if (rejectWrites.includes(field)) return message(2);
    const value = nested(write, 2);
    // The firmware rejects a value of another type.
    assert.equal(value.has(3), typeof sensorValues[field] === "boolean");
    sensorValues[field] = value.has(3) ? first(value, 3) === 1 : first(value, 2);
    persisted.push(field);
    return message(2);
  }

  const receive = frameDecoder((bytes) => {
    const envelope = decode(bytes);
    const id = first(envelope, 1);
    const reply = (tag, payload) => send(message(1, [...uint(1, id), ...message(tag, payload)]));
    if (envelope.has(3)) {
      assert.equal(first(nested(envelope, 3), 4), 1);
      resets.push("stored");
      reply(3, uint(4, resetResult));
      return;
    }
    if (envelope.has(5)) {
      const request = nested(envelope, 5);
      if (request.has(5)) {
        resets.push("keymap");
        reply(5, uint(5, 1));
        return;
      }
      if (request.has(1)) {
        const layer = (id, name, key) => message(1, [...uint(1, id), ...string(2, name), ...message(3, key)]);
        reply(5, message(1, [
          ...layer(0, baseName, [...sint(1, baseKey.behaviorId), ...uint(2, baseKey.param1)]),
          ...layer(6, "SCROLL_MACRO", []),
          ...uint(3, 20),
        ]));
      } else if (request.has(6)) {
        reply(5, message(6, message(2, [
          ...string(1, "Default Layout"),
          ...message(2, [...sint(1, 100), ...sint(2, 100), ...sint(3, -22), ...sint(5, -1500)]),
        ])));
      } else if (request.has(3)) {
        reply(5, uint(3, 0));
      } else if (request.has(12)) {
        const rename = nested(request, 12);
        assert.equal(first(rename, 1), 0);
        baseName = text(rename, 2);
        reply(5, uint(12, 0));
      } else if (request.has(2)) {
        const change = nested(request, 2);
        assert.equal(first(change, 1), 0);
        assert.equal(first(change, 2), 0);
        const key = nested(change, 3);
        baseKey = { behaviorId: zigzag(first(key, 1)), param1: first(key, 2), param2: first(key, 3) };
        reply(5, uint(2, 0));
      } else {
        assert.equal(first(request, 4), 1);
        persisted.push("keymap");
        reply(5, message(4, uint(1, 1)));
      }
      return;
    }
    if (envelope.has(4)) {
      const request = nested(envelope, 4);
      if (request.has(1)) reply(4, message(1, uint(1, 7)));
      else {
        assert.equal(first(nested(request, 2), 1), 7);
        reply(4, message(2, [
          ...uint(1, 7), ...string(2, "Key Press"),
          ...message(3, message(1, [...string(1, "Key"), ...message(5)])),
        ]));
      }
      return;
    }
    const request = nested(envelope, custom);
    if (request.has(1)) {
      const entries = [[rip, "cormoran_rip"], [settings, "cormoran_custom_settings"], [sensor, "cormoran__pmw3610"]];
      if (scrollLayers) entries.push([trackball, "rokibo__trackball"]);
      if (displayValues) entries.push([display, "rokibo__display"]);
      if (touchpadValues) entries.push([touchpad, "ihiroky__virtual_touchpad"]);
      if (connection) entries.push([bluetooth, "cormoran_ble"]);
      if (comboHandler) entries.push([comboSubsystem, "cormoran__runtime_combo"]);
      if (behaviorHandler) entries.push([behaviorSubsystem, "ihiroky__runtime_behaviors"]);
      if (macroHandler) entries.push([macroSubsystem, "cormoran__runtime_macro"]);
      reply(custom, message(1, entries.flatMap(([index, name]) =>
        message(1, [...uint(1, index), ...string(2, name)]))));
      return;
    }
    const call = nested(request, 2);
    const index = first(call, 1);
    reply(custom, message(2, customBody(index, readRequest(index, nested(call, 2)))));
  });

  return {
    readable: new ReadableStream({ start(controller) { output = controller; } }),
    writable: new WritableStream({ write: receive }),
    persisted,
    resets,
    async open() {},
    async close() {},
  };
}

test("reads and changes connection settings using firmware profile indices", async () => {
  const device = await RokiboDevice.open(mockPort({ connection: true }), () => {});
  try {
    assert.equal(device.supportsConnectionSettings, true);
    const initial = await device.readConnectionSettings();
    assert.equal(initial.priority, "usb");
    assert.deepEqual(initial.profiles.map(({ index }) => index), [0, 2]);
    assert.equal(initial.profiles[0].name, "Laptop");
    assert.equal(initial.profiles[0].connected, true);

    await device.setProfileName(0, "作業用");
    await device.switchProfile(2);
    await device.setOutputPriority("ble");
    const changed = await device.readConnectionSettings();
    assert.equal(changed.priority, "ble");
    assert.equal(changed.profiles[0].name, "作業用");
    assert.equal(changed.profiles[1].active, true);

    await device.unpairProfile(0);
    const unpaired = await device.readConnectionSettings();
    assert.equal(unpaired.profiles[0].open, true);
    await assert.rejects(device.setProfileName(0, "Laptop"), /拒否/);
  } finally {
    await device.close();
  }
});

test("escapes framing bytes across serial chunks", () => {
  const payload = [0xab, 0xac, 0xad, 0x55];
  const received = [];
  const feed = frameDecoder((bytes) => received.push([...bytes]));
  for (const byte of frame(payload)) feed([byte]);
  assert.deepEqual(received, [payload]);
});

test("discovers subsystem indices and saves the everyday settings", async () => {
  const port = mockPort();
  const device = await RokiboDevice.open(port, () => {});
  try {
    const initial = await device.read();
    assert.deepEqual(initial.layers.map(({ id }) => id), [0, 6]);
    assert.equal(initial.sensor.get("cpi").value, 600);
    assert.equal(initial.scrollLayers.value, 64);
    const result = await device.save(initial, new Map([
      ["cpi", 800], ["mouse", 1.25], ["scrollLayers", 0], ["scroll", 0.75],
    ]));
    assert.deepEqual([...result.values()], [null, null, null, null]);
    assert.deepEqual(port.persisted, ["cpi", "scaling", "scrollLayers", "scaling"]);

    const actual = await device.read();
    assert.equal(actual.sensor.get("cpi").value, 800);
    assert.equal(actual.scrollLayers.value, 0);
    assert.deepEqual(actual.processors.get("mouse"), { id: 1, multiplier: 5, divisor: 4 });
    assert.deepEqual(actual.processors.get("scroll"), { id: 0, multiplier: 3, divisor: 4 });

    const selected = (1 << 0) | (1 << 6);
    const updated = await device.save(actual, new Map([["scrollLayers", selected]]));
    assert.equal(updated.get("scrollLayers"), null);
    assert.equal((await device.read()).scrollLayers.value, selected);
  } finally {
    await device.close();
  }
});

test("stores the trackball settings in one request when the firmware has Apply", async () => {
  const port = mockPort({ apply: true });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const initial = await device.read();
    assert.deepEqual(initial.processors.get("mouse"), { multiplier: 1, divisor: 1 });
    const result = await device.save(initial, new Map([
      ["cpi", 800], ["mouse", 1.25], ["scrollLayers", 0], ["scroll", 0.75],
    ]));
    assert.deepEqual([...result], [["cpi", null], ["mouse", null], ["scrollLayers", null], ["scroll", null]]);
    assert.deepEqual(port.persisted, ["cpi", "apply"]);

    const actual = await device.read();
    assert.equal(actual.scrollLayers.value, 0);
    assert.deepEqual(actual.processors.get("mouse"), { multiplier: 5, divisor: 4 });
    assert.deepEqual(actual.processors.get("scroll"), { multiplier: 3, divisor: 4 });

    await device.save(actual, new Map([["scroll", 2]]));
    const last = await device.read();
    assert.equal(last.scrollLayers.value, 0);
    assert.deepEqual(last.processors.get("mouse"), { multiplier: 5, divisor: 4 });
    assert.deepEqual(last.processors.get("scroll"), { multiplier: 2, divisor: 1 });
  } finally {
    await device.close();
  }
});

test("reports one Apply error for every changed trackball field", async () => {
  for (const [code, expected] of [[3, /読み直してください/], [4, /未保存/], [5, /device error/]]) {
    const port = mockPort({ apply: true, applyError: code });
    const device = await RokiboDevice.open(port, () => {});
    try {
      const result = await device.save(await device.read(), new Map([["cpi", 800], ["mouse", 2], ["scrollLayers", 1]]));
      assert.equal(result.get("cpi"), null);
      assert.match(result.get("mouse"), expected);
      assert.equal(result.get("scrollLayers"), result.get("mouse"));
      assert.deepEqual(port.persisted, ["cpi"]);
    } finally {
      await device.close();
    }
  }
});

test("drops changes left unsaved on the device only after confirmation", async () => {
  const port = mockPort({ apply: true, unsavedMask: 1 });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const initial = await device.read();
    const changes = new Map([["mouse", 2], ["scroll", 3]]);
    let asked = 0;
    const declined = await device.save(initial, changes, () => { asked++; return false; });
    assert.match(declined.get("mouse"), /未保存/);
    assert.equal(asked, 1);
    assert.deepEqual(port.persisted, []);

    const accepted = await device.save(initial, changes, () => true);
    assert.deepEqual([...accepted.values()], [null, null]);
    assert.deepEqual(port.persisted, ["discard", "apply"]);
    assert.equal((await device.read()).processors.get("mouse").multiplier, 2);
  } finally {
    await device.close();
  }
});

test("does not overwrite a stored value that differs from the snapshot after discarding", async () => {
  const port = mockPort({ apply: true, unsavedMask: 1 });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const stale = await device.read();
    stale.processors.get("mouse").multiplier = 5;
    const result = await device.save(stale, new Map([["mouse", 2]]), () => true);
    assert.match(result.get("mouse"), /読み直して/);
    assert.deepEqual(port.persisted, ["discard"]);
  } finally {
    await device.close();
  }
});

test("loads the existing settings on a version without scroll layer editing", async () => {
  const device = await RokiboDevice.open(mockPort({ scrollLayers: false }), () => {});
  try {
    const data = await device.read();
    assert.equal(data.scrollLayers, null);
    assert.equal(data.scrollLayerError, undefined);
    assert.equal(data.sensor.get("cpi").value, 600);
    assert.equal(data.processors.size, 2);
  } finally {
    await device.close();
  }
});

test("keeps other trackball controls available when the scroll layer mask cannot be read", async () => {
  const device = await RokiboDevice.open(mockPort({ failScrollLayerRead: true }), () => {});
  try {
    const data = await device.read();
    assert.equal(data.scrollLayers, null);
    assert.match(data.scrollLayerError, /read failed/);
    assert.equal(data.sensor.get("cpi").value, 600);
    assert.equal(data.processors.size, 2);
  } finally {
    await device.close();
  }
});

test("fetches sensor settings lost from the list, then saves them one at a time", async () => {
  const port = mockPort({ dropFromList: ["rest2_sample_ms"], rejectWrites: ["rest3_sample_ms"] });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const initial = await device.read();
    assert.equal(initial.sensor.size, 9);
    assert.equal(initial.sensor.get("report_interval_min_ms").value, 8);
    assert.equal(initial.sensor.get("rest2_sample_ms").value, 100);
    const result = await device.save(initial, new Map([
      ["report_interval_min_ms", 0], ["rest2_sample_ms", 200], ["rest3_sample_ms", 600],
    ]));
    assert.equal(result.get("report_interval_min_ms"), null);
    assert.equal(result.get("rest2_sample_ms"), null);
    assert.match(result.get("rest3_sample_ms"), /受け付けません/);
    assert.deepEqual(port.persisted, ["report_interval_min_ms", "rest2_sample_ms"]);
    assert.equal((await device.read()).sensor.get("report_interval_min_ms").value, 0);
  } finally {
    await device.close();
  }
});

test("turns the sensor's RUN mode hold on and off", async () => {
  const port = mockPort({ dropFromList: ["force_awake"] });
  const device = await RokiboDevice.open(port, () => {});
  try {
    let data = await device.read();
    assert.equal(data.sensor.get("force_awake").value, false);
    for (const value of [true, false]) {
      const result = await device.save(data, new Map([["force_awake", value]]));
      assert.equal(result.get("force_awake"), null);
      data = await device.read();
      assert.equal(data.sensor.get("force_awake").value, value);
    }
    assert.deepEqual(port.persisted, ["force_awake", "force_awake"]);
  } finally {
    await device.close();
  }
});

test("reads the other sensor settings without a long wait when the driver has no RUN mode hold", async () => {
  const device = await RokiboDevice.open(mockPort({ forceAwake: false }), () => {});
  try {
    const start = performance.now();
    const data = await device.read();
    assert.ok(performance.now() - start < 4000);
    assert.equal(data.sensor.size, 8);
    assert.equal(data.sensor.has("force_awake"), false);
  } finally {
    await device.close();
  }
});

test("stops writing sensor settings once the sensor no longer answers", async () => {
  let silent = false;
  const port = mockPort({ silentSensor: () => silent });
  port.requestTimeout = 50;
  const device = await RokiboDevice.open(port, () => {});
  try {
    const initial = await device.read();
    silent = true;
    const result = await device.save(initial, new Map([["cpi", 800], ["run_downshift_ms", 256], ["mouse", 2]]));
    assert.match(result.get("cpi"), /取得できません/);
    assert.match(result.get("run_downshift_ms"), /取得できません/);
    assert.equal(result.get("mouse"), null);
    assert.deepEqual(port.persisted, ["cpi", "scaling"]);
    const data = await device.read();
    assert.equal(data.sensor.size, 0);
    assert.equal(data.processors.size, 2);
  } finally {
    await device.close();
  }
});

test("reads and saves the display settings of an IPS dongle", async () => {
  const displayValues = { auto_off_seconds: 15, logo_ms: 3000, battery_good: 50, battery_low: 20, layout_us: false };
  const device = await RokiboDevice.open(mockPort({ displayValues }), () => {});
  try {
    assert.equal(device.supportsDisplaySettings, true);
    assert.deepEqual(await device.readDisplaySettings(), displayValues);
    await device.saveDisplaySettings(new Map([["auto_off_seconds", 0], ["layout_us", true]]));
    assert.deepEqual(await device.readDisplaySettings(), {
      auto_off_seconds: 0, logo_ms: 3000, battery_good: 50, battery_low: 20, layout_us: true,
    });
  } finally {
    await device.close();
  }

  const plain = await RokiboDevice.open(mockPort(), () => {});
  assert.equal(plain.supportsDisplaySettings, false);
  await plain.close();
});

test("reads and saves the virtual touchpad settings", async () => {
  const touchpadValues = {
    scroll_scale_percent: 400, swipe_scale_percent: 800, zoom_counts: 400,
    invert_x: true, invert_y: true, invert_zoom: false,
    start_threshold: 8, min_contact_ms: 350, settle_ms: 80, settle_max_ms: 1000,
    coast_speed: 70, coast_drop_percent: 80, coast_boost_percent: 100, coast_stop: 100, coast_ms: 0, inertia_ms: 3000,
  };
  const initial = { ...touchpadValues };
  const device = await RokiboDevice.open(mockPort({ touchpadValues }), () => {});
  try {
    assert.equal(device.supportsTouchpadSettings, true);
    assert.deepEqual(await device.readTouchpadSettings(), initial);
    const changes = { scroll_scale_percent: 300, swipe_scale_percent: 900, zoom_counts: 1200, invert_x: false, coast_speed: 0, coast_ms: 900 };
    await device.saveTouchpadSettings(new Map(Object.entries(changes)));
    assert.deepEqual(await device.readTouchpadSettings(), { ...initial, ...changes });
  } finally {
    await device.close();
  }

  const plain = await RokiboDevice.open(mockPort(), () => {});
  assert.equal(plain.supportsTouchpadSettings, false);
  await plain.close();
});

test("resets stored settings, then makes the modules load the defaults", async () => {
  const comboHandler = (data) => {
    assert.ok(data.has(10));
    port.resets.push("combos");
    return message(4);
  };
  const port = mockPort({ comboHandler });
  const device = await RokiboDevice.open(port, () => {});
  try {
    await device.resetSettings();
    assert.deepEqual(port.resets, ["stored", "keymap", "scaling", "combos"]);
  } finally {
    await device.close();
  }
});

test("leaves applying the defaults to firmware that does so itself", async () => {
  for (const [apply, resets] of [[1, ["stored", "keymap", "scaling"]], [2, ["stored"]]]) {
    const port = mockPort({ apply, unsavedMask: 0 });
    const device = await RokiboDevice.open(port, () => {});
    try {
      assert.equal(await device.resetSettings(), apply === 2);
      assert.deepEqual(port.resets, resets);
    } finally {
      await device.close();
    }
  }
});

test("reports whether a failed reset has erased the stored settings", async () => {
  for (const [options, message, resets] of [
    [{ resetResult: 0 }, /初期化を完了できませんでした/, ["stored"]],
    [{ failDiscard: true }, /消去しましたが.*再起動/, ["stored", "keymap", "scaling"]],
  ]) {
    const port = mockPort(options);
    const device = await RokiboDevice.open(port, () => {});
    try {
      await assert.rejects(device.resetSettings(), message);
      assert.deepEqual(port.resets, resets);
    } finally {
      await device.close();
    }
  }
});

test("restores the original ratio if the second RPC fails", async () => {
  const device = await RokiboDevice.open(mockPort({ failFirstMultiplier: true }), () => {});
  try {
    const result = await device.save(await device.read(), new Map([["mouse", 1.25]]));
    assert.equal(result.get("mouse"), "write failed");
    assert.deepEqual((await device.read()).processors.get("mouse"), {
      id: 1, multiplier: 1, divisor: 1,
    });
  } finally {
    await device.close();
  }
});

test("loads key geometry and behavior metadata, then saves and reads back keymap edits", async () => {
  const port = mockPort();
  const device = await RokiboDevice.open(port, () => {});
  try {
    const { layers, layout, behaviors, maxLayerNameLength } = await device.keymapEditor();
    assert.equal(layout.keys[0].x, -22);
    assert.equal(layout.keys[0].rotation, -1500);
    assert.equal(behaviors.get(7).sets[0][0][0].kind, "hid");
    assert.equal(maxLayerNameLength, 20);
    const binding = { behaviorId: 7, param1: 0x0207001e, param2: 0 };
    const saved = await device.saveKeymap(
      [{ layerId: 0, position: 0, original: layers[0].bindings[0], binding }],
      [{ layerId: 0, original: "Base", name: "Typing" }],
    );
    assert.equal(saved[0].name, "Typing");
    assert.deepEqual(saved[0].bindings[0], binding);
    assert.deepEqual(port.persisted, ["keymap"]);
  } finally {
    await device.close();
  }
});

function comboPort({ rejectName = false, brokenSlot } = {}) {
  let slot;
  let timeout = 50;
  let name = "";
  const calls = [];
  const port = mockPort({
    comboHandler(request) {
      const [tag] = request.keys();
      calls.push(tag);
      const fields = nested(request, tag);
      if (tag === 6) {
        return message(5, message(1, [...uint(1, timeout), ...uint(3, 8)]));
      }
      if (tag === 2) {
        const index = first(fields, 1, 0);
        const failed = (errno) => message(1, string(1, `Runtime combo request failed: -${errno}`));
        if (index === brokenSlot) return failed(19);
        // A freed slot is an empty combo; one that was never written has no entry.
        if (!slot || index !== first(slot, 1, 0)) return index < 4 ? message(3, message(1, uint(1, index))) : failed(2);
        return message(3, message(1, [
          ...uint(1, index), ...string(2, name),
          // Firmware packs repeated positions into one length-delimited field.
          ...message(3, repeatedUint(slot, 2).flatMap((value) => uint(1, value).slice(1))),
          ...message(4, first(slot, 3)), ...uint(6, first(slot, 5)),
          ...uint(8, first(slot, 7)), ...uint(9, first(slot, 9)),
          ...uint(10, first(slot, 10)), ...uint(11, first(slot, 11)), ...uint(12, 3),
        ]));
      }
      if (tag === 3) {
        assert.equal(first(fields, 8, 0), 0);
        slot = fields;
      } else if (tag === 4) {
        assert.equal(first(fields, 3, 0), 0);
        if (rejectName) return message(1, string(1, "name rejected"));
        name = text(fields, 2);
      } else if (tag === 10 || tag === 12) {
        if (tag === 12 && first(fields, 1, 0) === brokenSlot) brokenSlot = undefined;
        else slot = undefined;
      } else if (tag === 7) {
        timeout = first(fields, 1);
      }
      return message(4, uint(1, 1));
    },
  });
  return { port, calls };
}

// Global settings, then each of the 8 slots.
const reads = [6, 2, 2, 2, 2, 2, 2, 2, 2];

const comboDraft = {
  index: 0, name: "コンボ", positions: [0, 32], binding: { behaviorId: 7, param1: 0x70004, param2: 0 },
  layerMask: 0x80000000, enabled: true, timeout: 50, priorIdle: 125, slowRelease: 2, source: 3,
};

test("stages combo content, name and global changes, persists once, and reads back packed positions", async () => {
  const { port, calls } = comboPort();
  const device = await RokiboDevice.open(port, () => {});
  try {
    assert.equal(device.supportsCombos, true);
    const baseline = await device.readCombos();
    const globals = { ...baseline.globals, timeout: 60 };
    const saved = await device.saveCombos(baseline, { globals, combos: [comboDraft] });
    assert.deepEqual(saved.combos, [comboDraft]);
    assert.equal(saved.globals.timeout, 60);
    assert.deepEqual(calls, [...reads, ...reads, 3, 4, 7, 9, ...reads]);
    const deleted = await device.saveCombos(saved, { globals, combos: [] });
    assert.deepEqual(deleted.combos, []);
    assert.deepEqual(calls.slice(-20), [...reads, 9, 12, ...reads]);
  } finally {
    await device.close();
  }
});

test("keeps a combo whose behavior is missing in its slot, and deletes it without touching the others", async () => {
  const { port } = comboPort({ brokenSlot: 2 });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const baseline = await device.readCombos();
    assert.deepEqual(baseline.combos.map(({ index, positions, binding }) => [index, positions, binding.behaviorId]), [[2, [], -1]]);
    const added = await device.saveCombos(baseline, { ...baseline, combos: [comboDraft, ...baseline.combos] });
    assert.deepEqual(added.combos, [comboDraft, ...baseline.combos]);
    const cleaned = await device.saveCombos(added, { ...added, combos: [comboDraft] });
    assert.deepEqual(cleaned.combos, [comboDraft]);
  } finally {
    await device.close();
  }
});

test("discards staged combo changes when a later write fails", async () => {
  const { port, calls } = comboPort({ rejectName: true });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const baseline = await device.readCombos();
    await assert.rejects(device.saveCombos(baseline, { ...baseline, combos: [comboDraft] }), /name rejected/);
    assert.deepEqual(calls.slice(-3), [3, 4, 10]);
    assert.deepEqual(await device.readCombos(), baseline);
  } finally {
    await device.close();
  }
});

const holdTapRules = (term) => message(1, [
  ...uint(2, term), ...sint(3, 200), ...sint(4, -1), ...uint(9, 1), ...uint(10, 1),
]);
const binding = (id, param1) => [...uint(1, id), ...uint(2, param1)];

// Mirrors modules/zmk-module-runtime-behaviors: rules change in RAM until Save.
// 4 is a hold-tap; 8 (mod-morph) and 12 (tap dance) hold definitions addressed by ID.
function behaviorPort({ rejectWrite = false, apply = false, failApply = () => 0, loseAnswer = false } = {}) {
  const holdTap = holdTapRules(200);
  const stored = new Map([
    ["8:0", message(2, [...message(1, binding(7, 1)), ...message(2, binding(7, 8)), ...uint(3, 1)])],
    ["12:2", message(3, [...uint(1, 200), ...message(2, binding(3, 0))])],
  ]);
  const staged = new Map();
  const storedNames = new Map();
  const stagedNames = new Map();
  const calls = [];
  const rulesOf = (key) => staged.has(key) ? staged.get(key) : stored.get(key);
  const describe = (key) => {
    const [id, definition] = key.split(":").map(Number);
    const custom = rulesOf(key);
    const rules = custom ?? (id === 4 ? holdTap : undefined);
    const name = (stagedNames.has(key) ? stagedNames.get(key) : storedNames.get(key)) ?? "";
    return message(3, [
      ...uint(1, id), ...uint(2, custom || (rules && name) ? 1 : 0),
      ...uint(3, staged.has(key) || stagedNames.has(key) ? 1 : 0), ...uint(4, id === 4 ? 1 : 0),
      ...(rules ? message(6, rules) : []), ...string(7, name), ...uint(8, definition),
      ...(apply ? uint(9, revisionOf(key)) : []),
    ]);
  };
  const revisionOf = (key) => [...(rulesOf(key) ?? []), ...new TextEncoder().encode(storedNames.get(key) ?? "")]
    .reduce((sum, byte) => (Math.imul(sum, 31) + byte) >>> 0, 0xf0000000);
  const applyRequest = (body) => {
    const key = keyOf(body, 2);
    const code = failApply(key);
    if (code) return message(1, [...string(1, "refused"), ...uint(2, code)]);
    if (staged.has(key) || stagedNames.has(key)) return message(1, uint(2, 4));
    if (first(body, 3) !== revisionOf(key)) return message(1, uint(2, 3));
    if (first(body, 6)) {
      stored.delete(key);
      storedNames.delete(key);
    } else {
      if (body.has(4)) stored.set(key, [...first(body, 4)]);
      if (body.has(5)) storedNames.set(key, text(body, 5));
    }
    return describe(key);
  };
  const definitionSet = (id, kind, bindings) => message(2, [
    ...uint(1, id), ...uint(2, kind), ...uint(3, 4), ...uint(4, bindings),
    ...message(5, [0, 1, 2, 3].filter((definition) => rulesOf(`${id}:${definition}`))),
  ]);
  const keyOf = (body, field) => `${first(body, 1)}:${first(body, field, 0)}`;
  const port = mockPort({
    behaviorHandler(data) {
      const [tag] = data.keys();
      const body = nested(data, tag);
      calls.push(tag);
      if (tag === 1) return message(2, [...uint(1, 4), ...definitionSet(8, 0, 0), ...definitionSet(12, 1, 5), ...(apply ? uint(3, 1) : [])]);
      if (tag === 8) {
        const answer = applyRequest(body);
        return loseAnswer ? message(9) : answer;
      }
      if (tag === 2) return describe(keyOf(body, 2));
      if (tag === 3) {
        if (rejectWrite) return message(1, string(1, "write rejected"));
        staged.set(keyOf(body, 3), [...first(body, 2)]);
        return describe(keyOf(body, 3));
      }
      if (tag === 4) {
        staged.set(keyOf(body, 2), null);
        stagedNames.set(keyOf(body, 2), "");
        return describe(keyOf(body, 2));
      }
      if (tag === 7) {
        stagedNames.set(keyOf(body, 3), text(body, 2));
        return describe(keyOf(body, 3));
      }
      if (tag === 5) {
        for (const [key, rules] of staged) rules ? stored.set(key, rules) : stored.delete(key);
        for (const [key, name] of stagedNames) name ? storedNames.set(key, name) : storedNames.delete(key);
      }
      staged.clear();
      stagedNames.clear();
      return message(4);
    },
  });
  return { port, calls, stored, storedNames, staged };
}

test("encodes runtime behavior rules in the module protobuf layout", () => {
  const holdTap = decodeBehavior(decode([
    ...uint(1, 4), ...uint(4, 1), ...message(6, holdTapRules(200)),
  ]));
  assert.equal(holdTap.kind, "hold-tap");
  assert.equal(holdTap.key, "4");
  assert.equal(holdTap.fixedBindings, true);
  assert.equal(holdTap.quickTapMs, 200);
  assert.equal(holdTap.requirePriorIdleMs, -1);
  assert.deepEqual(decodeBehavior(decode([...uint(1, 4), ...uint(4, 1), ...message(6, encodeRules(holdTap))])), holdTap);

  const dance = { kind: "tap-dance", behaviorId: 300, capacity: 5, tappingTermMs: 250, customized: false,
    bindings: [{ behaviorId: 1, param1: 0x02070004, param2: 0 }, { behaviorId: 3, param1: 0, param2: 0 }] };
  const decoded = decodeBehavior(decode([...uint(1, 300), ...message(6, encodeRules(dance)), ...uint(8, 3)]), 5);
  assert.equal(decoded.key, "300:3");
  assert.equal(decoded.definitionId, 3);
  assert.equal(decoded.behaviorId, 300);
  assert.equal(decoded.capacity, 5);
  assert.equal(decoded.tappingTermMs, 250);
  assert.deepEqual(decoded.bindings, dance.bindings);
});

test("lists runtime behaviors, stages changed ones, saves once and reads back", async () => {
  const { port, calls, stored } = behaviorPort();
  const device = await RokiboDevice.open(port, () => {});
  try {
    assert.equal(device.supportsRuntimeBehaviors, true);
    const original = await device.readBehaviorSettings();
    assert.deepEqual(original.map(({ key }) => key), ["4", "8:0", "8:1", "8:2", "8:3", "12:0", "12:1", "12:2", "12:3"]);
    assert.deepEqual(original.filter(({ customized }) => customized).map(({ key }) => key), ["8:0", "12:2"]);
    assert.equal(original[7].capacity, 5);
    assert.deepEqual(original[1].morph, { behaviorId: 7, param1: 8, param2: 0 });
    const draft = original.map((entry) => entry.kind === "hold-tap" ? { ...entry, tappingTermMs: 180, customized: true } : entry);
    const saved = await device.saveBehaviorSettings(original, draft);
    assert.equal(saved[0].tappingTermMs, 180);
    assert.equal(saved[0].customized, true);
    assert.equal(saved[0].unsaved, false);
    assert.deepEqual(calls, [1, 2, 2, 2, 1, 1, 2, 2, 2, 3, 5, 1, 2, 2, 2]);
    assert.equal(stored.size, 3);

    const reset = await device.saveBehaviorSettings(saved, saved.map((entry) => entry.kind === "hold-tap" ? { ...entry, reset: true } : entry));
    assert.equal(reset[0].customized, false);
    assert.equal(reset[0].tappingTermMs, 200);
    assert.equal(stored.size, 2);
  } finally {
    await device.close();
  }
});

test("saves a name without rewriting rules, and creates and deletes a definition", async () => {
  const { port, calls, stored, storedNames } = behaviorPort();
  const device = await RokiboDevice.open(port, () => {});
  try {
    const original = await device.readBehaviorSettings();
    assert.equal(original[0].name, "");
    calls.length = 0;
    const named = await device.saveBehaviorSettings(original, original.map((entry) =>
      entry.kind === "hold-tap" ? { ...entry, name: "親指 Ctrl", customized: true } : entry));
    assert.deepEqual(calls.filter((tag) => tag >= 3), [7, 5]);
    assert.equal(named[0].name, "親指 Ctrl");
    assert.equal(named[0].customized, true);
    assert.equal(stored.size, 2);

    calls.length = 0;
    const bindings = [{ behaviorId: 1, param1: 0x70004, param2: 0 }];
    const added = await device.saveBehaviorSettings(named, named.map((entry) =>
      entry.key === "12:0" ? { ...entry, bindings, name: "Tap Dance 1", added: true, customized: true } : entry));
    assert.deepEqual(calls.filter((tag) => tag >= 3), [3, 7, 5]);
    const created = added.find(({ key }) => key === "12:0");
    assert.equal(created.customized, true);
    assert.equal(created.name, "Tap Dance 1");
    assert.deepEqual(created.bindings, bindings);

    const removed = await device.saveBehaviorSettings(added, added.map((entry) => ({ ...entry, reset: entry.key === "12:0" })));
    assert.equal(removed.find(({ key }) => key === "12:0").customized, false);
    assert.deepEqual([...stored.keys()], ["8:0", "12:2"]);
    assert.deepEqual([...storedNames.keys()], ["4:0"]);
  } finally {
    await device.close();
  }
});

test("hides only certainly unused free slots and applies stored names", () => {
  const layers = [{ bindings: [{ behaviorId: 4, param1: 1 }, { behaviorId: 12, param1: 3 }] }];
  const used = usedBehaviorKeys({
    layers,
    combos: { combos: [{ binding: { behaviorId: 12, param1: 1 } }] },
    macros: [{ steps: [{ type: "tap", binding: { behaviorId: 1, param1: 0 } }, { type: "delay", ms: 10 }] }],
  });
  for (const key of ["1", "4", "12:1", "12:3"]) assert.equal(used.has(key), true);
  const entry = (behaviorId, extra = {}) =>
    ({ key: String(behaviorId), behaviorId, customized: false, fixedBindings: false, name: "", ...extra });
  const dance = (definitionId, extra = {}) =>
    entry(12, { key: `12:${definitionId}`, kind: "tap-dance", definitionId, ...extra });
  assert.equal(isUnused(entry(10), used), true);
  assert.equal(isUnused(entry(10, { customized: true }), used), false);
  assert.equal(isUnused(entry(4), used), false);
  assert.equal(isUnused(entry(10), null), false);
  assert.equal(isFreeSlot(entry(5, { fixedBindings: true }), used), false);
  assert.equal(isFreeSlot(dance(0), used), true);
  // Deleted, but a key still refers to it: a new definition must not take the ID.
  assert.equal(isFreeSlot(dance(3), used), false);

  const behaviors = new Map([10, 11, 5, 12, 8].map((id) => [id, { id, name: `DT ${id}` }]));
  applyRuntimeBehaviors(behaviors, [
    entry(10), entry(11, { name: "Thumb", customized: true }), entry(5, { fixedBindings: true }),
    dance(0), dance(1, { customized: true, name: "Esc" }), dance(2, { customized: true }), dance(3),
    entry(8, { key: "8:0", kind: "mod-morph", definitionId: 0 }),
  ], used);
  assert.deepEqual([10, 11, 5].map((id) => behaviors.get(id)).map(({ name, deviceName, hidden }) => [name, deviceName, hidden]), [
    ["DT 10", "DT 10", true], ["Thumb", "DT 11", false], ["DT 5", "DT 5", false],
  ]);
  assert.equal(behaviors.get(8).hidden, true);
  assert.equal(behaviors.get(12).hidden, false);
  assert.deepEqual(behaviors.get(12).sets[0][0].map(({ name, value }) => [name, value]), [
    ["Esc", 1], ["Tap Dance 2", 2], ["未定義 (ID 3)", 3],
  ]);
  assert.deepEqual(bindingLabel({ behaviorId: 12, param1: 1, param2: 0 }, behaviors.get(12), [], {}),
    { primary: "Esc", secondary: "DT 12" });
});

test("offers macros by name, and keeps referenced slots without a macro", () => {
  const behaviors = () => new Map([[13, { id: 13, name: "Runtime Macro", sets: [[[{ kind: "range", min: 0, max: 3 }], []]] }]]);
  const choices = (map) => map.get(13).sets[0][0].map(({ name, value }) => [name, value]);
  const macros = { maxEntries: 4, macros: [{ slot: 1, name: "fzf", steps: [] }] };
  const used = usedBehaviorKeys({ layers: [{ bindings: [{ behaviorId: 13, param1: 3 }] }] });
  const applied = applyMacros(behaviors(), macros, used);
  assert.deepEqual(choices(applied), [["fzf", 1], ["未定義 (スロット 3)", 3]]);
  assert.deepEqual(bindingLabel({ behaviorId: 13, param1: 1, param2: 0 }, applied.get(13), [], {}),
    { primary: "fzf", secondary: "Runtime Macro" });
  assert.equal(choices(applyMacros(behaviors(), macros, null)).length, 4);
  assert.equal(applyMacros(behaviors(), { maxEntries: 4, macros: [] }, new Set()).get(13).hidden, true);
});

test("discards staged runtime behavior writes when the device rejects one", async () => {
  const { port, calls } = behaviorPort({ rejectWrite: true });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const original = await device.readBehaviorSettings();
    const draft = original.map((entry) => entry.key === "12:2" ? { ...entry, tappingTermMs: 300, customized: true } : entry);
    await assert.rejects(device.saveBehaviorSettings(original, draft), /write rejected/);
    assert.deepEqual(calls.slice(-2), [3, 6]);
  } finally {
    await device.close();
  }
});

const editHoldTap = (change) => (entry) => entry.kind === "hold-tap" ? { ...entry, customized: true, ...change } : entry;

test("stores each changed behavior with one request", async () => {
  const { port, calls, stored, storedNames } = behaviorPort({ apply: true });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const original = await device.readBehaviorSettings();
    calls.length = 0;
    const bindings = [{ behaviorId: 1, param1: 0x70004, param2: 0 }];
    const saved = await device.saveBehaviorSettings(original, original.map((entry) => {
      if (entry.key === "12:0") return { ...entry, bindings, name: "Dance", added: true, customized: true };
      if (entry.key === "8:0") return { ...entry, reset: true };
      return editHoldTap({ tappingTermMs: 180, name: "Thumb" })(entry);
    }));
    assert.deepEqual(calls, [1, 2, 2, 2, 8, 8, 8]);
    assert.deepEqual([...stored.keys()], ["12:2", "4:0", "12:0"]);
    assert.deepEqual([...storedNames], [["4:0", "Thumb"], ["12:0", "Dance"]]);
    const byKey = new Map(saved.map((entry) => [entry.key, entry]));
    assert.equal(byKey.get("4").tappingTermMs, 180);
    assert.deepEqual(byKey.get("12:0").bindings, bindings);
    assert.equal(byKey.get("8:0").customized, false);
    assert.equal(byKey.get("8:0").kind, "mod-morph");

    calls.length = 0;
    await device.saveBehaviorSettings(saved, saved.map(editHoldTap({ name: "" })));
    assert.deepEqual(calls, [1, 2, 8]);
    assert.equal(storedNames.get("4:0"), "");
    assert.ok(stored.has("4:0"));
  } finally {
    await device.close();
  }
});

test("reports which behaviors were stored when a later one fails", async () => {
  const { port, stored } = behaviorPort({ apply: true, failApply: (key) => key === "12:2" ? 6 : 0 });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const original = await device.readBehaviorSettings();
    const draft = original.map((entry) => entry.key === "12:2" ? { ...entry, tappingTermMs: 300 } : editHoldTap({ tappingTermMs: 180 })(entry));
    await assert.rejects(device.saveBehaviorSettings(original, draft), (error) => {
      assert.match(error.message, /2件のうち1件を保存.*元の値のまま/);
      assert.deepEqual([...error.saved.keys()], ["4"]);
      return true;
    });
    assert.ok(stored.has("4:0"));
  } finally {
    await device.close();
  }
});

test("asks before discarding behaviors staged by another client, and ignores unrelated ones", async () => {
  const { port, calls, stored, staged } = behaviorPort({ apply: true });
  const device = await RokiboDevice.open(port, () => {});
  try {
    let original = await device.readBehaviorSettings();
    const other = stored.get("12:2");
    staged.set("12:2", other);
    original = await device.saveBehaviorSettings(original, original.map(editHoldTap({ tappingTermMs: 180 })));
    assert.equal(staged.size, 1);

    staged.set("4:0", holdTapRules(150));
    const draft = original.map(editHoldTap({ tappingTermMs: 190 }));
    await assert.rejects(device.saveBehaviorSettings(original, draft), /未保存/);
    assert.equal(staged.size, 2);
    calls.length = 0;
    const saved = await device.saveBehaviorSettings(original, draft, () => true);
    assert.deepEqual(calls, [1, 2, 6, 2, 8]);
    assert.equal(saved[0].tappingTermMs, 190);
  } finally {
    await device.close();
  }
});

test("refuses to overwrite a behavior that changed, and checks it when the answer is lost", async () => {
  const { port, calls, stored } = behaviorPort({ apply: true, loseAnswer: true });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const original = await device.readBehaviorSettings();
    const draft = original.map(editHoldTap({ tappingTermMs: 180 }));
    const saved = await device.saveBehaviorSettings(original, draft);
    assert.equal(saved[0].tappingTermMs, 180);
    assert.deepEqual(calls.slice(-2), [8, 2]);

    stored.set("4:0", holdTapRules(150));
    calls.length = 0;
    await assert.rejects(device.saveBehaviorSettings(saved, saved.map(editHoldTap({ tappingTermMs: 190 }))), /読み直して/);
    assert.ok(!calls.includes(8));
  } finally {
    await device.close();
  }
});

function macroPort() {
  const macros = new Map([[0, { name: "fzf", steps: [message(5, message(1, [0xa1, 9]))] }]]);
  let staged = false;
  let tapMs = 30;
  const calls = [];
  const port = mockPort({
    macroHandler(request) {
      const [tag] = request.keys();
      const body = nested(request, tag);
      calls.push(tag);
      const status = message(2, uint(1, 1));
      if (tag === 5) return message(5, message(1, [...uint(1, tapMs), ...uint(2, 8), ...uint(3, 7), ...uint(4, 1024)]));
      if (tag === 1) {
        return message(3, [
          ...[...macros].flatMap(([slot, { name }]) => message(1, [...uint(1, slot), ...string(2, name)])),
          ...uint(2, 256), ...uint(3, 24),
        ]);
      }
      if (tag === 2) {
        const slot = first(body, 1);
        const { name, steps } = macros.get(slot);
        return message(4, message(1, [...uint(1, slot), ...string(2, name), ...steps.flatMap((step) => message(3, step))]));
      }
      if (tag === 12) {
        let slot = 0;
        while (macros.has(slot)) slot++;
        macros.set(slot, { name: text(body, 1), steps: [] });
      } else if (tag === 14) {
        // Renaming takes a new slot, as the firmware may do.
        const [slot, macro] = [...macros].find(([, item]) => item.name === text(body, 1));
        macros.delete(slot);
        macros.set(slot + 4, { ...macro, name: text(body, 2) });
      } else if (tag === 13) {
        const [slot] = [...macros].find(([, item]) => item.name === text(body, 1));
        macros.delete(slot);
      } else if (tag === 4) {
        assert.equal(first(body, 2, 0), 0);
        macros.get(first(body, 1)).steps = [];
      } else if (tag === 11) {
        macros.get(first(body, 1)).steps.push(first(body, 2));
      } else if (tag === 6) {
        tapMs = first(body, 1);
      } else if (tag === 9) {
        staged = false;
      }
      if ([4, 6, 11, 12, 14].includes(tag)) staged = true;
      // Edits stay in RAM until SaveMacros.
      const persist = { 4: 3, 6: 2, 11: 3, 12: 2, 14: 3 }[tag];
      if (persist) assert.equal(first(body, persist, 0), 0);
      return status;
    },
  });
  return { port, calls, isStaged: () => staged };
}

test("creates, renames and edits runtime macros, then saves once", async () => {
  const { port, calls, isStaged } = macroPort();
  const device = await RokiboDevice.open(port, () => {});
  try {
    assert.equal(device.supportsMacros, true);
    const original = await device.readMacros();
    assert.equal(original.keyPressBehaviorId, 7);
    assert.deepEqual(original.macros[0].steps, [{ type: "keys", packed: [0xa1, 9] }]);
    const tap = { type: "tap", binding: { behaviorId: 7, param1: 0x70004, param2: 0 } };
    const saved = await device.saveMacros(original, {
      tapMs: 40,
      macros: [
        { ...original.macros[0], id: 0, name: "find" },
        { id: -1, name: "hello", steps: [tap, { type: "delay", ms: 50 }] },
      ],
    });
    assert.equal(isStaged(), false);
    assert.equal(saved.tapMs, 40);
    assert.deepEqual(saved.moved, [{ name: "find", from: 0, to: 4 }]);
    assert.deepEqual(saved.macros.find(({ name }) => name === "find").steps, original.macros[0].steps);
    assert.deepEqual(saved.macros.find(({ name }) => name === "hello").steps, [tap, { type: "delay", ms: 50 }]);
    assert.ok(!calls.includes(13));

    const removed = await device.saveMacros(saved, { tapMs: 40, macros: [] });
    assert.deepEqual(removed.macros, []);
    assert.equal(calls.at(-4), 13);
  } finally {
    await device.close();
  }
});
