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
