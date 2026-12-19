// Runtime hold-tap, mod-morph and tap-dance rules served by the
// zmk-module-runtime-behaviors firmware module. Field numbers follow
// modules/zmk-module-runtime-behaviors/proto/ihiroky/runtime_behaviors/runtime_behaviors.proto.
import { decode, first, message, nested, repeatedUint, sint, string, text, uint, zigzag } from "./protobuf.js";

export const subsystem = "ihiroky__runtime_behaviors";
export const tapDanceMaxBindings = 5;
export const maxNameBytes = 32;
export const flavors = ["hold-preferred", "balanced", "tap-preferred", "tap-unless-interrupted"];

const request = { list: 1, get: 2, set: 3, reset: 4, save: 5, discard: 6, setName: 7 };
const response = { list: 2, behavior: 3, status: 4 };

function readBinding(fields) {
  return { behaviorId: first(fields, 1, 0), param1: first(fields, 2, 0), param2: first(fields, 3, 0) };
}

function writeBinding(field, { behaviorId, param1, param2 }) {
  return message(field, [...uint(1, behaviorId), ...uint(2, param1 >>> 0), ...uint(3, param2 >>> 0)]);
}

export function decodeBehavior(fields) {
  const behaviorId = first(fields, 1, 0);
  const entry = {
    key: String(behaviorId),
    behaviorId,
    customized: Boolean(first(fields, 2, 0)),
    unsaved: Boolean(first(fields, 3, 0)),
    fixedBindings: Boolean(first(fields, 4, 0)),
    name: text(fields, 7),
  };
  const rules = nested(fields, 6);
  if (rules.has(1)) {
    const ht = nested(rules, 1);
    return {
      ...entry,
      kind: "hold-tap",
      flavor: first(ht, 1, 0),
      tappingTermMs: first(ht, 2, 0),
      quickTapMs: zigzag(first(ht, 3, 0)),
      requirePriorIdleMs: zigzag(first(ht, 4, 0)),
      holdWhileUndecided: Boolean(first(ht, 5, 0)),
      holdWhileUndecidedLinger: Boolean(first(ht, 6, 0)),
      retroTap: Boolean(first(ht, 7, 0)),
      holdTriggerOnRelease: Boolean(first(ht, 8, 0)),
      holdBehaviorId: first(ht, 9, 0),
      tapBehaviorId: first(ht, 10, 0),
    };
  }
  if (rules.has(2)) {
    const mm = nested(rules, 2);
    return {
      ...entry,
      kind: "mod-morph",
      normal: readBinding(nested(mm, 1)),
      morph: readBinding(nested(mm, 2)),
      mods: first(mm, 3, 0),
      keepMods: first(mm, 4, 0),
    };
  }
  if (rules.has(3)) {
    const td = nested(rules, 3);
    return {
      ...entry,
      kind: "tap-dance",
      capacity: first(fields, 5, 0),
      tappingTermMs: first(td, 1, 0),
      bindings: (td.get(2) ?? []).map((binding) => readBinding(decode(binding))),
    };
  }
  throw new Error(`キー動作 ${behaviorId} の形式に対応していません。`);
}

export function encodeRules(entry) {
  if (entry.kind === "hold-tap") {
    return message(1, [
      ...uint(1, entry.flavor), ...uint(2, entry.tappingTermMs),
      ...sint(3, entry.quickTapMs), ...sint(4, entry.requirePriorIdleMs),
      ...uint(5, entry.holdWhileUndecided ? 1 : 0), ...uint(6, entry.holdWhileUndecidedLinger ? 1 : 0),
      ...uint(7, entry.retroTap ? 1 : 0), ...uint(8, entry.holdTriggerOnRelease ? 1 : 0),
      ...uint(9, entry.holdBehaviorId), ...uint(10, entry.tapBehaviorId),
    ]);
  }
  if (entry.kind === "mod-morph") {
    return message(2, [
      ...writeBinding(1, entry.normal), ...writeBinding(2, entry.morph),
      ...uint(3, entry.mods & 0xff), ...uint(4, entry.keepMods & 0xff),
    ]);
  }
  return message(3, [
    ...uint(1, entry.tappingTermMs),
    ...entry.bindings.flatMap((binding) => writeBinding(2, binding)),
  ]);
}

export function sameRules(a, b) {
  if (!a || !b) return a === b;
  const left = encodeRules(a);
  const right = encodeRules(b);
  return left.length === right.length && left.every((byte, i) => byte === right[i]);
}

export function sameBehavior(a, b) {
  if (!a || !b) return a === b;
  return a.customized === b.customized && (a.name ?? "") === (b.name ?? "") && sameRules(a, b);
}

export const nameBytes = (name) => new TextEncoder().encode(name).length;

// `call(requestTag, responseTag, body)` sends one request to the subsystem.
export async function readBehaviors(call) {
  const list = await call(request.list, response.list, []);
  const behaviors = [];
  for (const id of repeatedUint(list, 1)) {
    behaviors.push(decodeBehavior(await call(request.get, response.behavior, uint(1, id))));
  }
  return behaviors;
}

// `draft` entries may set `reset` to return to the devicetree definition and
// clear the name, or `added` to store the rules even when they match it.
export async function saveBehaviors(call, original, draft) {
  const current = new Map((await readBehaviors(call)).map((entry) => [entry.key, entry]));
  const before = new Map(original.map((entry) => [entry.key, entry]));
  const changed = draft.filter((entry) => entry.reset || entry.added || !sameBehavior(entry, before.get(entry.key)));
  const writesRules = (entry) => entry.added || !sameRules(entry, before.get(entry.key));
  if (changed.some(({ key }) => !sameBehavior(current.get(key), before.get(key)) || current.get(key)?.unsaved)) {
    throw new Error("機器側のキー動作が変わったか、未保存の変更があります。読み直してください。");
  }
  if (!changed.length) return [...current.values()];
  try {
    for (const entry of changed) {
      if (entry.reset) {
        await call(request.reset, response.behavior, uint(1, entry.behaviorId));
      } else {
        if (writesRules(entry)) {
          await call(request.set, response.behavior, [...uint(1, entry.behaviorId), ...message(2, encodeRules(entry))]);
        }
        if ((entry.name ?? "") !== (before.get(entry.key).name ?? "")) {
          await call(request.setName, response.behavior, [...uint(1, entry.behaviorId), ...string(2, entry.name ?? "")]);
        }
      }
    }
    await call(request.save, response.status, []);
  } catch (error) {
    try {
      await call(request.discard, response.status, []);
    } catch {
      throw new Error(`${error.message} 機器の一時変更を破棄できたか確認できませんでした。`);
    }
    throw error;
  }
  const saved = await readBehaviors(call);
  const byKey = new Map(saved.map((entry) => [entry.key, entry]));
  for (const entry of changed) {
    const actual = byKey.get(entry.key);
    const matches = entry.reset ? !actual?.customized
      : sameRules(entry, actual) && actual.name === (entry.name ?? "") && (!writesRules(entry) || actual.customized);
    if (!actual || actual.unsaved || !matches) {
      throw new Error("一部のキー動作を保存後に確認できませんでした。読み直してください。");
    }
  }
  return saved;
}
