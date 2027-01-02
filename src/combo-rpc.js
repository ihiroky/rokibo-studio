// See proto/cormoran/runtime_combo/runtime_combo.proto in ihiroky/zmk-feature-runtime-combo.
import { conflict, errorMessages, outdatedFirmware, unsavedChanges } from "./error-codes.js";
import { first, message, nested, repeatedUint, string, text, uint } from "./protobuf.js";

const request = { getCombo: 2, getGlobals: 6, discard: 10, applyCombo: 50, applyGlobals: 51 };
const response = { combo: 3, status: 4, globals: 5 };
const source = { empty: 0, overridden: 2 };

function parseCombo(fields) {
  const binding = nested(fields, 4);
  return {
    index: first(fields, 1, 0),
    name: text(fields, 2),
    positions: repeatedUint(fields, 3).sort((a, b) => a - b),
    binding: {
      // 0: this firmware does not have the stored behavior.
      behaviorId: first(binding, 1, 0) || -1,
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

// An unused slot has no combo, but a revision to base a new one on.
function parseSlot(answer) {
  const fields = nested(answer, 1);
  const combo = parseCombo(fields);
  const unused = combo.source === source.empty || (combo.source === source.overridden && !combo.positions.length);
  return { combo: unused ? undefined : combo, revision: first(fields, 50, 0) };
}

function parseGlobals(answer) {
  const fields = nested(answer, 1);
  if (!first(fields, 50)) throw new Error(outdatedFirmware);
  return {
    maxSlots: first(fields, 3, 0),
    globals: {
      timeout: first(fields, 1, 0),
      slowRelease: Boolean(first(fields, 2)),
      priorIdle: first(fields, 4, 0),
    },
    globalsRevision: first(fields, 51, 0),
  };
}

const readSlot = async (call, index) => parseSlot(await call(request.getCombo, response.combo, uint(1, index)));
const readGlobals = async (call) => parseGlobals(await call(request.getGlobals, response.globals));

// `revisions` has an entry for every slot, used or not.
export async function readCombos(call) {
  const data = { ...await readGlobals(call), combos: [], revisions: [] };
  if (data.maxSlots < 1 || data.maxSlots > 16) throw new Error("コンボのスロット数を取得できませんでした。");
  // ListCombos nearly fills the firmware's 4 KB RPC stack and has no revisions.
  for (let index = 0; index < data.maxSlots; index++) storeSlot(data, index, await readSlot(call, index));
  return data;
}

const slotOf = (data, index) => data.combos.find((combo) => combo.index === index);

function storeSlot(data, index, { combo, revision }) {
  data.combos = [...data.combos.filter((other) => other.index !== index), ...(combo ? [combo] : [])]
    .sort((a, b) => a.index - b.index);
  data.revisions[index] = revision;
}

function comboBody(combo) {
  const { behaviorId, param1, param2 } = combo.binding;
  return [
    ...message(3, combo.positions.flatMap((position) => uint(0, position).slice(1))),
    ...message(4, [...uint(1, behaviorId), ...uint(2, param1), ...uint(3, param2)]),
    ...uint(5, combo.layerMask),
    ...uint(6, Number(combo.enabled)),
    ...uint(7, combo.timeout),
    ...uint(8, combo.priorIdle),
    ...uint(9, combo.slowRelease),
    ...string(10, combo.name),
  ];
}

const resetBody = uint(11, 1);
const globalTags = { timeout: 2, slowRelease: 3, priorIdle: 4 };

// Sends one Apply. If only its answer got lost, reads back whether the device stored the change.
async function apply(send, read, isStored) {
  try {
    return await send();
  } catch (error) {
    if (!error.timedOut) throw error;
    const actual = await read().catch(() => null);
    if (!actual) throw new Error("機器から応答がなく、保存できたか確認できませんでした。読み直して確認してください。");
    if (!isStored(actual)) throw new Error("機器から応答がなく、保存できませんでした。");
    return actual;
  }
}

// Stores each changed combo, then the global settings. The device stores each of them completely or
// not at all. Stops at the first failure; `stored` of the error has what the device holds by then.
export async function saveCombos(call, original, draft, confirmDiscard = () => false) {
  let stored = { ...original, revisions: [...original.revisions] };
  const changedSlots = original.revisions.map((_, index) => index)
    .filter((index) => !sameCombo(slotOf(original, index), slotOf(draft, index)));
  const changedGlobals = comboGlobalFields.filter((key) => original.globals[key] !== draft.globals[key]);

  const saveSlot = (index) => {
    const combo = slotOf(draft, index);
    return {
      name: `「${(combo ?? slotOf(original, index)).name || `コンボ ${index + 1}`}」`,
      unchanged: () => sameCombo(slotOf(stored, index), slotOf(original, index)),
      async run() {
        storeSlot(stored, index, await apply(
          async () => parseSlot(await call(request.applyCombo, response.combo, [
            ...uint(1, index), ...uint(2, stored.revisions[index]), ...(combo ? comboBody(combo) : resetBody),
          ])),
          () => readSlot(call, index),
          (actual) => sameCombo(actual.combo, combo),
        ));
      },
    };
  };
  const saveGlobals = {
    name: "コンボの共通設定",
    unchanged: () => changedGlobals.every((key) => stored.globals[key] === original.globals[key]),
    async run() {
      Object.assign(stored, await apply(
        async () => parseGlobals(await call(request.applyGlobals, response.globals, [
          ...uint(1, stored.globalsRevision),
          ...changedGlobals.flatMap((key) => uint(globalTags[key], Number(draft.globals[key]))),
        ])),
        () => readGlobals(call),
        (actual) => changedGlobals.every((key) => actual.globals[key] === draft.globals[key]),
      ));
    },
  };

  for (const change of [...changedSlots.map(saveSlot), ...(changedGlobals.length ? [saveGlobals] : [])]) {
    try {
      await change.run().catch(async (error) => {
        if (error.code !== unsavedChanges || !confirmDiscard()) throw error;
        await call(request.discard, response.status);
        // `original` may include the discarded changes, so compare the values.
        stored = await readCombos(call);
        if (!change.unchanged()) throw Object.assign(new Error(), { code: conflict });
        await change.run();
      });
    } catch (error) {
      throw Object.assign(new Error(`${change.name}を保存できませんでした。${errorMessages.get(error.code) ?? error.message}`), { stored });
    }
  }
  return stored;
}
