import { first, message, nested, repeatedUint, string, text, uint } from "./protobuf.js";

function parseCombo(fields) {
  const binding = nested(fields, 4);
  return {
    index: first(fields, 1, 0),
    name: text(fields, 2),
    positions: repeatedUint(fields, 3).sort((a, b) => a - b),
    binding: {
      behaviorId: first(binding, 1, 0),
      param1: first(binding, 2, 0),
      param2: first(binding, 3, 0),
    },
    layerMask: first(fields, 6, 0),
    enabled: Boolean(first(fields, 8)),
    timeout: first(fields, 9, 0),
    priorIdle: first(fields, 10, 0),
    slowRelease: first(fields, 11, 0),
    source: first(fields, 12, 0),
  };
}

export const comboGlobalFields = ["timeout", "slowRelease", "priorIdle"];

export function sameCombo(a, b) {
  if (!a || !b) return a === b;
  return ["index", "name", "layerMask", "enabled", ...comboGlobalFields].every((key) => a[key] === b[key])
    && ["behaviorId", "param1", "param2"].every((key) => a.binding[key] === b.binding[key])
    && a.positions.length === b.positions.length && a.positions.every((key, i) => key === b.positions[i]);
}

// The module reports errno values only inside the error text.
const failedWith = (error, errno) => error.message.endsWith(` failed: -${errno}`);
const noEntry = 2;
const noDevice = 19;

async function readCombo(call, index) {
  try {
    return parseCombo(nested(await call(2, 3, uint(1, index)), 1));
  } catch (error) {
    if (failedWith(error, noEntry)) return undefined;
    // The stored behavior is not in this firmware. Keep the slot so it can be edited or deleted.
    if (failedWith(error, noDevice)) {
      return { ...parseCombo(new Map([[1, [index]], [8, [1]], [12, [3]]])), binding: { behaviorId: -1, param1: 0, param2: 0 } };
    }
    throw error;
  }
}

export async function readCombos(call) {
  const settingsResponse = nested(await call(6, 5), 1);
  const maxSlots = first(settingsResponse, 3, 0);
  if (maxSlots < 1 || maxSlots > 16) throw new Error("コンボのスロット数を取得できませんでした。");
  const globals = {
    timeout: first(settingsResponse, 1, 0),
    slowRelease: Boolean(first(settingsResponse, 2)),
    priorIdle: first(settingsResponse, 4, 0),
  };
  // ListCombos nearly fills the firmware's 4 KB RPC stack, and one unreadable combo fails all of it.
  const combos = [];
  for (let index = 0; index < maxSlots; index++) {
    const combo = await readCombo(call, index);
    if (combo?.positions.length || combo?.binding.behaviorId < 0) combos.push(combo);
  }
  return { maxSlots, globals, combos };
}

function comboBody(combo) {
  const { behaviorId, param1, param2 } = combo.binding;
  return [
    ...uint(1, combo.index),
    ...combo.positions.flatMap((position) => uint(2, position)),
    ...message(3, [...uint(1, behaviorId), ...uint(2, param1), ...uint(3, param2)]),
    ...uint(5, combo.layerMask),
    ...uint(7, Number(combo.enabled)),
    ...uint(9, combo.timeout),
    ...uint(10, combo.priorIdle),
    ...uint(11, combo.slowRelease),
  ];
}

export async function saveCombos(call, original, draft) {
  const current = await readCombos(call);
  const bySlot = (data) => new Map(data.combos.map((combo) => [combo.index, combo]));
  const before = bySlot(original);
  const desired = bySlot(draft);
  const actual = bySlot(current);
  const changedSlots = new Set([...before.keys(), ...desired.keys()].filter(
    (index) => !sameCombo(before.get(index), desired.get(index)),
  ));
  const changedGlobals = comboGlobalFields.filter((key) => original.globals[key] !== draft.globals[key]);
  if (current.maxSlots !== original.maxSlots
      || [...changedSlots].some((index) => !sameCombo(actual.get(index), before.get(index)))
      || changedGlobals.some((key) => current.globals[key] !== original.globals[key])) {
    throw new Error("機器側のコンボ設定が変わりました。読み直してください。");
  }

  const tags = { timeout: 7, slowRelease: 8, priorIdle: 11 };
  let saving = false;
  try {
    for (const index of changedSlots) {
      const combo = desired.get(index);
      if (!combo) continue;
      const previous = before.get(index);
      if (!sameCombo({ ...combo, name: previous?.name }, previous)) await call(3, 4, comboBody(combo));
      if (previous?.name !== combo.name) {
        await call(4, 4, [...uint(1, index), ...string(2, combo.name)]);
      }
    }
    for (const key of changedGlobals) await call(tags[key], 4, uint(1, Number(draft.globals[key])));
    if (changedSlots.size || changedGlobals.length) {
      saving = true;
      await call(9, 4);
      // ResetCombo frees the slot and is stored at once, so it runs after everything else succeeded.
      for (const index of changedSlots) {
        if (!desired.has(index)) await call(12, 4, uint(1, index));
      }
    }
  } catch (error) {
    try {
      await call(10, 4);
    } catch {
      throw new Error(`${error.message} 機器の一時変更を破棄できたか確認できませんでした。`);
    }
    if (saving) throw new Error(`${error.message} 読み直して機器に保存された値を確認してください。`);
    throw error;
  }

  const saved = await readCombos(call).catch(() => {
    throw new Error("保存後のコンボ設定を読み取れませんでした。読み直してください。");
  });
  const savedBySlot = bySlot(saved);
  if ([...changedSlots].some((index) => !sameCombo(savedBySlot.get(index), desired.get(index)))
      || changedGlobals.some((key) => saved.globals[key] !== draft.globals[key])) {
    throw new Error("一部のコンボ設定を保存後に確認できませんでした。読み直してください。");
  }
  return saved;
}
