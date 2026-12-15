import type {
  RefreshJob,
  TabActionsRequest,
  TabBatchAction,
  TabBatchResult,
} from "../../../contracts/tab-actions";
import type { DiscardTarget } from "../../../contracts/tab-discard";
import { succeeded } from "../../../contracts/action-messages";
import { REFRESH_SCHEDULES_KEY } from "../../../contracts/tab-actions";

async function request<T>(value: TabActionsRequest): Promise<T> {
  const reply: unknown = await chrome.runtime.sendMessage({
    type: "mods.tabActions",
    request: value,
  });
  if (!succeeded(reply) || !("result" in reply))
    throw Error(
      reply &&
        typeof reply === "object" &&
        "error" in reply &&
        typeof reply.error === "string"
        ? reply.error
        : "Could not finish the tab action.",
    );
  return reply.result as T;
}

export const tabActionsOptions = {
  batch: (action: TabBatchAction, tabs: DiscardTarget[]) =>
    request<TabBatchResult>({ action, tabs }),
  schedules: () => request<RefreshJob[]>({ action: "list-refresh" }),
  watchSchedules(refresh: () => void) {
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area === "session" && REFRESH_SCHEDULES_KEY in changes) refresh();
    };
    chrome.storage.onChanged.addListener(listener);
    return () => {
      chrome.storage.onChanged.removeListener(listener);
    };
  },
  startRefresh: (tab: DiscardTarget, seconds: number) =>
    request<RefreshJob[]>({ action: "start-refresh", tab, seconds }),
  stopRefresh: (tab: DiscardTarget) =>
    request<RefreshJob[]>({ action: "stop-refresh", tab }),
};
