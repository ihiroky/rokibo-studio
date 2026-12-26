// IPS dongle display settings. Field names are the firmware's setting keys.
export function displayView({ working, busy, feedback }) {
  const page = document.getElementById("display");
  const status = document.getElementById("display-status");
  const form = document.getElementById("display-settings");
  const controls = document.getElementById("display-controls");
  const reload = document.getElementById("display-reload");
  const save = document.getElementById("display-save");
  const { battery_good: good, battery_low: low, layout_us: layout } = form.elements;
  const numbers = [form.elements.auto_off_seconds, form.elements.logo_ms, good, low];
  let device;
  let data;
  let requested = false;

  function update(next) {
    if (device !== next) {
      device = next;
      data = undefined;
      requested = false;
      status.textContent = !device ? "接続すると、ディスプレイの設定を表示します。"
        : device.supportsDisplaySettings ? "" : "ディスプレイの設定には、対応ファームウェアを入れた IPS 付きドングルが必要です。";
    }
    status.hidden = !status.textContent;
    form.hidden = !device?.supportsDisplaySettings;
    controls.disabled = busy() || !data;
    reload.disabled = busy();
    save.disabled = busy() || !data || !changes().size;
  }

  function loadIfNeeded() {
    if (!page.hidden && !busy() && device?.supportsDisplaySettings && !requested) void refresh();
  }

  function show(next) {
    data = next;
    for (const input of numbers) input.value = data[input.name];
    layout.value = data.layout_us ? "us" : "jis";
    checkOrder();
  }

  function changes() {
    const changed = new Map();
    for (const input of numbers) {
      if (input.value === "" || Number(input.value) !== data[input.name]) changed.set(input.name, Number(input.value));
    }
    if ((layout.value === "us") !== data.layout_us) changed.set("layout_us", layout.value === "us");
    return changed;
  }

  function checkOrder() {
    good.setCustomValidity(Number(good.value) < Number(low.value) ? "黄で表示する下限以上にしてください。" : "");
  }

  function refresh(notice) {
    if (busy() || !device?.supportsDisplaySettings) return;
    requested = true;
    const current = device;
    if (!data) status.textContent = "ディスプレイの設定を読み取っています…";
    return working(async () => {
      try {
        const next = await current.readDisplaySettings();
        if (device !== current) return;
        show(next);
        status.textContent = "";
        if (notice) feedback("notice", notice);
      } catch (error) {
        if (device !== current) return;
        if (!data) status.textContent = "ディスプレイの設定を読み取れませんでした。";
        throw error;
      }
    });
  }

  form.addEventListener("input", () => {
    checkOrder();
    save.disabled = busy() || !data || !changes().size;
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy() || !data) return;
    const current = device;
    const changed = changes();
    if (!changed.size) return;
    void working(async () => {
      let failure;
      try {
        await current.saveDisplaySettings(changed);
      } catch (error) {
        failure = error;
      }
      if (device !== current) return;
      let next;
      try {
        next = await current.readDisplaySettings();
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
      feedback("notice", changed.has("logo_ms")
        ? "設定を保存しました。ロゴの表示時間は次の起動から反映されます。" : "設定を保存しました。");
    });
  });
  reload.addEventListener("click", () => refresh("ディスプレイの設定を読み直しました。"));

  return { update, loadIfNeeded };
}
