import type { Tab } from "../../../contracts/browser";
import type { DiscardTarget } from "../../../contracts/tab-discard";
import { discardHostname } from "./discard";

export function matchesTab(
  tab: Tab | undefined,
  target: DiscardTarget,
  privateMode: boolean,
) {
  return (
    !!tab &&
    tab.id === target.id &&
    tab.windowId === target.windowId &&
    tab.url === target.url &&
    !tab.pendingUrl &&
    tab.incognito === privateMode &&
    !!discardHostname(tab.url)
  );
}

export function duplicatesByAddress<T extends Pick<Tab, "id" | "url">>(
  tabs: T[],
) {
  const groups = new Map<string, T[]>();
  for (const tab of tabs) {
    if (!discardHostname(tab.url)) continue;
    const peers = groups.get(tab.url);
    if (peers) peers.push(tab);
    else groups.set(tab.url, [tab]);
  }
  for (const [url, peers] of groups) if (peers.length < 2) groups.delete(url);
  return groups;
}

export function duplicateCloseProtection(tab: Tab) {
  if (
    tab.active ||
    tab.pinned ||
    tab.audible ||
    tab.mutedInfo?.reason === "capture" ||
    tab.pendingUrl ||
    tab.status === "loading" ||
    !tab.autoDiscardable
  )
    return "Protected tab";
  return "";
}
