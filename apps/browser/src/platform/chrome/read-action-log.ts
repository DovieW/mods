import { actionLogKey, readActionLog } from "../../core/actions/logs";

export async function recentActionLog() {
  const stored: unknown = (await chrome.storage.local.get(actionLogKey))[
    actionLogKey
  ];
  return readActionLog(stored, Date.now());
}
