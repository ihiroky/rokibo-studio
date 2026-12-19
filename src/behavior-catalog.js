// Names and visibility of the runtime behaviors in the behavior lists.
//
// A runtime behavior is "unused" only when every reference Studio can see is
// known: keymap layers, combos and macro steps. Unused behaviors that are not
// customized are hidden; those whose bindings can change are free slots that
// the key behaviors page can turn into a new definition.

export function usedBehaviorIds({ layers, combos, macros }) {
  const used = new Set();
  for (const layer of layers ?? []) {
    for (const { behaviorId } of layer.bindings) used.add(behaviorId);
  }
  for (const combo of combos?.combos ?? []) used.add(combo.binding.behaviorId);
  for (const macro of macros ?? []) {
    for (const step of macro.steps) if (step.binding) used.add(step.binding.behaviorId);
  }
  return used;
}

// `used` is null when some references could not be read.
export function isUnused(entry, used) {
  return Boolean(used) && !entry.customized && !used.has(entry.behaviorId);
}

export function isFreeSlot(entry, used) {
  return !entry.fixedBindings && isUnused(entry, used);
}

// Adds the stored names and the hidden flag to the Studio behavior map, keeping
// the devicetree name as `deviceName`. Hidden behaviors stay in the map so
// existing bindings keep their labels.
export function applyRuntimeBehaviors(behaviors, runtime, used) {
  for (const entry of runtime) {
    const behavior = behaviors.get(entry.behaviorId);
    if (!behavior) continue;
    behavior.deviceName ??= behavior.name;
    behavior.name = entry.name || behavior.deviceName;
    behavior.runtime = true;
    behavior.hidden = isFreeSlot(entry, used);
  }
  return behaviors;
}
