// A page that edits a fixed set of firmware settings and saves them together.
// Form control names are the firmware's setting keys. A select stands for a boolean setting.
// A number input with data-scale shows the setting divided by that scale, for example mm for 0.01 mm.
// The element IDs start with `id`; `label` names the settings in messages.
export function settingsPage({ working, busy, feedback }, {
  id, label, unsupported, isSupported, read, write, check = () => {}, savedNotice = () => "設定を保存しました。",
}) {
  const page = document.getElementById(id);
  const status = document.getElementById(`${id}-status`);
  const form = document.getElementById(`${id}-settings`);
  const controls = document.getElementById(`${id}-controls`);
  const reload = document.getElementById(`${id}-reload`);
  const save = document.getElementById(`${id}-save`);
  const inputs = [...form.elements].filter(({ name }) => name);
  let device;
  let data;
  let requested = false;

  const scale = (input) => Number(input.dataset.scale ?? 1);
  // Drops the floating-point error (0.29 * 100), but keeps excess decimals so that validation reports them.
  const unscale = (input) => Number((Number(input.value) * scale(input)).toFixed(6));
  const supported = () => Boolean(device && isSupported(device));

  function update(next) {
    if (device !== next) {
      device = next;
      data = undefined;
      requested = false;
      status.textContent = !device ? `接続すると、${label}の設定を表示します。` : supported() ? "" : unsupported;
    }
    status.hidden = !status.textContent;
    form.hidden = !supported();
    controls.disabled = busy() || !data;
    reload.disabled = busy();
    save.disabled = busy() || !data || !changes().size;
  }

  function loadIfNeeded() {
    if (!page.hidden && !busy() && supported() && !requested) void refresh();
  }

  function show(next) {
    data = next;
    for (const input of inputs) {
      if (input.type === "checkbox") input.checked = data[input.name];
      else input.value = String(input.type === "number" ? data[input.name] / scale(input) : data[input.name]);
    }
    check(form.elements);
  }

  function changes() {
    const changed = new Map();
    for (const input of inputs) {
      const value = input.type === "checkbox" ? input.checked
        : input.type === "number" ? unscale(input) : input.value === "true";
      // An empty field counts as a change so that saving reports it as missing.
      if (input.value === "" || value !== data[input.name]) changed.set(input.name, value);
    }
    return changed;
  }

  function refresh(notice) {
    if (busy() || !supported()) return;
    requested = true;
    const current = device;
    if (!data) status.textContent = `${label}の設定を読み取っています…`;
    return working(async () => {
      try {
        const next = await read(current);
        if (device !== current) return;
        show(next);
        status.textContent = "";
        if (notice) feedback("notice", notice);
      } catch (error) {
        if (device !== current) return;
        if (!data) status.textContent = `${label}の設定を読み取れませんでした。`;
        throw error;
      }
    });
  }

  form.addEventListener("input", () => {
    check(form.elements);
    save.disabled = busy() || !data || !changes().size;
  });
  // The browser cannot focus an invalid field inside a closed section.
  form.addEventListener("invalid", (event) => {
    const section = event.target.closest("details");
    if (section) section.open = true;
  }, true);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy() || !data) return;
    const current = device;
    const changed = changes();
    if (!changed.size) return;
    void working(async () => {
      let failure;
      try {
        await write(current, changed);
      } catch (error) {
        failure = error;
      }
      if (device !== current) return;
      let next;
      try {
        next = await read(current);
      } catch {
        throw new Error("保存後の設定を読み取れませんでした。「読み直す」で反映された値を確認してください。");
      }
      if (device !== current) return;
      if (failure || [...changed].some(([key, value]) => next[key] !== value)) {
        // Keep the draft. Only values the device did not take still count as changes.
        data = next;
        throw failure ?? new Error("保存した値を確認できませんでした。");
      }
      show(next);
      feedback("notice", savedNotice(changed));
    }, save);
  });
  reload.addEventListener("click", () => refresh(`${label}の設定を読み直しました。`));

  return { update, loadIfNeeded };
}
