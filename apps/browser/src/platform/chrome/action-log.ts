import {
  actionLogKey,
  actionLogLimit,
  isLoggedAction,
  readActionLog,
  type ActionLogEntry,
} from "../../core/actions/logs";

export function createActionLog(storage: chrome.storage.StorageArea) {
  // All writes go through the worker so concurrent command failures cannot
  // overwrite each other. Chrome storage preserves the log across worker wakes.
  let pending = Promise.resolve();
  return (
    event:
      | Omit<Extract<ActionLogEntry, { level: "error" }>, "at">
      | Omit<Extract<ActionLogEntry, { level: "info" }>, "at">,
  ) => {
    if (!isLoggedAction(event.action)) return Promise.resolve();
    pending = pending
      .then(async () => {
        const now = Date.now();
        const raw: unknown = (await storage.get(actionLogKey))[actionLogKey];
        const entries = readActionLog(raw, now);
        await storage.set({
          [actionLogKey]: [{ ...event, at: now }, ...entries].slice(
            0,
            actionLogLimit,
          ),
        });
      })
      .catch(() => {});
    return pending;
  };
}
