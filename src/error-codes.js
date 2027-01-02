// ErrorCode in the .proto files of the Rokibo subsystems, which all use the same numbers.
export const locked = 1;
export const invalidArgument = 2;
export const conflict = 3;
export const unsavedChanges = 4;
export const unsupported = 5;
export const storageFailed = 6;
export const stateUnknown = 7;
export const peripheralUnavailable = 8;

// For firmware without Apply.
export const outdatedFirmware = "この設定には、新しいファームウェアが必要です。キーボードのファームウェアを更新してください。";

// For settings that the connected device stores itself.
export const errorMessages = new Map([
  [locked, "キーボードで Studio をアンロックしてください。"],
  [invalidArgument, "機器が値を受け付けませんでした。設定は元の値のままです。"],
  [conflict, "機器側の設定が変わりました。読み直してください。"],
  [unsavedChanges, "機器に未保存の変更が残っているため、保存しませんでした。"],
  [storageFailed, "機器が保存に失敗しました。設定は元の値のままです。"],
  [stateUnknown, "保存に失敗し、一部の設定だけが変わった可能性があります。読み直して確認してください。"],
]);
