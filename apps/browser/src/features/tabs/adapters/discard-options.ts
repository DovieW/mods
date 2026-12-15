import type {
  DiscardPlan,
  DiscardSummary,
  DiscardTarget,
} from "../../../contracts/tab-discard";
import { succeeded } from "../../../contracts/action-messages";
import { commandErrorMessage } from "../../../core/actions/errors";
import { createBrowserPort } from "../../../platform/chrome/browser";
import { discardHostname } from "../domain/discard";

export async function loadDiscardTabs(sourceId?: number) {
  const self = await chrome.tabs.getCurrent();
  if (!self) throw Error("Open Tab Discarder in a browser tab.");
  const port = createBrowserPort(chrome);
  const [allTabs, groups] = await Promise.all([
    port.tabs.query({ windowType: "normal" }),
    port.tabGroups.query({}),
  ]);
  const ownTabs = allTabs.filter((tab) => tab.incognito === self.incognito);
  const windows = new Map<number, string>();
  for (const tab of ownTabs) {
    if (!windows.has(tab.windowId))
      windows.set(tab.windowId, `Window ${windows.size + 1}`);
    if (tab.active && tab.windowId !== self.windowId && tab.title)
      windows.set(tab.windowId, `${windows.get(tab.windowId)} — ${tab.title}`);
  }
  const tabs = ownTabs.filter((tab) => discardHostname(tab.url));
  const groupIds = new Set(tabs.map((tab) => tab.groupId));
  return {
    windowId: self.windowId,
    privateMode: self.incognito,
    sourceTabId: tabs.find(
      (tab) => tab.id === sourceId && tab.windowId === self.windowId,
    )?.id,
    tabs,
    windows,
    groups: groups.filter((group) => groupIds.has(group.id)),
  };
}

export async function discardSelectedTabs(
  plan: DiscardPlan,
): Promise<DiscardSummary> {
  const response: unknown = await chrome.runtime.sendMessage({
    target: "background",
    type: "discard-tabs",
    plan,
  });
  if (!succeeded(response) || !("result" in response))
    throw Error(
      commandErrorMessage(
        response && typeof response === "object" && "code" in response
          ? response.code
          : undefined,
      ),
    );
  return response.result as DiscardSummary;
}

export async function showDiscardTab(target: DiscardTarget) {
  const self = await chrome.tabs.getCurrent();
  const tab = await chrome.tabs.get(target.id);
  if (
    !self ||
    tab.incognito !== self.incognito ||
    tab.url !== target.url ||
    tab.windowId !== target.windowId ||
    (await chrome.windows.get(tab.windowId)).type !== "normal"
  )
    throw Error("This tab changed. Refresh the list.");
  await chrome.tabs.update(target.id, { active: true });
  if (tab.groupId >= 0)
    await chrome.tabGroups
      .update(tab.groupId, { collapsed: false })
      .catch(() => {});
  await chrome.windows.update(tab.windowId, { focused: true });
}
