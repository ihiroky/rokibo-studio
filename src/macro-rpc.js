import { decode, first, message, nested, string, text, uint } from "./protobuf.js";

// Request and response tags from cormoran/runtime_macro/runtime_macro.proto.
const request = {
  list: 1, get: 2, setStepCount: 4, globals: 5, setTapMs: 6, save: 9, discard: 10,
  append: 11, create: 12, remove: 13, rename: 14,
};
const response = { status: 2, list: 3, get: 4, globals: 5 };
export const maxSteps = 64;
const stepTags = { press: 1, release: 2, tap: 3, delay: 4, keys: 5 };
const stepTypes = Object.fromEntries(Object.entries(stepTags).map(([type, tag]) => [tag, type]));

function parseStep(entry) {
  const fields = decode(entry);
  const [tag] = fields.keys();
  const body = nested(fields, tag);
  const type = stepTypes[tag];
  if (type === "delay") return { type, ms: first(body, 1, 0) };
  if (type === "keys") return { type, packed: [...(first(body, 1) ?? [])] };
  if (!type) throw new Error("マクロに未対応の手順が含まれています。");
  return { type, binding: { behaviorId: first(body, 1, 0), param1: first(body, 2, 0), param2: first(body, 3, 0) } };
}

export function stepBody(step) {
  if (step.type === "delay") return message(stepTags.delay, uint(1, step.ms));
  if (step.type === "keys") return message(stepTags.keys, message(1, step.packed));
  const { behaviorId, param1, param2 } = step.binding;
  return message(stepTags[step.type], [...uint(1, behaviorId), ...uint(2, param1), ...uint(3, param2)]);
}

const varintSize = (value) => {
  let size = 1;
  for (let rest = value >>> 7; rest; rest >>>= 7) size++;
  return size;
};

// Mirrors the firmware's compact body: a version byte, then opcode and varints per step.
export function encodedMacroSize(steps) {
  if (!steps.length) return 1;
  return 1 + steps.reduce((size, step) => {
    if (step.type === "delay") return size + 1 + varintSize(step.ms);
    if (step.type === "keys") return size + 1 + varintSize(step.packed.length) + step.packed.length;
    const { behaviorId, param1, param2 } = step.binding;
    return size + 1 + varintSize(behaviorId) + varintSize(param1) + varintSize(param2);
  }, 0);
}

export function sameSteps(a, b) {
  return a.length === b.length && a.every((step, i) => {
    const other = b[i];
    if (step.type !== other.type) return false;
    if (step.type === "delay") return step.ms === other.ms;
    if (step.type === "keys") return step.packed.join() === other.packed.join();
    return ["behaviorId", "param1", "param2"].every((key) => step.binding[key] === other.binding[key]);
  });
}

export function sameMacro(a, b) {
  if (!a || !b) return a === b;
  return a.slot === b.slot && a.name === b.name && sameSteps(a.steps, b.steps);
}

async function list(call) {
  const result = await call(request.list, response.list);
  return {
    maxBytes: first(result, 2, 0),
    maxNameLength: first(result, 3, 0),
    summaries: (result.get(1) ?? []).map((entry) => {
      const fields = decode(entry);
      return { slot: first(fields, 1, 0), name: text(fields, 2), unsaved: Boolean(first(fields, 4)) };
    }),
  };
}

export async function readMacros(call) {
  const globals = nested(await call(request.globals, response.globals), 1);
  const { maxBytes, maxNameLength, summaries } = await list(call);
  const macros = [];
  for (const { slot, unsaved } of summaries) {
    const detail = nested(await call(request.get, response.get, uint(1, slot)), 1);
    macros.push({ slot, name: text(detail, 2), steps: (detail.get(3) ?? []).map(parseStep), unsaved });
  }
  return {
    tapMs: first(globals, 1, 0),
    maxEntries: first(globals, 2, 0),
    keyPressBehaviorId: first(globals, 3, 0),
    poolBytes: first(globals, 4, 0),
    maxBytes, maxNameLength,
    macros: macros.sort((a, b) => a.slot - b.slot),
  };
}

// Draft macros carry `id` (the original slot, or a negative number for new ones).
export async function saveMacros(call, original, draft) {
  const current = await readMacros(call);
  const before = new Map(original.macros.map((macro) => [macro.slot, macro]));
  const actual = new Map(current.macros.map((macro) => [macro.slot, macro]));
  const kept = new Set(draft.macros.filter(({ id }) => id >= 0).map(({ id }) => id));
  const removed = original.macros.filter(({ slot }) => !kept.has(slot));
  const changed = draft.macros.filter((macro) => {
    const previous = before.get(macro.id);
    return !previous || previous.name !== macro.name || !sameSteps(previous.steps, macro.steps);
  });
  if (current.tapMs !== original.tapMs
      || [...changed, ...removed.map((macro) => ({ ...macro, id: macro.slot }))].some(
        ({ id }) => id >= 0 && !sameMacro(actual.get(id), before.get(id)),
      )) {
    throw new Error("機器側のマクロが変わりました。読み直してください。");
  }

  const moved = [];
  // A deleted macro whose name is reused must disappear before the new one is created.
  const reused = new Set(changed.map(({ name }) => name));
  for (const macro of removed.filter(({ name }) => reused.has(name))) {
    await call(request.remove, response.status, string(1, macro.name));
  }
  try {
    for (const macro of changed) {
      const previous = before.get(macro.id);
      if (!previous) {
        await call(request.create, response.status, string(1, macro.name));
      } else if (previous.name !== macro.name) {
        await call(request.rename, response.status, [...string(1, previous.name), ...string(2, macro.name)]);
      }
      // Create and rename choose the slot on the device, so look it up by name.
      const slot = previous?.name === macro.name ? previous.slot
        : (await list(call)).summaries.find(({ name }) => name === macro.name)?.slot;
      if (slot === undefined) throw new Error(`「${macro.name}」のスロットを確認できませんでした。`);
      if (previous && slot !== previous.slot) moved.push({ name: macro.name, from: previous.slot, to: slot });
      if (!previous || !sameSteps(previous.steps, macro.steps)) {
        await call(request.setStepCount, response.status, [...uint(1, slot), ...uint(2, 0)]);
        for (const step of macro.steps) {
          await call(request.append, response.status, [...uint(1, slot), ...message(2, stepBody(step))]);
        }
      }
    }
    if (draft.tapMs !== original.tapMs) await call(request.setTapMs, response.status, uint(1, draft.tapMs));
    if (changed.length || draft.tapMs !== original.tapMs) await call(request.save, response.status);
  } catch (error) {
    try {
      await call(request.discard, response.status);
    } catch {
      throw new Error(`${error.message} 機器の一時変更を破棄できたか確認できませんでした。`);
    }
    throw new Error(`${error.message} 読み直して機器の状態を確認してください。`);
  }
  // Deleting a macro writes to flash immediately, so it runs after the other changes are saved.
  for (const macro of removed.filter(({ name }) => !reused.has(name))) {
    await call(request.remove, response.status, string(1, macro.name));
  }

  const saved = await readMacros(call).catch(() => {
    throw new Error("保存後のマクロを読み取れませんでした。読み直してください。");
  });
  const byName = new Map(saved.macros.map((macro) => [macro.name, macro]));
  if (saved.tapMs !== draft.tapMs || removed.some(({ name }) => byName.has(name) && !draft.macros.some((macro) => macro.name === name))
      || draft.macros.some((macro) => !byName.has(macro.name) || !sameSteps(byName.get(macro.name).steps, macro.steps))) {
    throw new Error("一部のマクロを保存後に確認できませんでした。読み直してください。");
  }
  return { ...saved, moved };
}
