// The ball's sensor settings, served by zmk-driver-pmw3610-with-custom-studio-rpc. Field numbers
// follow its proto/cormoran/pmw3610/pmw3610.proto.
// The half with the sensor stores them. Requests name it by `source`: 0 is the device on USB.
import { first, message, nested, uint } from "./protobuf.js";
import {
  conflict, invalidArgument, locked, outdatedFirmware, peripheralUnavailable, stateUnknown, storageFailed, unsavedChanges,
} from "./error-codes.js";

export const subsystem = "cormoran__pmw3610";

const request = { info: 1, getSettings: 8, apply: 9, discard: 10 };
const response = { error: 1, info: 2, deferred: 9, settings: 10 };
const peripheralResponse = 2;
const allSources = 0xffffffff;

// In the order of their field numbers in SensorSettings.
export const sensorFields = [
  "cpi", "report_interval_min_ms",
  "run_downshift_ms", "rest1_downshift_ms", "rest2_downshift_ms",
  "rest1_sample_ms", "rest2_sample_ms", "rest3_sample_ms",
  "force_awake",
];

const disconnected = "右側のセンサーの接続を確認し、読み直してください。";
const unavailable = `保存しませんでした。${disconnected}`;
const unconfirmed = "右側から応答がなく、保存できたか確認できませんでした。読み直して確認してください。";
const errors = new Map([
  [locked, "キーボードで Studio をアンロックしてください。"],
  [invalidArgument, "機器が値を受け付けませんでした。設定は元の値のままです。"],
  [conflict, "機器側の設定が変わりました。読み直してください。"],
  [unsavedChanges, "機器に未保存の変更が残っているため、保存しませんでした。"],
  [storageFailed, "機器が保存に失敗しました。設定は元の値のままです。"],
  [stateUnknown, "保存に失敗し、一部の設定だけが変わった可能性があります。読み直して確認してください。"],
  [peripheralUnavailable, unavailable],
]);

// Whether a save failed because the half with the sensor is not there.
export const isUnreachable = (message) => message === unavailable || message === unconfirmed;

// Whether a read failed for the same reason.
export const isDisconnected = ({ message, code }) => message === disconnected || code === peripheralUnavailable;

class NoAnswerError extends Error {}

// Waits for the answer that a dongle relays from a half as a notification.
function relayedAnswers(listen, timeout) {
  const answers = new Map();
  let notify = () => {};
  const stop = listen((payload) => {
    if (!payload.has(peripheralResponse)) return;
    const answer = nested(payload, peripheralResponse);
    answers.set(first(answer, 2, 0), { source: first(answer, 1, 0), result: nested(answer, 3) });
    notify();
  });
  const wait = (id) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new NoAnswerError(disconnected)), timeout);
    notify = () => {
      if (!answers.has(id)) return;
      clearTimeout(timer);
      resolve(answers.get(id));
    };
    notify();
  });
  return { wait, stop };
}

function check(result) {
  if (!result.has(response.error)) return result;
  const error = nested(result, response.error);
  throw Object.assign(new Error("機器が操作を拒否しました。"), { code: first(error, 2, 0) });
}

// `connection` has call(payload), listen(listener) and timeout.
async function send({ call, listen, timeout }, tag, body) {
  const relayed = relayedAnswers(listen, timeout);
  try {
    const result = check(await call(message(tag, body)));
    if (!result.has(response.deferred)) return { source: 0, result };
    const answer = await relayed.wait(first(nested(result, response.deferred), 1, 0));
    return { source: answer.source, result: check(answer.result) };
  } finally {
    relayed.stop();
  }
}

// Only the half with the sensor answers with a device.
async function find({ call, listen, timeout }) {
  const relayed = relayedAnswers(listen, timeout);
  try {
    let source = 0;
    let info = nested(check(await call(message(request.info, uint(1, allSources)))), response.info);
    if (!info.has(1)) {
      const id = first(info, 2, 0);
      if (!id) throw new Error(disconnected);
      const answer = await relayed.wait(id);
      source = answer.source;
      info = nested(check(answer.result), response.info);
    }
    if (!info.has(1)) throw new Error(disconnected);
    // A dongle answers 0 for itself, and drops the version of the half if it is outdated.
    if (!first(info, 3, 0)) throw new Error(outdatedFirmware);
    return [...uint(1, source), ...uint(2, first(nested(info, 1), 6, 0))];
  } finally {
    relayed.stop();
  }
}

function decodeState(target, { result }) {
  const state = nested(result, response.settings);
  const stored = nested(state, 3);
  const defaults = nested(state, 4);
  const initial = !first(state, 5, 0)
    && sensorFields.every((_, index) => first(stored, index + 1, 0) === first(defaults, index + 1, 0));
  const values = new Map(sensorFields.map((field, index) => {
    const value = first(stored, index + 1, 0);
    return [field, { value: field === "force_awake" ? value === 1 : value }];
  }));
  return { target, values, initial, revision: first(state, 6, 0) };
}

const get = async (connection, target) => decodeState(target, await send(connection, request.getSettings, target));

export async function readSensor(connection) {
  return get(connection, await find(connection));
}

// A dongle does not wait for the half with the sensor to reset its settings.
export async function waitForInitialSensor(connection, { target }) {
  const deadline = Date.now() + connection.timeout;
  for (;;) {
    const state = await get(connection, target).catch(() => null);
    if (state?.initial) return true;
    const rest = deadline - Date.now();
    if (rest <= 0) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(300, rest)));
  }
}

// The device stores all of the changes or none of them.
export async function saveSensor(connection, before, changes, confirmDiscard) {
  const { target } = before;
  const values = sensorFields.flatMap((field, index) => changes.has(field) ? uint(index + 1, Number(changes.get(field))) : []);
  const apply = async (revision) => {
    try {
      await send(connection, request.apply, [...target, ...uint(3, revision), ...message(4, values)]);
    } catch (error) {
      if (!(error instanceof NoAnswerError)) throw error;
      // The half may have stored the changes and only the answer got lost.
      const actual = await get(connection, target).catch(() => null);
      if (!actual) throw new Error(unconfirmed);
      if (![...changes].every(([field, value]) => actual.values.get(field).value === value)) {
        throw new Error("右側から応答がなく、保存できませんでした。");
      }
    }
  };
  try {
    await apply(before.revision).catch(async (error) => {
      if (error.code !== unsavedChanges || !confirmDiscard()) throw error;
      const stored = decodeState(target, await send(connection, request.discard, target));
      // `before` may include the discarded changes, so compare the values.
      if (![...changes.keys()].every((field) => stored.values.get(field).value === before.values.get(field).value)) {
        throw Object.assign(new Error(), { code: conflict });
      }
      await apply(stored.revision);
    });
  } catch (error) {
    throw new Error(errors.get(error.code) ?? error.message);
  }
}
