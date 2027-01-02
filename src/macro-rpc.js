// See proto/cormoran/runtime_macro/runtime_macro.proto in ihiroky/zmk-feature-runtime-macro.
import { outdatedFirmware } from "./error-codes.js";
import { decode, first, message, nested, string, text, uint } from "./protobuf.js";
import { frame } from "./serial.js";
import { apply, saveChanges } from "./save.js";

const request = { list: 1, get: 2, globals: 5, discard: 10, stage: 50, apply: 51, applyGlobals: 52 };
const response = { status: 2, list: 3, get: 4, globals: 5 };
// Of the firmware. Each key of a text input counts as one.
export const maxActions = 64;
// The firmware drops what does not fit its receive buffer of 192 bytes. Leaves room for the messages
// around the steps.
const maxStageBytes = 160;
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

// What the macros take of the memory they share: 7 bytes each besides the name and the steps.
export const usedPoolBytes = (macros) => macros.reduce((sum, { name, steps }) =>
  sum + 7 + new TextEncoder().encode(name).length + encodedMacroSize(steps), 0);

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

export const countActions = (steps) => steps.reduce((count, step) => count + (step.type === "keys" ? step.packed.length : 1), 0);

// An unused slot has no macro, but a revision to base a new one on.
function parseSlot(answer) {
  const fields = nested(answer, 1);
  const name = text(fields, 2);
  const macro = { slot: first(fields, 1, 0), name, steps: (fields.get(3) ?? []).map(parseStep) };
  return { macro: name ? macro : undefined, revision: first(fields, 50, 0) };
}

function parseGlobals(answer) {
  const fields = nested(answer, 1);
  if (!first(fields, 50)) throw new Error(outdatedFirmware);
  return {
    tapMs: first(fields, 1, 0),
    maxEntries: first(fields, 2, 0),
    keyPressBehaviorId: first(fields, 3, 0),
    poolBytes: first(fields, 4, 0),
    globalsRevision: first(fields, 51, 0),
  };
}

const readSlot = async (call, slot) => parseSlot(await call(request.get, response.get, uint(1, slot)));
const readGlobals = async (call) => parseGlobals(await call(request.globals, response.globals));

// `revisions` has an entry for every slot, used or not.
export async function readMacros(call) {
  const globals = await readGlobals(call);
  const limits = await call(request.list, response.list);
  const data = { ...globals, maxBytes: first(limits, 2, 0), maxNameLength: first(limits, 3, 0), macros: [], revisions: [] };
  for (let slot = 0; slot < data.maxEntries; slot++) storeSlot(data, slot, await readSlot(call, slot));
  return data;
}

const slotOf = (data, slot) => data.macros.find((macro) => macro.slot === slot);

function storeSlot(data, slot, { macro, revision }) {
  data.macros = [...data.macros.filter((other) => other.slot !== slot), ...(macro ? [macro] : [])]
    .sort((a, b) => a.slot - b.slot);
  data.revisions[slot] = revision;
}

// The firmware collects the steps and uses them in the next Apply.
async function stage(call, steps) {
  let body = uint(1, 0);
  for (const [index, step] of steps.entries()) {
    const entry = message(2, stepBody(step));
    if (frame([...body, ...entry]).length > maxStageBytes) {
      await call(request.stage, response.status, body);
      body = uint(1, index);
    }
    body = [...body, ...entry];
  }
  await call(request.stage, response.status, body);
}

// The firmware refuses a name that another slot has, and more macros than its memory holds. So frees
// names and memory first.
function inOrder(slots, original, draft) {
  const size = (macro) => macro ? usedPoolBytes([macro]) : 0;
  const growth = (slot) => size(slotOf(draft, slot)) - size(slotOf(original, slot));
  const waiting = [...slots].sort((a, b) => growth(a) - growth(b));
  const names = new Map(original.macros.map(({ slot, name }) => [slot, name]));
  const ordered = [];
  while (waiting.length) {
    const free = waiting.findIndex((slot) => {
      const name = slotOf(draft, slot)?.name;
      return ![...names].some(([other, taken]) => other !== slot && taken && taken === name);
    });
    const [slot] = waiting.splice(Math.max(free, 0), 1);
    names.set(slot, slotOf(draft, slot)?.name);
    ordered.push(slot);
  }
  return ordered;
}

// Stores each changed macro, then the global setting. The device stores each of them completely or
// not at all. Stops at the first failure; `stored` of the error has what the device holds by then.
export async function saveMacros(call, original, draft, confirmDiscard = () => false) {
  let stored = { ...original, revisions: [...original.revisions] };
  const changedSlots = original.revisions.map((_, slot) => slot)
    .filter((slot) => !sameMacro(slotOf(original, slot), slotOf(draft, slot)));

  const saveSlot = (slot) => {
    const macro = slotOf(draft, slot);
    return {
      name: `「${(macro ?? slotOf(original, slot)).name}」`,
      unchanged: () => sameMacro(slotOf(stored, slot), slotOf(original, slot)),
      async run() {
        const previous = slotOf(stored, slot);
        const newSteps = macro && !(previous && sameSteps(previous.steps, macro.steps));
        if (newSteps) await stage(call, macro.steps);
        storeSlot(stored, slot, await apply(
          async () => parseSlot(await call(request.apply, response.get, [
            ...uint(1, slot), ...uint(2, stored.revisions[slot]),
            ...(macro ? string(3, macro.name) : uint(5, 1)),
            ...(newSteps ? uint(4, macro.steps.length) : []),
          ])),
          () => readSlot(call, slot),
          (actual) => sameMacro(actual.macro, macro),
        ));
      },
    };
  };
  const saveGlobals = {
    name: "マクロの共通設定",
    unchanged: () => stored.tapMs === original.tapMs,
    async run() {
      Object.assign(stored, await apply(
        async () => parseGlobals(await call(request.applyGlobals, response.globals, [
          ...uint(1, stored.globalsRevision), ...uint(2, draft.tapMs),
        ])),
        () => readGlobals(call),
        (actual) => actual.tapMs === draft.tapMs,
      ));
    },
  };

  await saveChanges([
    ...inOrder(changedSlots, original, draft).map(saveSlot),
    ...(draft.tapMs !== original.tapMs ? [saveGlobals] : []),
  ], {
    confirmDiscard,
    async discard() {
      await call(request.discard, response.status);
      stored = await readMacros(call);
    },
    stored: () => stored,
  });
  return stored;
}
