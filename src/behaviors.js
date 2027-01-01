import { bindingEditor } from "./binding-editor.js";
import { flavors, maxNameBytes, nameBytes, sameBehavior, sameRules } from "./behavior-rpc.js";
import {
  applyRuntimeBehaviors, definitionName, isDefinition, isFreeSlot, isUnused, usedBehaviorKeys,
} from "./behavior-catalog.js";
import { bindingLabel, modifierOptions } from "./keycodes.js";
import { checkbox, displayOptions, element, labeled, nextId, numberInput } from "./fields.js";

const page = element("behaviors");
const status = element("behavior-status");
const retry = element("behavior-retry");
const reload = element("behavior-reload");
const discard = element("behavior-discard");
const save = element("behavior-save");
const editor = element("behavior-editor");
const editorForm = element("behavior-editor-form");
const editorFields = element("behavior-editor-fields");
const editorError = element("behavior-editor-error");
const resetButton = element("behavior-reset");

const flavorLabels = {
  "hold-preferred": "長押し優先",
  balanced: "バランス",
  "tap-preferred": "タップ優先",
  "tap-unless-interrupted": "割り込みがなければタップ",
};
const flavorHints = {
  "hold-preferred": "判定時間を過ぎるか、ほかのキーを押すと長押しにします。",
  balanced: "判定時間を過ぎるか、ほかのキーを押して離すと長押しにします。",
  "tap-preferred": "判定時間を過ぎたときだけ長押しにします。",
  "tap-unless-interrupted": "判定時間内にほかのキーを押したときだけ長押しにします。",
};
const kindTitles = { "hold-tap": "Hold-Tap", "mod-morph": "Mod-Morph", "tap-dance": "Tap Dance" };


function modifierGroup(legendText, mask, hint) {
  const group = document.createElement("fieldset");
  group.className = "binding-modifiers";
  const legend = document.createElement("legend");
  legend.textContent = legendText;
  group.append(legend);
  if (hint) group.append(Object.assign(document.createElement("p"), { className: "hint", textContent: hint }));
  const inputs = modifierOptions.map(([bit, caption]) => {
    const item = checkbox(caption, Boolean(mask & bit));
    item.input.value = bit;
    group.append(item.label);
    return item.input;
  });
  return { group, read: () => inputs.reduce((value, input) => input.checked ? value | Number(input.value) : value, 0) };
}

function modifierNames(mask) {
  return modifierOptions.filter(([bit]) => mask & bit).map(([, name]) => name).join(" または ") || "修飾キーなし";
}

export function behaviorView({ working, busy, feedback, onBehaviorsSaved }) {
  let device;
  let attempted = false;
  let keymap;
  let originalBehaviors = [];
  let draftBehaviors = new Map();
  // Read only to tell which behaviors macros use; they are edited on the macro and combo page.
  let macros;
  // Combos for usage checks: undefined without combo support, null if they could not be read.
  let combos;
  let editing;
  let adding = false;
  let readEditor;
  let readName;

  const behaviorName = (id) => keymap?.behaviors.get(id)?.name ?? `Behavior ${id}`;
  const defaultEntryName = (entry) => isDefinition(entry) ? definitionName({ ...entry, name: "" })
    : keymap?.behaviors.get(entry.behaviorId)?.deviceName ?? behaviorName(entry.behaviorId);
  const entryName = (entry) => entry.name || defaultEntryName(entry);
  const usedKeys = () => combos === null || macros === null ? null : usedBehaviorKeys({
    layers: keymap.layers, combos, macros: macros?.macros,
  });
  // Unused regardless of stored rules: resetting such a definition hides it.
  const unreferenced = (entry, used) => !entry.fixedBindings && isUnused({ ...entry, customized: false }, used);
  const removable = (entry, used) => isDefinition(entry) || unreferenced(entry, used);
  const visible = (original, draft, used) => draft.added || original.customized || !isUnused(original, used);
  const freeSlots = (kind, used) => originalBehaviors.filter((original) =>
    original.kind === kind && isFreeSlot(original, used) && !draftBehaviors.get(original.key).added);
  const managedIds = () => new Set(originalBehaviors.map(({ behaviorId }) => behaviorId));
  const describe = (binding) => {
    const { primary, secondary } = bindingLabel(binding, keymap.behaviors.get(binding.behaviorId), keymap.layers, displayOptions());
    return secondary ? `${primary}（${secondary}）` : primary;
  };
  // Runtime definitions cannot call each other; the firmware rejects such bindings.
  const selectableBehaviors = () => new Map([...keymap.behaviors].filter(([id]) => !managedIds().has(id)));

  function behaviorsChanged() {
    return originalBehaviors.some((entry) => {
      const draft = draftBehaviors.get(entry.key);
      return draft.reset || draft.added || !sameBehavior(entry, draft);
    });
  }

  const unsaved = behaviorsChanged;

  function updateControls() {
    const pending = unsaved();
    save.disabled = discard.disabled = busy() || !pending;
    reload.disabled = retry.disabled = busy();
    for (const button of page.querySelectorAll(".combo-list button")) button.disabled = busy();
    if (keymap) {
      const used = usedKeys();
      for (const button of page.querySelectorAll("[data-add]")) {
        button.disabled = busy() || !freeSlots(button.dataset.add, used).length;
      }
    }
    element("behavior-pending").textContent = pending ? "未保存の変更があります。" : "";
  }

  function summary(entry) {
    if (entry.kind === "hold-tap") {
      const parts = [
        `長押し ${behaviorName(entry.holdBehaviorId)} / タップ ${behaviorName(entry.tapBehaviorId)}`,
        flavorLabels[flavors[entry.flavor]] ?? `判定方式 ${entry.flavor}`,
        `判定 ${entry.tappingTermMs} ms`,
      ];
      if (entry.quickTapMs >= 0) parts.push(`連続タップ ${entry.quickTapMs} ms`);
      return parts.join(" · ");
    }
    if (entry.kind === "mod-morph") {
      if (!entry.mods) return `${describe(entry.normal)}（切り替える修飾キーは未設定）`;
      return `通常は ${describe(entry.normal)}、${modifierNames(entry.mods)} を押していれば ${describe(entry.morph)}`;
    }
    const taps = entry.bindings.map((binding, i) => `${i + 1} 回: ${describe(binding)}`).join(" / ");
    return `${taps} · ${entry.tappingTermMs} ms`;
  }

  function entryButton(title, detail, onClick, slot) {
    const row = document.createElement("li");
    const button = Object.assign(document.createElement("button"), { type: "button", className: "combo-entry secondary" });
    if (slot !== undefined) button.dataset.slot = slot;
    const heading = document.createElement("strong");
    heading.textContent = title;
    const text = document.createElement("span");
    text.textContent = detail;
    button.append(heading, text);
    button.addEventListener("click", onClick);
    row.append(button);
    return row;
  }

  function renderBehaviors() {
    const used = usedKeys();
    for (const kind of Object.keys(kindTitles)) {
      const list = page.querySelector(`[data-kind="${kind}"]`);
      list.replaceChildren();
      const all = originalBehaviors.filter((entry) => entry.kind === kind);
      const entries = all.filter((original) => visible(original, draftBehaviors.get(original.key), used))
        .sort((a, b) => entryName(draftBehaviors.get(a.key)).localeCompare(entryName(draftBehaviors.get(b.key))));
      for (const original of entries) {
        const entry = draftBehaviors.get(original.key);
        const notes = [];
        if (entry.added) notes.push("追加");
        else if (entry.reset) notes.push(removable(original, used) ? "保存すると削除します" : "保存すると初期設定に戻ります");
        else if (entry.customized && !isDefinition(entry)) notes.push("初期設定から変更済み");
        if (entry.reset || entry.added || !sameBehavior(original, entry)) notes.push("未保存");
        const detail = `${entry.reset ? (isDefinition(entry) ? "削除" : "初期設定")
          : isDefinition(entry) && !entry.customized ? "未定義。割り当てたキーを押しても何もしません" : summary(entry)}${notes.length ? ` · ${notes.join(" · ")}` : ""}`;
        const row = entryButton(entryName(entry), detail, () => openBehavior(original.key));
        row.querySelector("button").dataset.key = original.key;
        list.append(row);
      }
      const free = freeSlots(kind, used).length;
      page.querySelector(`[data-free="${kind}"]`).textContent = used === null
        ? "使用状況を確認できないため、すべての定義を表示しています。"
        : `あと ${free} 件追加できます。`;
      page.querySelector(`[data-empty="${kind}"]`).hidden = Boolean(list.children.length);
      list.closest("section").hidden = !all.length;
    }
  }

  function render() {
    const loaded = Boolean(keymap);
    element("behavior-content").hidden = !loaded;
    if (!loaded) return;
    element("behavior-definitions-unsupported").hidden = device?.supportsRuntimeBehaviors;
    renderBehaviors();
    updateControls();
  }

  function keepSaved(saved) {
    const drafts = new Map(draftBehaviors);
    setDrafts(originalBehaviors.map((entry) => saved.get(entry.key) ?? entry));
    for (const [key, entry] of drafts) if (!saved.has(key)) draftBehaviors.set(key, entry);
    render();
  }

  function setDrafts(behaviors) {
    originalBehaviors = behaviors;
    draftBehaviors = new Map(behaviors.map((entry) => [entry.key, structuredClone(entry)]));
    render();
  }

  async function load() {
    if (!device || busy() || !device.supportsRuntimeBehaviors) return;
    attempted = true;
    const current = device;
    await working(async () => {
      feedback("behavior-status", "キー動作を読み込んでいます。");
      retry.hidden = true;
      try {
        const behaviors = await current.readBehaviorSettings();
        const macroList = current.supportsMacros ? await current.readMacros().catch(() => null) : undefined;
        const comboList = current.supportsCombos ? await current.readCombos().catch(() => null) : undefined;
        const layout = await current.keymapEditor();
        if (device !== current) return;
        keymap = layout;
        combos = comboList;
        macros = macroList;
        setDrafts(behaviors);
        feedback("behavior-status");
      } catch (error) {
        if (device !== current) return;
        feedback("behavior-status", "キー動作を読み込めませんでした。");
        retry.hidden = Boolean(keymap);
        throw error;
      }
    });
  }

  function bindingField(caption, binding) {
    const wrap = document.createElement("div");
    wrap.className = "behavior-binding";
    const select = Object.assign(document.createElement("select"), { id: nextId("behavior"), required: true });
    const parameters = document.createElement("div");
    wrap.append(labeled(caption, select), parameters);
    const read = bindingEditor(select, parameters, keymap.layers, {
      behaviors: selectableBehaviors(), layout: displayOptions().layout,
    }, binding);
    return { element: wrap, read };
  }

  function behaviorSelect(caption, current, disabled, hint) {
    const select = Object.assign(document.createElement("select"), { id: nextId("behavior"), required: true, disabled });
    const choices = disabled ? new Map([[current, keymap.behaviors.get(current)]]) : selectableBehaviors();
    const sorted = [...choices].sort(([, a], [, b]) => (a?.name ?? "").localeCompare(b?.name ?? ""));
    select.replaceChildren(...sorted.map(([id]) => new Option(behaviorName(id), id)));
    if (!choices.has(current)) select.add(new Option(behaviorName(current), current));
    select.value = current;
    return { element: labeled(caption, select, hint), read: () => Number(select.value) };
  }

  function holdTapFields(entry) {
    const fixedHint = entry.fixedBindings ? "このキー動作の長押し先とタップ先は、キーマップの各キーで指定します。" : "";
    const hold = behaviorSelect("長押しの動作", entry.holdBehaviorId, entry.fixedBindings, fixedHint);
    const tap = behaviorSelect("タップの動作", entry.tapBehaviorId, entry.fixedBindings);
    const flavor = Object.assign(document.createElement("select"), { id: nextId("flavor"), required: true });
    flavor.replaceChildren(...flavors.map((name, i) => new Option(flavorLabels[name], i)));
    flavor.value = entry.flavor;
    const flavorField = labeled("判定方式", flavor, flavorHints[flavors[entry.flavor]]);
    flavor.addEventListener("change", () => {
      flavorField.querySelector(".hint").textContent = flavorHints[flavors[Number(flavor.value)]];
    });
    const term = numberInput(entry.tappingTermMs, 0, 32767);
    const quick = numberInput(entry.quickTapMs, -1, 32767);
    const idle = numberInput(entry.requirePriorIdleMs, -1, 32767);
    const details = document.createElement("details");
    details.className = "combo-group";
    details.append(Object.assign(document.createElement("summary"), { textContent: "詳細設定" }));
    const retro = checkbox("長押しと判定した後、ほかのキーを押さずに離したらタップを送る", entry.retroTap);
    const undecided = checkbox("判定が決まるまで長押しの動作を押しておく", entry.holdWhileUndecided);
    const linger = checkbox("タップと判定した後も、長押しの動作をタップの間だけ押しておく", entry.holdWhileUndecidedLinger);
    const onRelease = checkbox("長押しの判定をほかのキーを離すまで遅らせる", entry.holdTriggerOnRelease);
    details.append(
      labeled("直前の入力から長押しを無効にする時間（ms）", idle, "ほかのキーを離してからこの時間内に押すと、タップとして扱います。−1 で無効です。"),
      retro.label, undecided.label, linger.label, onRelease.label,
    );
    details.open = entry.requirePriorIdleMs >= 0 || entry.retroTap || entry.holdWhileUndecided || entry.holdTriggerOnRelease;
    editorFields.append(
      hold.element, tap.element, flavorField,
      labeled("タップと判定する時間（ms）", term, "この時間内に離すとタップ、超えて押し続けると長押しです。"),
      labeled("連続タップの猶予（ms）", quick, "前回のタップからこの時間内に押し続けると、長押しにせずタップを繰り返します。−1 で無効です。"),
      details,
    );
    return () => ({
      ...entry,
      holdBehaviorId: hold.read(), tapBehaviorId: tap.read(), flavor: Number(flavor.value),
      tappingTermMs: term.valueAsNumber, quickTapMs: quick.valueAsNumber, requirePriorIdleMs: idle.valueAsNumber,
      retroTap: retro.input.checked, holdWhileUndecided: undecided.input.checked,
      holdWhileUndecidedLinger: linger.input.checked, holdTriggerOnRelease: onRelease.input.checked,
    });
  }

  function modMorphFields(entry) {
    const normal = bindingField("通常時の動作", entry.normal);
    const mods = modifierGroup("条件となる修飾キー", entry.mods, "どれかを押しているときに、下の動作に切り替えます。");
    const morph = bindingField("条件を満たしたときの動作", entry.morph);
    const details = document.createElement("details");
    details.className = "combo-group";
    details.append(Object.assign(document.createElement("summary"), { textContent: "詳細設定" }));
    const keep = modifierGroup("切り替え後も送る修飾キー", entry.keepMods, "選ばなかった条件の修飾キーは、切り替え後の動作に送りません。");
    details.append(keep.group);
    details.open = Boolean(entry.keepMods);
    editorFields.append(normal.element, mods.group, morph.element, details);
    return () => ({ ...entry, normal: normal.read(), morph: morph.read(), mods: mods.read(), keepMods: keep.read() });
  }

  function tapDanceFields(entry) {
    const term = numberInput(entry.tappingTermMs, 0, 65535);
    const list = document.createElement("ol");
    list.className = "behavior-steps";
    const add = Object.assign(document.createElement("button"), { type: "button", className: "secondary", textContent: "タップ回数を追加" });
    let rows = [];
    function renderRows(bindings) {
      list.replaceChildren();
      rows = bindings.map((binding, i) => {
        const item = document.createElement("li");
        const field = bindingField(`${i + 1} 回タップ`, binding);
        item.append(field.element);
        if (bindings.length > 1) {
          const remove = Object.assign(document.createElement("button"), { type: "button", className: "text-button", textContent: "削除" });
          remove.setAttribute("aria-label", `${i + 1} 回タップを削除`);
          remove.addEventListener("click", () => renderRows(read().filter((_, index) => index !== i)));
          item.append(remove);
        }
        list.append(item);
        return field;
      });
      add.disabled = bindings.length >= entry.capacity;
    }
    const read = () => rows.map((row) => row.read());
    add.addEventListener("click", () => {
      const none = [...keymap.behaviors.values()].find(({ name }) => name === "Key Press");
      renderRows([...read(), { behaviorId: none?.id ?? -1, param1: 0x70004, param2: 0 }]);
      list.lastElementChild?.querySelector("select")?.focus();
    });
    renderRows(entry.bindings.length ? entry.bindings : [{ behaviorId: 0, param1: 0, param2: 0 }]);
    editorFields.append(
      labeled("判定時間（ms）", term, "最後にタップしてからこの時間が過ぎると、タップ回数に応じた動作を実行します。"),
      Object.assign(document.createElement("p"), { className: "hint", textContent: `最大 ${entry.capacity} 回まで設定できます。` }),
      list, add,
    );
    return () => ({ ...entry, tappingTermMs: term.valueAsNumber, bindings: read() });
  }

  function nameField(entry) {
    const input = Object.assign(document.createElement("input"), {
      id: nextId("behavior-name"), type: "text", value: entry.name ?? "", placeholder: defaultEntryName(entry),
      autocomplete: "off",
    });
    editorFields.append(labeled("名前", input,
      `キーマップとこの画面で表示する名前です。空欄にすると「${defaultEntryName(entry)}」と表示します。UTF-8 で ${maxNameBytes} バイトまでです。`));
    return () => input.value.trim();
  }

  function defaultName(kind) {
    const names = new Set([...draftBehaviors.values()].map(entryName));
    let number = 1;
    while (names.has(`${kindTitles[kind]} ${number}`)) number++;
    return `${kindTitles[kind]} ${number}`;
  }

  // `name` opens a free slot as a new definition with that name.
  function openBehavior(key, name) {
    if (busy()) return;
    const original = originalBehaviors.find((item) => item.key === key);
    const draft = draftBehaviors.get(key);
    adding = name !== undefined;
    const entry = adding ? { ...structuredClone(original), name } : draft;
    editing = key;
    editorFields.replaceChildren();
    editorError.hidden = true;
    element("behavior-editor-title").textContent = adding ? `${kindTitles[entry.kind]} を追加` : entryName(entry);
    element("behavior-editor-summary").textContent = adding
      ? "保存すると、キーマップやコンボで選べるようになります。"
      : entry.reset
        ? isDefinition(entry) ? "保存すると削除します。変更して適用すると、その内容を保存します。" : "保存すると初期設定に戻ります。変更して適用すると、その内容を保存します。"
        : "同じキー動作を割り当てたすべてのキーとコンボに反映します。押下中のキーには、押した時点の設定を使います。";
    const shown = entry.reset ? { ...original, customized: false, name: "" } : entry;
    readName = nameField(shown);
    readEditor = { "hold-tap": holdTapFields, "mod-morph": modMorphFields, "tap-dance": tapDanceFields }[entry.kind](shown);
    resetButton.hidden = adding || (!original.customized && !draft.customized && !draft.added);
    resetButton.textContent = draft.added ? "追加を取り消す"
      : removable(original, usedKeys()) ? "削除" : "初期設定に戻す";
    editor.showModal();
    editorFields.querySelector("input")?.focus();
  }

  editorForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!editorForm.reportValidity()) return;
    const value = { ...readEditor(), name: readName() };
    if (nameBytes(value.name) > maxNameBytes) {
      editorError.textContent = `名前は UTF-8 で ${maxNameBytes} バイト以内にしてください。`;
      editorError.hidden = false;
      return;
    }
    const bindings = value.kind === "mod-morph" ? [value.normal, value.morph] : value.kind === "tap-dance" ? value.bindings : [];
    if (bindings.some(({ behaviorId }) => behaviorId <= 0 || Number.isNaN(behaviorId))) {
      editorError.textContent = "動作を選んでください。";
      editorError.hidden = false;
      return;
    }
    const original = originalBehaviors.find(({ key }) => key === editing);
    if (adding || draftBehaviors.get(editing).added) {
      // A new definition stores its rules even when they match the devicetree.
      draftBehaviors.set(editing, { ...value, reset: false, added: true, customized: true });
    } else {
      const sameValues = sameRules(original, value) && value.name === original.name;
      const customized = original.customized || !sameRules(original, value) || Boolean(value.name);
      // Applying the values the device already uses keeps the entry as it was.
      draftBehaviors.set(editing, sameValues ? structuredClone(original) : { ...value, reset: false, customized });
    }
    editor.close();
    render();
    page.querySelector(`[data-key="${editing}"]`)?.focus();
  });
  resetButton.addEventListener("click", () => {
    const original = originalBehaviors.find(({ key }) => key === editing);
    const draft = draftBehaviors.get(editing);
    draftBehaviors.set(editing, original.customized && !draft.added
      ? { ...structuredClone(original), reset: true } : structuredClone(original));
    editor.close();
    render();
    page.querySelector(`[data-key="${editing}"]`)?.focus();
  });
  element("behavior-editor-cancel").addEventListener("click", () => editor.close());
  for (const button of page.querySelectorAll("[data-add]")) {
    button.addEventListener("click", () => {
      const [slot] = freeSlots(button.dataset.add, usedKeys());
      if (slot) openBehavior(slot.key, isDefinition(slot) ? defaultEntryName(slot) : defaultName(slot.kind));
    });
  }

  discard.addEventListener("click", () => setDrafts(originalBehaviors));
  for (const button of [reload, retry]) {
    button.addEventListener("click", () => {
      if (!unsaved() || window.confirm("キー動作の下書きを破棄して読み直しますか？")) void load();
    });
  }
  save.addEventListener("click", () => {
    if (busy() || !unsaved()) return;
    const current = device;
    const draft = [...draftBehaviors.values()];
    void working(async () => {
      let behaviors;
      try {
        behaviors = await current.saveBehaviorSettings(originalBehaviors, draft, () => window.confirm(
          "ほかのアプリで変えたキー動作が、保存されないまま機器に残っています。残っている変更をすべて破棄して、今回の変更を保存しますか？",
        ));
      } catch (error) {
        // Keep the drafts that are not stored yet, so that they can be saved again.
        if (device === current && error.saved?.size) {
          keepSaved(error.saved);
          applyRuntimeBehaviors(keymap.behaviors, originalBehaviors, usedKeys());
          onBehaviorsSaved?.();
        }
        throw error;
      }
      if (device !== current) return;
      applyRuntimeBehaviors(keymap.behaviors, behaviors, usedKeys());
      setDrafts(behaviors);
      onBehaviorsSaved?.();
      feedback("notice", "キー動作を保存しました。");
    }, save);
  });

  return {
    setDevice(next) {
      if (device === next) return;
      device = next;
      attempted = false;
      keymap = macros = combos = undefined;
      originalBehaviors = [];
      draftBehaviors.clear();
      editor.close();
      render();
      retry.hidden = true;
      status.hidden = false;
      status.textContent = !next ? "接続すると、機器のキー動作を表示します。"
        : next.supportsRuntimeBehaviors ? "キー動作を読み込んでいます。"
          : "キー動作の編集には対応ファームウェアが必要です。";
    },
    setLayers(layers) {
      if (!keymap) return;
      keymap.layers = layers;
      render();
    },
    // Combos or macros changed elsewhere; reload usage on the next visit unless a draft is open.
    markStale() {
      if (!unsaved()) attempted = false;
    },
    update() {
      updateControls();
      if (!page.hidden && device && !attempted && !busy()) void load();
    },
  };
}
