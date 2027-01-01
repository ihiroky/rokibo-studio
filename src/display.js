import { settingsPage } from "./settings-page.js";

// IPS dongle display settings.
export const displayView = (context) => settingsPage(context, {
  id: "display",
  label: "ディスプレイ",
  unsupported: "ディスプレイの設定には、対応ファームウェアを入れた IPS 付きドングルが必要です。",
  isSupported: (device) => device.supportsDisplaySettings,
  read: (device) => device.readDisplaySettings(),
  write: (device, ...args) => device.saveDisplaySettings(...args),
  check({ battery_good: good, battery_low: low }) {
    good.setCustomValidity(Number(good.value) < Number(low.value) ? "黄で表示する下限以上にしてください。" : "");
  },
  savedNotice: (changed) => changed.has("logo_ms")
    ? "設定を保存しました。ロゴの表示時間は次の起動から反映されます。" : "設定を保存しました。",
});
