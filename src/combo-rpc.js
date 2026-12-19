import { decode, first, message, nested, repeatedUint, string, text, uint } from "./protobuf.js";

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

export async function readCombos(call) {
  const settingsResponse = nested(await call(6, 5), 1);
  const maxSlots = first(settingsResponse, 3, 0);
  if (maxSlots < 1 || maxSlots > 16) throw new Error("コンボのスロット数を取得できませんでした。");
  const globals = {
    timeout: first(settingsResponse, 1, 0),
    slowRelease: Boolean(first(settingsResponse, 2)),
    priorIdle: first(settingsResponse, 4, 0),
  };
  const list = await call(1, 2);
  const combos = (list.get(1) ?? []).map((entry) => parseCombo(decode(entry)))
    .filter(({ positions }) => positions.length > 0).sort((a, b) => a.index - b.index);
  return { maxSlots, globals, combos, hasUnsavedChanges: Boolean(first(settingsResponse, 5)) };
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
  if (current.hasUnsavedChanges) {
    throw new Error("機器に未保存のコンボ編集があります。編集した画面で保存または破棄してから読み直してください。");
  }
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
      if (!combo) {
        await call(5, 4, uint(1, index));
        continue;
      }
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
  if (saved.hasUnsavedChanges || [...changedSlots].some((index) => !sameCombo(savedBySlot.get(index), desired.get(index)))
      || changedGlobals.some((key) => saved.globals[key] !== draft.globals[key])) {
    throw new Error("一部のコンボ設定を保存後に確認できませんでした。読み直してください。");
  }
  return saved;
}
