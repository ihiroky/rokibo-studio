import assert from "node:assert/strict";
import test from "node:test";
import { RokiboDevice } from "../src/device.js";
import { decode, first, message, nested, repeatedUint, sint, string, text, uint, zigzag } from "../src/protobuf.js";
import { frame, frameDecoder } from "../src/serial.js";
import { isUnreachable } from "../src/sensor-rpc.js";
import { decodeBehavior, encodeRules } from "../src/behavior-rpc.js";
import { bindingLabel } from "../src/keycodes.js";
import { usedPoolBytes } from "../src/macro-rpc.js";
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
const displayFields = ["auto_off_seconds", "logo_ms", "battery_low", "battery_good", "layout_us"];
const touchpadFields = [
  "scroll_scale_percent", "swipe_scale_percent", "zoom_counts", "start_threshold", "min_contact_ms",
  "settle_ms", "settle_max_ms", "coast_speed", "coast_drop_percent", "coast_boost_percent", "coast_stop",
  "coast_ms", "inertia_ms", "invert_x", "invert_y", "invert_zoom",
];

function mockPort({ scrollLayers = true, apply = 2, applyError, unsavedMask, failScrollLayerRead = false, connection = false, connectionLocked = false, comboHandler, behaviorHandler, macroHandler, sensorOptions = {}, storedSensor = {}, displayValues, touchpadValues, resetResult = 1, failDiscard = false } = {}) {
  let output;
  const sensorDefaults = {
    cpi: 600, report_interval_min_ms: 8,
    run_downshift_ms: 128, rest1_downshift_ms: 5000, rest2_downshift_ms: 17000,
    rest1_sample_ms: 40, rest2_sample_ms: 100, rest3_sample_ms: 500,
    force_awake: false,
  };
  const sensorValues = { ...sensorDefaults, ...storedSensor };
  // `source` 0 is a right half on USB, without a dongle.
  const sensorHalf = { source: 2, connected: true, api: 1, ...sensorOptions };
  let relayed = 40;
  let mask = 64;
  let revision = 0xfffffff0;
  const processors = [
    { name: "mouse", multiplier: 1, divisor: 1 },
    { name: "scroll", multiplier: 1, divisor: 1 },
  ];
  // For the display and the touchpad. Like the firmware, number the fields as in their .proto files.
  const local = { api: true, staged: undefined, error: 0, lost: undefined };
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

  function readRequest(index, data) {
    if (index === comboSubsystem) return comboHandler(data);
    if (index === macroSubsystem) return macroHandler(data);
    if (index === behaviorSubsystem) return behaviorHandler(data);
    if (index === trackball) {
      // zmk-module-runtime-input-processor: GetInfo 1, Discard 4, Apply 5; Info is 2.
      // Firmware without Apply reports neither the scales 4 and 5, nor an API version 5 and a revision 6.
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
      assert.fail("unexpected trackball request");
    }
    if (index === bluetooth) {
      if (data.has(1)) return message(2, [
        ...message(1, [...string(2, profileName), ...uint(4, Number(paired)), ...uint(5, Number(!paired)), ...uint(6, Number(active === 0))]),
        ...message(1, [...uint(1, 2), ...uint(5, 1), ...uint(6, Number(active === 2))]),
      ]);
      if (data.has(8)) return message(9, priority ? uint(1, priority) : []);
      if (connectionLocked) return message(1, [...string(1, "Studio must be unlocked"), ...uint(50, 1)]);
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
      assert.ok(data.has(21), "Apply replaces the other trackball requests");
      resets.push("scaling");
      return failDiscard ? message(1, string(1, "discard failed")) : message(22);
    }

    if (index === sensor) return sensorRequest(data);

    assert.ok(index === display || index === touchpad);
    return localRequest(index === display ? [displayValues, displayFields] : [touchpadValues, touchpadFields], data);
  }

  // rokibo__display and ihiroky__virtual_touchpad: GetSettings 1, Apply 2, Discard 3.
  // Returns null to refuse the request and undefined if the answer gets lost.
  function localRequest([values, fields], data) {
    if (!local.api) return null;
    const error = (code) => message(1, [...string(1, "device error"), ...uint(2, code)]);
    const current = { ...values, ...local.staged };
    const revision = 1 + fields.reduce((sum, field) => (sum * 31 + Number(current[field])) % 0xffffffff, 7);
    if (data.has(3)) {
      local.staged = undefined;
      persisted.push("discard local");
      return localRequest([values, fields], new Map([[1, []]]));
    }
    if (data.has(2)) {
      const request = nested(data, 2);
      if (local.staged) return error(4);
      if (first(request, 1) !== revision) return error(3);
      if (local.error) return error(local.error);
      const given = nested(request, 2);
      if (local.lost !== "request") {
        fields.forEach((field, index) => {
          if (!given.has(index + 1)) return;
          const value = first(given, index + 1);
          values[field] = typeof values[field] === "boolean" ? value === 1 : value;
        });
        persisted.push("local");
      }
      if (local.lost) return undefined;
      return localRequest([values, fields], new Map([[1, []]]));
    }
    const encoded = fields.flatMap((field, index) => uint(index + 1, Number(current[field])));
    return message(2, [
      ...uint(1, 1), ...message(2, encoded), ...message(3, encoded), ...uint(4, Number(Boolean(local.staged))), ...uint(5, revision),
    ]);
  }

  // zmk-driver-pmw3610-with-custom-studio-rpc: GetInfo 1, GetSettings 8, Apply 9, Discard 10.
  function sensorRequest(data) {
    const { source, connected, api } = sensorHalf;
    const all = data.has(1);
    if (sensorHalf.locked) return message(1, [...string(1, "locked"), ...uint(2, 1)]);
    const body = data.values().next().value[0];
    assert.equal(first(decode(body), 1), all ? 0xffffffff : source);
    if (!source) return sensorAnswer(data);
    if (!connected && !all) return message(1, [...string(1, "not connected"), ...uint(2, 8)]);
    const id = connected ? ++relayed : 0;
    const answer = connected && sensorAnswer(data);
    // The answer to another client, and then ours, before the dongle's own response.
    if (answer) for (const request of [id + 100, id]) {
      notify(sensor, message(2, [...uint(1, source), ...uint(2, request), ...message(3, answer)]));
    }
    return all ? message(2, id ? uint(2, id) : []) : message(9, uint(1, id));
  }

  function sensorAnswer(data) {
    const fields = Object.keys(sensorValues);
    const values = { ...sensorValues, ...sensorHalf.staged };
    const revision = 1 + fields.reduce((sum, field) => (sum * 31 + Number(values[field])) % 0xffffffff, 7);
    const encode = (source) => fields.flatMap((field, index) => uint(index + 1, Number(source[field])));
    const error = (code) => message(1, [...string(1, "device error"), ...uint(2, code)]);
    if (data.has(1)) return message(2, [...message(1, uint(6, 3)), ...uint(3, sensorHalf.api)]);
    if (sensorHalf.silent) return undefined;
    if (data.has(10)) {
      delete sensorHalf.staged;
      persisted.push("discard sensor");
      return sensorAnswer(new Map([[8, []]]));
    }
    if (data.has(9)) {
      const request = nested(data, 9);
      assert.equal(first(request, 2), 3);
      if (sensorHalf.staged) return error(4);
      if (first(request, 3) !== revision) return error(3);
      if (sensorHalf.error) return error(sensorHalf.error);
      const given = nested(request, 4);
      if (sensorHalf.lost !== "request") {
        fields.forEach((field, index) => {
          if (given.has(index + 1)) sensorValues[field] = field === "force_awake" ? first(given, 9) === 1 : first(given, index + 1);
        });
        persisted.push("sensor");
      }
      if (sensorHalf.lost) return undefined;
      return sensorAnswer(new Map([[8, []]]));
    }
    return message(10, [
      ...uint(1, 3), ...string(2, "right"), ...message(3, encode(values)), ...message(4, encode(sensorDefaults)),
      ...uint(5, Number(Boolean(sensorHalf.staged))), ...uint(6, revision),
    ]);
  }

  const receive = frameDecoder((bytes) => {
    const envelope = decode(bytes);
    const id = first(envelope, 1);
    const reply = (tag, payload) => send(message(1, [...uint(1, id), ...message(tag, payload)]));
    if (envelope.has(3)) {
      assert.equal(first(nested(envelope, 3), 4), 1);
      resets.push("stored");
      if (resetResult && !sensorHalf.keeps) {
        Object.assign(sensorValues, sensorDefaults);
        delete sensorHalf.staged;
      }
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
    const answer = readRequest(index, nested(call, 2));
    if (answer === null) reply(2, uint(2, 0));
    else if (answer !== undefined) reply(custom, message(2, customBody(index, answer)));
  });

  return {
    readable: new ReadableStream({ start(controller) { output = controller; } }),
    writable: new WritableStream({
      write(chunk) {
        assert.ok(chunk.length <= 192, `${chunk.length} bytes overflow the receive buffer`);
        return receive(chunk);
      },
    }),
    persisted,
    resets,
    sensorHalf,
    local,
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

test("asks to unlock the keyboard for connection changes", async () => {
  const device = await RokiboDevice.open(mockPort({ connection: true, connectionLocked: true }), () => {});
  try {
    for (const change of [
      () => device.setProfileName(0, "作業用"),
      () => device.switchProfile(2),
      () => device.setOutputPriority("ble"),
      () => device.unpairProfile(0),
    ]) await assert.rejects(change, /アンロック/);
    const { priority, profiles } = await device.readConnectionSettings();
    assert.equal(priority, "usb");
    assert.equal(profiles[0].name, "Laptop");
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

test("discovers subsystem indices and stores the trackball settings in one request", async () => {
  const port = mockPort();
  const device = await RokiboDevice.open(port, () => {});
  try {
    const initial = await device.read();
    assert.deepEqual(initial.layers.map(({ id }) => id), [0, 6]);
    assert.equal(initial.sensor.get("cpi").value, 600);
    assert.equal(initial.scrollLayers.value, 64);
    assert.deepEqual(initial.processors.get("mouse"), { multiplier: 1, divisor: 1 });
    const result = await device.save(initial, new Map([
      ["cpi", 800], ["mouse", 1.25], ["scrollLayers", 0], ["scroll", 0.75],
    ]));
    assert.deepEqual([...result], [["cpi", null], ["mouse", null], ["scrollLayers", null], ["scroll", null]]);
    assert.deepEqual(port.persisted, ["sensor", "apply"]);

    const actual = await device.read();
    assert.equal(actual.sensor.get("cpi").value, 800);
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
    const port = mockPort({ applyError: code });
    const device = await RokiboDevice.open(port, () => {});
    try {
      const result = await device.save(await device.read(), new Map([["cpi", 800], ["mouse", 2], ["scrollLayers", 1]]));
      assert.equal(result.get("cpi"), null);
      assert.match(result.get("mouse"), expected);
      assert.equal(result.get("scrollLayers"), result.get("mouse"));
      assert.deepEqual(port.persisted, ["sensor"]);
    } finally {
      await device.close();
    }
  }
});

test("drops changes left unsaved on the device only after confirmation", async () => {
  const port = mockPort({ unsavedMask: 1 });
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
  const port = mockPort({ unsavedMask: 1 });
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

test("keeps the sensor settings usable when the trackball settings cannot be read", async () => {
  for (const [options, expected] of [
    [{ apply: 0 }, /ファームウェアを更新/], [{ scrollLayers: false }, /ファームウェアを更新/], [{ failScrollLayerRead: true }, /read failed/],
  ]) {
    const port = mockPort(options);
    const device = await RokiboDevice.open(port, () => {});
    try {
      const data = await device.read();
      assert.equal(data.scrollLayers, null);
      assert.match(data.trackballError, expected);
      assert.equal(data.processors.size, 0);
      assert.equal(data.sensor.get("cpi").value, 600);
      assert.equal((await device.save(data, new Map([["cpi", 800]]))).get("cpi"), null);
      assert.deepEqual(port.persisted, ["sensor"]);
    } finally {
      await device.close();
    }
  }
});

test("stores all the changed sensor settings in one request, with or without a dongle", async () => {
  for (const source of [0, 2]) {
    const port = mockPort({ sensorOptions: { source } });
    const device = await RokiboDevice.open(port, () => {});
    try {
      const initial = await device.read();
      assert.equal(initial.sensor.size, 9);
      assert.equal(initial.sensor.get("rest2_sample_ms").value, 100);
      assert.equal(initial.sensor.get("force_awake").value, false);
      const changes = new Map([["report_interval_min_ms", 0], ["rest2_sample_ms", 110], ["force_awake", true]]);
      assert.deepEqual([...(await device.save(initial, changes)).values()], [null, null, null]);
      assert.deepEqual(port.persisted, ["sensor"]);
      const actual = await device.read();
      for (const [field, { value }] of initial.sensor) {
        assert.equal(actual.sensor.get(field).value, changes.get(field) ?? value, field);
      }
      await device.save(actual, new Map([["force_awake", false]]));
      assert.equal((await device.read()).sensor.get("force_awake").value, false);
    } finally {
      await device.close();
    }
  }
});

test("explains why the sensor settings are unavailable", async () => {
  for (const [sensorOptions, expected] of [
    [{ connected: false }, /接続を確認/], [{ api: 0 }, /ファームウェアを更新/], [{ api: 0, source: 0 }, /ファームウェアを更新/],
  ]) {
    const device = await RokiboDevice.open(mockPort({ sensorOptions }), () => {});
    try {
      const data = await device.read();
      assert.equal(data.sensor.size, 0);
      assert.match(data.sensorState.error, expected);
      assert.equal(data.processors.size, 2);
    } finally {
      await device.close();
    }
  }
});

test("reports one error for every changed sensor field and still saves the trackball", async () => {
  for (const [change, expected] of [
    [{ error: 2 }, /受け付けません/], [{ error: 6 }, /元の値のまま/], [{ error: 7 }, /一部の設定だけ/], [{ connected: false }, /接続を確認/],
  ]) {
    const port = mockPort();
    const device = await RokiboDevice.open(port, () => {});
    try {
      const initial = await device.read();
      Object.assign(port.sensorHalf, change);
      const result = await device.save(initial, new Map([["cpi", 800], ["force_awake", true], ["mouse", 2]]));
      assert.match(result.get("cpi"), expected);
      assert.equal(result.get("force_awake"), result.get("cpi"));
      assert.equal(result.get("mouse"), null);
      assert.deepEqual(port.persisted, ["apply"]);
    } finally {
      await device.close();
    }
  }
});

test("skips the sensor after a save that did not reach the right half", async () => {
  const port = mockPort();
  port.requestTimeout = 50;
  const device = await RokiboDevice.open(port, () => {});
  try {
    const initial = await device.read();
    for (const change of [{ connected: false }, { connected: true, silent: true }]) {
      Object.assign(port.sensorHalf, change);
      const error = (await device.save(initial, new Map([["cpi", 800]]))).get("cpi");
      assert.ok(isUnreachable(error), error);
      const data = await device.read(initial);
      assert.equal(data.sensor.get("cpi").value, 600);
      assert.equal(data.processors.size, 2);
    }
    Object.assign(port.sensorHalf, { silent: false, error: 6 });
    assert.ok(!isUnreachable((await device.save(initial, new Map([["cpi", 800]]))).get("cpi")));
  } finally {
    await device.close();
  }
});

test("reads the sensor settings back when the answer is lost", async () => {
  for (const [change, expected, stored] of [
    [{ lost: "answer" }, null, ["sensor"]], [{ lost: "request" }, /保存できませんでした/, []], [{ silent: true }, /確認できません/, []],
  ]) {
    const port = mockPort();
    port.requestTimeout = 50;
    const device = await RokiboDevice.open(port, () => {});
    try {
      const initial = await device.read();
      Object.assign(port.sensorHalf, change);
      const error = (await device.save(initial, new Map([["cpi", 800]]))).get("cpi");
      if (expected) assert.match(error, expected);
      else assert.equal(error, null);
      assert.deepEqual(port.persisted, stored);
    } finally {
      await device.close();
    }
  }
});

test("drops unsaved sensor changes only after confirmation", async () => {
  const port = mockPort({ sensorOptions: { staged: { rest1_sample_ms: 50 } } });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const initial = await device.read();
    const changes = new Map([["cpi", 800]]);
    const asked = [];
    assert.match((await device.save(initial, changes, (kind) => { asked.push(kind); return false; })).get("cpi"), /未保存/);
    assert.deepEqual(asked, ["sensor"]);
    assert.match((await device.save(initial, new Map([["rest1_sample_ms", 60]]), () => true)).get("rest1_sample_ms"), /読み直して/);
    port.sensorHalf.staged = { rest1_sample_ms: 50 };
    assert.equal((await device.save(initial, changes, () => true)).get("cpi"), null);
    assert.deepEqual(port.persisted, ["discard sensor", "discard sensor", "sensor"]);
    const actual = await device.read();
    assert.equal(actual.sensor.get("cpi").value, 800);
    assert.equal(actual.sensor.get("rest1_sample_ms").value, 40);
  } finally {
    await device.close();
  }
});

test("reads and saves the display settings of an IPS dongle", async () => {
  const displayValues = { auto_off_seconds: 15, logo_ms: 3000, battery_good: 50, battery_low: 20, layout_us: false };
  const port = mockPort({ displayValues });
  const device = await RokiboDevice.open(port, () => {});
  try {
    assert.equal(device.supportsDisplaySettings, true);
    const initial = await device.readDisplaySettings();
    assert.deepEqual(initial.values, displayValues);
    const saved = await device.saveDisplaySettings(initial, new Map([["auto_off_seconds", 0], ["layout_us", true]]));
    assert.deepEqual(saved, await device.readDisplaySettings());
    assert.deepEqual(saved.values, { auto_off_seconds: 0, logo_ms: 3000, battery_good: 50, battery_low: 20, layout_us: true });
    assert.deepEqual(port.persisted, ["local"]);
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
    const before = await device.readTouchpadSettings();
    assert.deepEqual(before.values, initial);
    const changes = { scroll_scale_percent: 300, swipe_scale_percent: 900, zoom_counts: 1200, invert_x: false, coast_speed: 0, coast_ms: 900 };
    await device.saveTouchpadSettings(before, new Map(Object.entries(changes)));
    assert.deepEqual((await device.readTouchpadSettings()).values, { ...initial, ...changes });
  } finally {
    await device.close();
  }

  const plain = await RokiboDevice.open(mockPort(), () => {});
  assert.equal(plain.supportsTouchpadSettings, false);
  await plain.close();
});

test("explains why display settings were not saved", async () => {
  const displayValues = { auto_off_seconds: 15, logo_ms: 3000, battery_good: 50, battery_low: 20, layout_us: false };
  const port = mockPort({ displayValues });
  port.requestTimeout = 50;
  const device = await RokiboDevice.open(port, () => {});
  const change = new Map([["logo_ms", 500]]);
  try {
    const initial = await device.readDisplaySettings();
    for (const [code, expected] of [[1, /アンロック/], [2, /受け付けません/], [6, /保存に失敗しました/], [7, /一部の設定/]]) {
      port.local.error = code;
      await assert.rejects(device.saveDisplaySettings(initial, change), expected);
    }
    port.local.error = 0;

    // Another client left a change unsaved.
    port.local.staged = { auto_off_seconds: 99 };
    await assert.rejects(device.saveDisplaySettings(initial, change), /未保存の変更/);
    assert.deepEqual(port.persisted, []);
    const saved = await device.saveDisplaySettings(await device.readDisplaySettings(), change, () => true);
    assert.deepEqual(port.persisted, ["discard local", "local"]);
    assert.equal(saved.values.auto_off_seconds, 15);
    assert.equal(saved.values.logo_ms, 500);

    await assert.rejects(device.saveDisplaySettings(initial, change), /読み直して/);

    // The answer gets lost after or before the device stores the change.
    port.local.lost = "answer";
    assert.equal((await device.saveDisplaySettings(saved, new Map([["logo_ms", 600]]))).values.logo_ms, 600);
    port.local.lost = "request";
    const latest = await device.readDisplaySettings();
    await assert.rejects(device.saveDisplaySettings(latest, new Map([["logo_ms", 700]])), /保存できませんでした/);

    port.local.api = false;
    await assert.rejects(device.readDisplaySettings(), /新しいファームウェア/);
  } finally {
    await device.close();
  }
});

test("resets stored settings, then makes the modules load the defaults", async () => {
  const comboHandler = (data) => {
    assert.ok(data.has(10));
    port.resets.push("combos");
    return message(4);
  };
  const port = mockPort({ comboHandler, apply: 1 });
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
      assert.deepEqual(await device.resetSettings(), { complete: apply === 2, sensor: true });
      assert.deepEqual(port.resets, resets);
    } finally {
      await device.close();
    }
  }
});

test("resets nothing unless the half with the sensor answers", async () => {
  for (const [sensorOptions, expected] of [
    [{ connected: false }, /何も変更していません/], [{ silent: true }, /何も変更していません/], [{ locked: true }, /アンロック/],
  ]) {
    const port = mockPort({ sensorOptions });
    port.requestTimeout = 50;
    const device = await RokiboDevice.open(port, () => {});
    try {
      await assert.rejects(device.resetSettings(), (error) => error.unchanged && expected.test(error.message));
      assert.deepEqual(port.resets, []);
    } finally {
      await device.close();
    }
  }
});

test("confirms that the sensor settings are back to their defaults", async () => {
  for (const [sensorOptions, expected] of [
    [{}, true], [{ source: 0 }, true], [{ keeps: true }, false], [{ api: 0 }, false],
  ]) {
    const port = mockPort({ sensorOptions, storedSensor: { cpi: 800 }, unsavedMask: 0 });
    port.requestTimeout = 50;
    const device = await RokiboDevice.open(port, () => {});
    try {
      assert.deepEqual(await device.resetSettings(), { complete: true, sensor: expected });
      assert.deepEqual(port.resets, ["stored"]);
    } finally {
      await device.close();
    }
  }
});

test("reports whether a failed reset has erased the stored settings", async () => {
  for (const [options, message, resets] of [
    [{ resetResult: 0 }, /初期化を完了できませんでした/, ["stored"]],
    [{ failDiscard: true, apply: 1 }, /消去しましたが.*再起動/, ["stored", "keymap", "scaling"]],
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

// Keeps combos like the firmware: a revision per slot, and Apply stores all or nothing.
function comboPort({ api = 1 } = {}) {
  const slots = Array.from({ length: 8 }, () => ({ revision: 1 }));
  const state = { slots, globals: { 1: 50, 2: 0, 4: 0 }, globalsRevision: 1, calls: [], requests: [], fail: undefined, unsaved: false };
  const refuse = (code) => message(1, [...string(1, "refused"), ...uint(50, code)]);
  const answer = (index) => {
    const { combo, revision } = slots[index];
    return message(3, message(1, [...uint(1, index), ...(combo ?? []), ...uint(50, revision)]));
  };
  const answerGlobals = () => message(5, message(1, [
    ...Object.entries(state.globals).flatMap(([tag, value]) => uint(Number(tag), value)), ...uint(3, 8),
    ...(api ? uint(50, api) : []), ...uint(51, state.globalsRevision),
  ]));
  state.port = mockPort({
    comboHandler(request) {
      const [tag] = request.keys();
      const fields = nested(request, tag);
      const index = first(fields, 1, 0);
      if (tag === 6) return answerGlobals();
      if (tag === 2) return answer(index);
      state.calls.push(tag);
      if (tag === 10) {
        state.unsaved = false;
        state.onDiscard?.();
        return message(4, uint(1, 1));
      }
      state.requests.push(fields);
      const failure = state.fail?.(tag, index);
      if (failure) return refuse(failure);
      if (state.unsaved) return refuse(4);
      if (tag === 51) {
        if (first(fields, 1) !== state.globalsRevision) return refuse(3);
        for (const field of [2, 3, 4]) {
          if (fields.has(field)) state.globals[{ 2: 1, 3: 2, 4: 4 }[field]] = first(fields, field);
        }
        state.globalsRevision++;
        return answerGlobals();
      }
      assert.equal(tag, 50);
      const slot = slots[index];
      if (first(fields, 2) !== slot.revision) return refuse(3);
      slot.revision++;
      slot.combo = first(fields, 11) ? undefined : storedCombo(fields);
      return answer(index);
    },
  });
  return state;
}

const storedCombo = (fields) => [
  ...message(2, first(fields, 10)), ...message(3, first(fields, 3)), ...message(4, first(fields, 4)),
  ...uint(6, first(fields, 5)), ...uint(8, first(fields, 6)), ...uint(9, first(fields, 7)),
  ...uint(10, first(fields, 8)), ...uint(11, first(fields, 9)), ...uint(12, 3),
];

const comboDraft = {
  index: 0, name: "コンボ", positions: [0, 32], binding: { behaviorId: 7, param1: 0x70004, param2: 0 },
  layerMask: 0x80000000, enabled: true, timeout: 50, priorIdle: 125, slowRelease: 2, source: 3,
};

async function withCombos(options, check) {
  const state = comboPort(options);
  const device = await RokiboDevice.open(state.port, () => {});
  try {
    await check(device, state);
  } finally {
    await device.close();
  }
}

test("stores each changed combo and the global settings with one request", () => withCombos({}, async (device, state) => {
  const baseline = await device.readCombos();
  assert.deepEqual(baseline.combos, []);
  const other = { ...comboDraft, index: 5, name: "別", enabled: false };
  const globals = { ...baseline.globals, timeout: 60, slowRelease: true };
  const saved = await device.saveCombos(baseline, { globals, combos: [other, comboDraft] });
  assert.deepEqual(saved.combos, [comboDraft, other]);
  assert.deepEqual(baseline.revisions, Array(8).fill(1));
  assert.deepEqual(saved.globals, globals);
  assert.deepEqual(state.calls, [50, 50, 51]);
  assert.equal(state.requests[2].has(4), false);
  assert.deepEqual(await device.readCombos(), saved);

  const deleted = await device.saveCombos(saved, { globals, combos: [other] });
  assert.deepEqual(deleted.combos, [other]);
  assert.deepEqual([...state.requests.at(-1).keys()], [1, 2, 11]);
  assert.equal(state.calls.length, 4);

  await device.saveCombos(deleted, { globals, combos: [other] });
  assert.equal(state.calls.length, 4);
}));

test("keeps the stored combos when a later one fails", () => withCombos({}, async (device, state) => {
  const baseline = await device.readCombos();
  state.fail = (tag, index) => index === 3 ? 6 : 0;
  const draft = { ...baseline, combos: [comboDraft, { ...comboDraft, index: 3, name: "失敗" }, { ...comboDraft, index: 4 }] };
  const error = await device.saveCombos(baseline, draft).catch((error) => error);
  assert.match(error.message, /「失敗」を保存できませんでした.*元の値のまま/);
  assert.deepEqual(error.stored.combos, [comboDraft]);
  assert.deepEqual(state.calls, [50, 50]);

  // The returned state is the base of the next try.
  state.fail = undefined;
  assert.deepEqual((await device.saveCombos(error.stored, draft)).combos, draft.combos);
}));

test("refuses to overwrite a combo that changed on the device", () => withCombos({}, async (device, state) => {
  const baseline = await device.readCombos();
  state.slots[0].revision++;
  await assert.rejects(device.saveCombos(baseline, { ...baseline, combos: [comboDraft] }), /読み直して/);
  assert.equal(state.slots[0].combo, undefined);
  state.fail = () => 1;
  await assert.rejects(device.saveCombos(await device.readCombos(), { ...baseline, combos: [comboDraft] }), /アンロック/);
}));

test("discards unsaved combo changes only after asking", () => withCombos({}, async (device, state) => {
  const baseline = await device.readCombos();
  const draft = { ...baseline, combos: [comboDraft] };
  state.unsaved = true;
  await assert.rejects(device.saveCombos(baseline, draft), /未保存の変更/);
  assert.deepEqual(state.calls, [50]);
  state.onDiscard = () => { state.slots[0].revision = 9; };
  assert.deepEqual((await device.saveCombos(baseline, draft, () => true)).combos, [comboDraft]);
  assert.deepEqual(state.calls, [50, 50, 10, 50]);

  // The read included the unsaved change, which the discard takes back.
  const before = await device.readCombos();
  state.unsaved = true;
  state.onDiscard = () => { state.slots[0].combo = undefined; };
  await assert.rejects(device.saveCombos(before, { ...before, combos: [{ ...comboDraft, name: "新" }] }, () => true), /読み直して/);
}));

test("keeps a combo whose behavior is missing until it is replaced or deleted", () => withCombos({}, async (device, state) => {
  state.slots[2].combo = [...string(2, "旧"), ...message(3, [0, 1]), ...uint(8, 1), ...uint(12, 3)];
  const baseline = await device.readCombos();
  assert.deepEqual(baseline.combos.map(({ index, positions, binding }) => [index, positions, binding.behaviorId]), [[2, [0, 1], -1]]);
  const added = await device.saveCombos(baseline, { ...baseline, combos: [comboDraft, ...baseline.combos] });
  assert.deepEqual(added.combos, [comboDraft, ...baseline.combos]);
  assert.deepEqual(state.calls, [50]);
  assert.deepEqual((await device.saveCombos(added, { ...added, combos: [comboDraft] })).combos, [comboDraft]);
}));

test("asks for new firmware if it cannot store a combo with one request", () => withCombos({ api: 0 }, async (device) => {
  await assert.rejects(device.readCombos(), /新しいファームウェア/);
}));

const holdTapRules = (term) => message(1, [
  ...uint(2, term), ...sint(3, 200), ...sint(4, -1), ...uint(9, 1), ...uint(10, 1),
]);
const binding = (id, param1) => [...uint(1, id), ...uint(2, param1)];

// Mirrors modules/zmk-module-runtime-behaviors: rules change in RAM until Save.
// 4 is a hold-tap; 8 (mod-morph) and 12 (tap dance) hold definitions addressed by ID.
function behaviorPort({ apply = true, failApply = () => 0, loseAnswer = false } = {}) {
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
      assert.equal(tag, 6);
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

test("lists runtime behaviors, saves changed ones and returns them to devicetree", async () => {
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
    assert.deepEqual(calls, [1, 2, 2, 2, 1, 2, 8]);
    assert.equal(stored.size, 3);

    const reset = await device.saveBehaviorSettings(saved, saved.map((entry) => entry.kind === "hold-tap" ? { ...entry, reset: true } : entry));
    assert.equal(reset[0].customized, false);
    assert.equal(reset[0].tappingTermMs, 200);
    assert.equal(stored.size, 2);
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

const editHoldTap = (change) => (entry) => entry.kind === "hold-tap" ? { ...entry, customized: true, ...change } : entry;

test("stores each changed behavior with one request", async () => {
  const { port, calls, stored, storedNames } = behaviorPort();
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

test("does not save behaviors to firmware without Apply", async () => {
  const { port, calls } = behaviorPort({ apply: false });
  const device = await RokiboDevice.open(port, () => {});
  try {
    const original = await device.readBehaviorSettings();
    calls.length = 0;
    await assert.rejects(device.saveBehaviorSettings(original, original.map(editHoldTap({ tappingTermMs: 180 }))), /ファームウェアを更新/);
    assert.deepEqual(calls, [1]);
  } finally {
    await device.close();
  }
});

test("reports which behaviors were stored when a later one fails", async () => {
  const { port, stored } = behaviorPort({ failApply: (key) => key === "12:2" ? 6 : 0 });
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
  const { port, calls, stored, staged } = behaviorPort();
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
  const { port, calls, stored } = behaviorPort({ loseAnswer: true });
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

// Like the firmware: 8 slots, names are unique, and one collection of steps for the next Apply.
async function withMacros({ api = 1 }, run) {
  const state = {
    slots: Array.from({ length: 8 }, (_, slot) => ({ name: slot ? "" : "fzf", steps: slot ? [] : [message(5, message(1, [0xa1, 9]))], revision: 100 + slot })),
    tapMs: 30, tapRevision: 1, unsaved: new Set(), discarded: 0, staged: [], calls: [], error: {},
  };
  const error = (code) => message(1, [...string(1, "error"), ...uint(50, code)]);
  const answer = (tag, body) => {
    const slot = first(body, 1, 0);
    const detail = () => {
      const { name, steps, revision } = state.slots[slot];
      return message(4, message(1, [...uint(1, slot), ...string(2, name), ...steps.flatMap((step) => message(3, step)), ...uint(50, revision)]));
    };
    const globals = () => message(5, message(1, [
      ...uint(1, state.tapMs), ...uint(2, 8), ...uint(3, 7), ...uint(4, 1024), ...uint(50, api), ...uint(51, state.tapRevision),
    ]));
    if (tag === 1) return message(3, [...uint(2, 256), ...uint(3, 24)]);
    if (tag === 2) return detail();
    if (tag === 5) return globals();
    if (tag === 10) {
      state.unsaved.clear();
      state.discarded++;
      return message(2, uint(1, 1));
    }
    if (tag === 50) {
      if (!slot) state.staged = [];
      if (slot !== state.staged.length) return error(2);
      const steps = body.get(2) ?? [];
      // What the firmware receives at most, with 4 bytes around the body.
      assert.ok(4 + uint(1, slot).length + steps.flatMap((step) => message(2, step)).length <= 192);
      state.staged.push(...steps);
      return message(2, uint(1, state.staged.length));
    }
    if (tag === 52) {
      if (slot !== state.tapRevision) return error(3);
      state.tapMs = first(body, 2);
      state.tapRevision++;
      return globals();
    }
    assert.equal(tag, 51);
    const staged = state.staged;
    state.staged = [];
    const macro = state.slots[slot];
    const name = first(body, 3) && text(body, 3);
    if (state.error[slot]) return error(state.error[slot]);
    if (state.unsaved.has(slot)) return error(4);
    if (first(body, 2) !== macro.revision) return error(3);
    if (name && state.slots.some((other) => other !== macro && other.name === name)) return error(2);
    if (first(body, 4) !== undefined) {
      if (first(body, 4) !== staged.length) return error(2);
      macro.steps = staged;
    }
    if (name) macro.name = name;
    if (first(body, 5)) Object.assign(macro, { name: "", steps: [] });
    macro.revision += 10;
    return detail();
  };
  const port = mockPort({
    macroHandler(request) {
      const [tag] = request.keys();
      state.calls.push(tag);
      return answer(tag, nested(request, tag));
    },
  });
  const device = await RokiboDevice.open(port, () => {});
  try {
    await run(device, state);
  } finally {
    await device.close();
  }
}

const tapStep = (param1) => ({ type: "tap", binding: { behaviorId: 7, param1, param2: 0 } });

test("stores each changed macro with one request", () => withMacros({}, async (device, state) => {
  const original = await device.readMacros();
  assert.equal(original.keyPressBehaviorId, 7);
  assert.equal(original.poolBytes, 1024);
  // "macro/fzf", its end, the version, and the steps with a code and a length.
  assert.equal(usedPoolBytes(original.macros), 10 + 1 + 4);
  assert.deepEqual(original.macros, [{ slot: 0, name: "fzf", steps: [{ type: "keys", packed: [0xa1, 9] }] }]);
  state.calls.length = 0;
  const hello = { slot: 2, name: "hello", steps: [tapStep(0x70004), { type: "delay", ms: 50 }] };
  const saved = await device.saveMacros(original, { tapMs: 40, macros: [{ ...original.macros[0], name: "find" }, hello] });
  // Renaming sends no steps.
  assert.deepEqual(state.calls, [51, 50, 51, 52]);
  assert.equal(saved.tapMs, 40);
  assert.deepEqual(saved.macros, [{ ...original.macros[0], name: "find" }, hello]);
  assert.deepEqual(await device.readMacros(), saved);

  // A name must be free before another macro takes it.
  const swapped = await device.saveMacros(saved, { tapMs: 40, macros: [{ ...saved.macros[0], name: "hello" }, { ...hello, name: "bye" }] });
  assert.deepEqual(swapped.macros.map(({ name }) => name), ["hello", "bye"]);
  const reused = await device.saveMacros(swapped, { tapMs: 40, macros: [{ ...hello, slot: 0, name: "bye" }] });
  assert.deepEqual(reused.macros, [{ ...hello, slot: 0, name: "bye" }]);
  assert.equal(state.slots[2].name, "");
}));

test("splits the steps of a long macro, and clears them", () => withMacros({}, async (device, state) => {
  const original = await device.readMacros();
  const steps = Array.from({ length: 40 }, (_, i) => ({ type: "delay", ms: 0xffffff00 + i }));
  state.calls.length = 0;
  const saved = await device.saveMacros(original, { ...original, macros: [{ slot: 0, name: "fzf", steps }] });
  assert.ok(state.calls.filter((tag) => tag === 50).length > 1);
  assert.deepEqual(saved.macros[0].steps, steps);
  const cleared = await device.saveMacros(saved, { ...saved, macros: [{ slot: 0, name: "fzf", steps: [] }] });
  assert.deepEqual(cleared.macros[0].steps, []);
}));

test("keeps the stored macros when a later one fails", () => withMacros({}, async (device, state) => {
  const original = await device.readMacros();
  state.error[3] = 6;
  const added = [1, 3].map((slot) => ({ slot, name: `m${slot}`, steps: [tapStep(4)] }));
  await assert.rejects(device.saveMacros(original, { tapMs: 99, macros: [...original.macros, ...added] }), (error) => {
    assert.match(error.message, /「m3」を保存できませんでした。.*元の値のまま/);
    assert.deepEqual(error.stored.macros.map(({ slot }) => slot), [0, 1]);
    return true;
  });
  assert.equal(state.tapMs, 30);
}));

test("refuses to overwrite a macro that changed, and discards unsaved ones only after asking", () => withMacros({}, async (device, state) => {
  const original = await device.readMacros();
  const draft = { ...original, macros: [{ ...original.macros[0], steps: [tapStep(5)] }] };
  state.slots[0].revision++;
  await assert.rejects(device.saveMacros(original, draft), /読み直して/);
  state.slots[0].revision--;

  state.unsaved.add(0);
  await assert.rejects(device.saveMacros(original, draft), /未保存/);
  assert.equal(state.discarded, 0);
  const saved = await device.saveMacros(original, draft, () => true);
  assert.equal(state.discarded, 1);
  assert.deepEqual(saved.macros, draft.macros);
}));

test("asks for new firmware if it cannot store a macro with one request", () => withMacros({ api: 0 }, async (device) => {
  await assert.rejects(device.readMacros(), /ファームウェアを更新/);
}));
