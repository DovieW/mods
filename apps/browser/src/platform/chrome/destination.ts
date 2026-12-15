import type { BookmarkPlacement } from "../../contracts/quick-bookmark";
import { commandError } from "../../core/actions/errors";

export async function openDestination(
  tabs: {
    get: (id: number) => Promise<chrome.tabs.Tab>;
    create: (options: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab>;
    update: (
      id: number,
      options: chrome.tabs.UpdateProperties,
    ) => Promise<unknown>;
    group: (options: { tabIds: number; groupId: number }) => Promise<number>;
  },
  source: chrome.tabs.Tab,
  url: string,
  placement: BookmarkPlacement,
) {
  if (source.id === undefined) throw commandError("invalid_target");
  const tab = await tabs.get(source.id);
  if (
    !tab.active ||
    tab.windowId !== source.windowId ||
    tab.incognito !== source.incognito ||
    tab.url !== source.url ||
    tab.pendingUrl
  )
    throw commandError("invalid_target");
  if (placement === "current") {
    await tabs.update(source.id, { url });
    return;
  }
  const near = placement === "near";
  const opened = await tabs.create({
    windowId: tab.windowId,
    url,
    ...(near ? { index: tab.index + 1 } : {}),
  });
  if (
    near &&
    opened.id !== undefined &&
    tab.groupId >= 0 &&
    opened.groupId !== tab.groupId
  )
    await tabs
      .group({ tabIds: opened.id, groupId: tab.groupId })
      .catch(() => {});
}
