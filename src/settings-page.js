// A page that edits a fixed set of firmware settings and saves them together.
// Form control names are the firmware's setting keys. A select stands for a boolean setting.
// A number input with data-scale shows the setting divided by that scale, for example mm for 0.01 mm.
// `read` and `write` return { values, revision }, and `write` stores all changes or none.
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
      if (input.type === "checkbox") input.checked = data.values[input.name];
      else input.value = String(input.type === "number" ? data.values[input.name] / scale(input) : data.values[input.name]);
    }
    check(form.elements);
  }

  function changes() {
    const changed = new Map();
    for (const input of inputs) {
      const value = input.type === "checkbox" ? input.checked
        : input.type === "number" ? unscale(input) : input.value === "true";
      // An empty field counts as a change so that saving reports it as missing.
      if (input.value === "" || value !== data.values[input.name]) changed.set(input.name, value);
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
      // If this fails, the draft stays on the page.
      const next = await write(current, data, changed, () => window.confirm(
        `ほかのアプリで変えた${label}の設定が、保存されないまま機器に残っています。残っている変更をすべて破棄して、今回の変更を保存しますか？`,
      ));
      if (device !== current) return;
      show(next);
      feedback("notice", savedNotice(changed));
    }, save);
  });
  reload.addEventListener("click", () => refresh(`${label}の設定を読み直しました。`));

  return { update, loadIfNeeded };
}
