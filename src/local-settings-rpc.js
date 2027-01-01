// Settings that the connected device stores itself: the display of the IPS dongle and the virtual
// touchpad. Their subsystems use the same messages apart from the fields. See
// proto/rokibo/display/display.proto in zmk-config-rokibo_rev2 and
// proto/ihiroky/virtual_touchpad/virtual_touchpad.proto in zmk-module-virtual-touchpad.
import { first, message, nested, uint } from "./protobuf.js";
import {
  conflict, invalidArgument, locked, outdatedFirmware, stateUnknown, storageFailed, unsavedChanges,
} from "./error-codes.js";

const request = { get: 1, apply: 2, discard: 3 };
const settingsResponse = 2;

// `fields` are in the order of their field numbers in Settings.
export const display = {
  subsystem: "rokibo__display",
  fields: ["auto_off_seconds", "logo_ms", "battery_low", "battery_good", "layout_us"],
  flags: ["layout_us"],
};
export const touchpad = {
  subsystem: "ihiroky__virtual_touchpad",
  fields: [
    "scroll_scale_percent", "swipe_scale_percent", "zoom_counts", "start_threshold", "min_contact_ms",
    "settle_ms", "settle_max_ms", "coast_speed", "coast_drop_percent", "coast_boost_percent", "coast_stop",
    "coast_ms", "inertia_ms", "invert_x", "invert_y", "invert_zoom",
  ],
  flags: ["invert_x", "invert_y", "invert_zoom"],
};

const errors = new Map([
  [locked, "キーボードで Studio をアンロックしてください。"],
  [invalidArgument, "機器が値を受け付けませんでした。設定は元の値のままです。"],
  [conflict, "機器側の設定が変わりました。読み直してください。"],
  [unsavedChanges, "機器に未保存の変更が残っているため、保存しませんでした。"],
  [storageFailed, "機器が保存に失敗しました。設定は元の値のままです。"],
  [stateUnknown, "保存に失敗し、一部の設定だけが変わった可能性があります。読み直して確認してください。"],
]);

function decodeState({ fields, flags }, state) {
  const stored = nested(state, 2);
  return {
    values: Object.fromEntries(fields.map((field, index) => {
      const value = first(stored, index + 1, 0);
      return [field, flags.includes(field) ? value === 1 : value];
    })),
    revision: first(state, 5, 0),
  };
}

// `call(requestTag, responseTag, body)` sends a request to the subsystem of `type`.
export async function readLocalSettings(call, type) {
  try {
    return decodeState(type, await call(request.get, settingsResponse));
  } catch (error) {
    // Older firmware has the subsystem, but refuses all requests to it.
    if (error.refused) throw new Error(outdatedFirmware);
    throw error;
  }
}

// The device stores all of the changes or none of them. Returns the stored state.
export async function saveLocalSettings(call, type, before, changes, confirmDiscard) {
  const values = type.fields.flatMap((field, index) => changes.has(field) ? uint(index + 1, Number(changes.get(field))) : []);
  const apply = async (revision) => {
    try {
      return decodeState(type, await call(request.apply, settingsResponse, [...uint(1, revision), ...message(2, values)]));
    } catch (error) {
      if (!error.timedOut) throw error;
      // The device may have stored the changes and only the answer got lost.
      const actual = await readLocalSettings(call, type).catch(() => null);
      if (!actual) throw new Error("機器から応答がなく、保存できたか確認できませんでした。読み直して確認してください。");
      if (![...changes].every(([field, value]) => actual.values[field] === value)) {
        throw new Error("機器から応答がなく、保存できませんでした。");
      }
      return actual;
    }
  };
  try {
    return await apply(before.revision).catch(async (error) => {
      if (error.code !== unsavedChanges || !confirmDiscard()) throw error;
      const stored = decodeState(type, await call(request.discard, settingsResponse));
      // `before` may include the discarded changes, so compare the values.
      if (![...changes.keys()].every((field) => stored.values[field] === before.values[field])) {
        throw Object.assign(new Error(), { code: conflict });
      }
      return apply(stored.revision);
    });
  } catch (error) {
    throw new Error(errors.get(error.code) ?? error.message);
  }
}
