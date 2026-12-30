import { settingsPage } from "./settings-page.js";

// Gesture parameters of zmk-module-virtual-touchpad.
export const touchpadView = (context) => settingsPage(context, {
  id: "touchpad",
  label: "タッチパッド",
  unsupported: "タッチパッドの設定には、対応ファームウェアが必要です。",
  isSupported: (device) => device.supportsTouchpadSettings,
  read: (device) => device.readTouchpadSettings(),
  write: (device, changes) => device.saveTouchpadSettings(changes),
  savedNotice: () => "設定を保存しました。次のタッチパッド操作から反映されます。",
});
