export function connectionView({ working, busy, feedback }) {
  const page = document.getElementById("connection");
  const status = document.getElementById("connection-settings-status");
  const controls = document.getElementById("connection-controls");
  const profiles = document.getElementById("connection-profiles");
  const reload = document.getElementById("connection-reload");
  const priorities = controls.querySelectorAll("[data-output]");
  let device;
  let data;
  let requested = false;

  function update(next) {
    if (device !== next) {
      device = next;
      data = undefined;
      requested = false;
      profiles.replaceChildren();
      status.textContent = "";
      if (!device) status.textContent = "接続すると、キーボードのプロファイルを表示します。";
      else if (!device.supportsConnectionSettings) status.textContent = "このファームウェアは接続先の管理に対応していません。";
    }
    reload.hidden = !device?.supportsConnectionSettings;
    reload.disabled = busy();
    controls.hidden = !data;
    controls.disabled = busy();
  }

  function loadIfNeeded() {
    if (!page.hidden && !busy() && device?.supportsConnectionSettings && !requested) void refresh();
  }

  async function read(current) {
    const next = await current.readConnectionSettings();
    if (device !== current) return;
    data = next;
    for (const button of priorities) {
      button.setAttribute("aria-pressed", String(button.dataset.output === data.priority));
    }
    profiles.replaceChildren(...data.profiles.map(profileRow));
    status.textContent = data.profiles.length ? "" : "利用できる Bluetooth プロファイルがありません。";
  }

  function refresh() {
    if (busy() || !device?.supportsConnectionSettings) return;
    requested = true;
    const current = device;
    if (!data) status.textContent = "接続設定を読み取っています…";
    return working(async () => {
      try {
        await read(current);
      } catch (error) {
        if (device !== current) return;
        if (!data) status.textContent = "接続設定を読み取れませんでした。";
        throw error;
      }
    });
  }

  async function change(write, success) {
    if (busy() || !data) return;
    const current = device;
    const focused = document.activeElement;
    await working(async () => {
      try {
        await write(current);
      } catch (error) {
        if (device === current) throw error;
        return;
      }
      if (device !== current) return;
      try {
        await read(current);
      } catch {
        if (device === current) throw new Error("変更しましたが、その後の設定を読み取れませんでした。入力先が変わると、今の接続では通信できなくなることがあります。「読み直す」で確認するか、接続し直してください。");
      }
      if (device === current) feedback("notice", success);
    });
    if (focused && device === current && !page.hidden && document.activeElement === document.body) {
      (focused.isConnected ? focused : reload).focus();
    }
  }

  function button(label, type = "button") {
    const control = document.createElement("button");
    control.className = "secondary";
    control.type = type;
    control.textContent = label;
    return control;
  }

  function profileRow(profile) {
    const { index, name, address, open, connected, active } = profile;
    const row = document.createElement("li");
    const title = document.createElement("h4");
    const profileLabel = `プロファイル ${index}`;
    title.textContent = name ? `${profileLabel} · ${name}` : profileLabel;
    const details = document.createElement("p");
    details.className = "field-state";
    details.textContent = [active ? "選択中" : "", open ? "未ペアリング" : connected ? "接続中" : "未接続", address]
      .filter(Boolean).join(" · ");
    const actions = document.createElement("div");
    actions.className = "connection-actions";
    const select = button("切り替える");
    select.disabled = active;
    select.setAttribute("aria-label", `${profileLabel}に切り替える`);
    select.addEventListener("click", () => change((current) => current.switchProfile(index), "プロファイルを切り替えました。"));
    actions.append(select);
    row.append(title, details, actions);
    if (open) return row;

    const unpair = button("ペアリング解除");
    unpair.setAttribute("aria-label", `${profileLabel}のペアリングを解除`);
    unpair.addEventListener("click", () => {
      if (window.confirm(`${title.textContent}のペアリングを解除しますか？`)) {
        void change((current) => current.unpairProfile(index), "ペアリングを解除しました。");
      }
    });
    actions.append(unpair);

    const form = document.createElement("form");
    form.className = "connection-actions profile-name";
    const label = document.createElement("label");
    label.textContent = "名前";
    label.htmlFor = `profile-name-${index}`;
    const input = document.createElement("input");
    input.type = "text";
    input.id = label.htmlFor;
    input.maxLength = 31;
    input.value = name;
    input.setAttribute("aria-label", `${profileLabel}の名前`);
    const save = button("名前を保存", "submit");
    save.disabled = true;
    input.addEventListener("input", () => {
      input.setCustomValidity("");
      save.disabled = input.value.trim() === name;
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const next = input.value.trim();
      if (save.disabled) return;
      if (new TextEncoder().encode(next).length > 31) {
        input.setCustomValidity("名前は UTF-8 で31バイト以内にしてください。");
        input.reportValidity();
        return;
      }
      void change((current) => current.setProfileName(index, next), "プロファイル名を保存しました。");
    });
    form.append(label, input, save);
    row.append(form);
    return row;
  }

  reload.addEventListener("click", refresh);
  for (const button of priorities) {
    button.addEventListener("click", () => {
      const { output } = button.dataset;
      if (output === data.priority) return;
      const label = button.textContent;
      if (window.confirm(`入力の出力優先順位を ${label} に変更しますか？ 入力先が変わると、Studio との通信が途切れます。続けて変更するには、再接続とアンロックが必要になる場合があります。`)) {
        void change((current) => current.setOutputPriority(output), "出力優先順位を変更しました。");
      }
    });
  }
  return { update, loadIfNeeded };
}
