// Names and visibility of the runtime behaviors in the behavior lists.
//
// A runtime behavior is "unused" only when every reference Studio can see is
// known: keymap layers, combos and macro steps. Unused behaviors that are not
// customized are hidden; those whose bindings can change are free slots that
// the key behaviors page can turn into a new definition.

const definitionTitles = { "mod-morph": "Mod-Morph", "tap-dance": "Tap Dance" };

// Holds the entry keys: a behavior ID, or a behavior ID and its first parameter.
export function usedBehaviorKeys({ layers, combos, macros }) {
  const used = new Set();
  const add = ({ behaviorId, param1 }) => used.add(String(behaviorId)).add(`${behaviorId}:${param1}`);
  for (const layer of layers ?? []) layer.bindings.forEach(add);
  for (const combo of combos?.combos ?? []) add(combo.binding);
  for (const macro of macros ?? []) {
    for (const step of macro.steps) if (step.binding) add(step.binding);
  }
  return used;
}

// `used` is null when some references could not be read.
export function isUnused(entry, used) {
  return Boolean(used) && !entry.customized && !used.has(entry.key);
}

export function isFreeSlot(entry, used) {
  return !entry.fixedBindings && isUnused(entry, used);
}

export const isDefinition = (entry) => entry.definitionId !== undefined;

export const definitionName = (entry) => entry.name || `${definitionTitles[entry.kind]} ${entry.definitionId}`;

// Adds the stored names and the hidden flag to the Studio behavior map, keeping
// the devicetree name as `deviceName`. Hidden behaviors stay in the map so
// existing bindings keep their labels. The tap-dance and mod-morph behaviors
// offer their definitions as the choices of the first parameter.
export function applyRuntimeBehaviors(behaviors, runtime, used) {
  const definitions = new Map();
  for (const entry of runtime) {
    const behavior = behaviors.get(entry.behaviorId);
    if (!behavior) continue;
    behavior.runtime = true;
    if (isDefinition(entry)) {
      if (!definitions.has(behavior)) definitions.set(behavior, []);
      if (isFreeSlot(entry, used)) continue;
      const name = entry.customized ? definitionName(entry) : `未定義 (ID ${entry.definitionId})`;
      definitions.get(behavior).push({ kind: "constant", name, value: entry.definitionId });
      continue;
    }
    behavior.deviceName ??= behavior.name;
    behavior.name = entry.name || behavior.deviceName;
    behavior.hidden = isFreeSlot(entry, used);
  }
  for (const [behavior, choices] of definitions) {
    behavior.definitions = true;
    behavior.sets = [[choices, []]];
    behavior.hidden = !choices.length;
  }
  return behaviors;
}

// Every macro shares one behavior; its parameter is the macro's slot. Offers the
// macros by name, plus empty slots that something still refers to.
export function applyMacros(behaviors, { macros, maxEntries }, used) {
  const behavior = [...behaviors.values()].find(({ name }) => name === "Runtime Macro");
  if (!behavior) return behaviors;
  const names = new Map(macros.map(({ slot, name }) => [slot, name]));
  const choices = [];
  for (let slot = 0; slot < maxEntries; slot++) {
    if (!names.has(slot) && used && !used.has(`${behavior.id}:${slot}`)) continue;
    choices.push({ kind: "constant", name: names.get(slot) ?? `未定義 (スロット ${slot})`, value: slot });
  }
  behavior.definitions = true;
  behavior.sets = [[choices, []]];
  behavior.hidden = !choices.length;
  return behaviors;
}
