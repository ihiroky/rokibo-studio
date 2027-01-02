// Saving through the Apply requests, which store one thing completely or not at all.
import { conflict, errorMessages, unsavedChanges } from "./error-codes.js";

// Sends one Apply. If only its answer got lost, reads back whether the device stored the change.
export async function apply(send, read, isStored) {
  try {
    return await send();
  } catch (error) {
    if (!error.timedOut) throw error;
    const actual = await read().catch(() => null);
    if (!actual) throw new Error("機器から応答がなく、保存できたか確認できませんでした。読み直して確認してください。");
    if (!isStored(actual)) throw new Error("機器から応答がなく、保存できませんでした。");
    return actual;
  }
}

// Runs `changes` in order and stops at the first failure. `discard` drops what another client left
// unsaved on the device and reads it again, if `confirmDiscard` agrees. Then `unchanged` of a change
// tells whether the device still has what the change is based on.
export async function saveChanges(changes, { confirmDiscard, discard, stored }) {
  for (const change of changes) {
    try {
      await change.run().catch(async (error) => {
        if (error.code !== unsavedChanges || !confirmDiscard()) throw error;
        await discard();
        // The draft may be based on the discarded changes, so compare the values.
        if (!change.unchanged()) throw Object.assign(new Error(), { code: conflict });
        await change.run();
      });
    } catch (error) {
      throw Object.assign(new Error(`${change.name}を保存できませんでした。${errorMessages.get(error.code) ?? error.message}`), { stored: stored() });
    }
  }
}
