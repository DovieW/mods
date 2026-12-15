import type { Tab } from "../../../contracts/browser";
import { PAUSED_TAB_HASH_PREFIX } from "../../../contracts/performance";

export const pausedTabBase = "chrome://newtab/";
export const nativeNewTabFallback = "chrome://new-tab-page/";
export const maxRestoredTabs = 1024;
const maxDestinationLength = 65_536;
const maxLayoutLength = 1_048_576;

export function restoredAddress(value: string) {
  if (value.length > maxDestinationLength) return;
  const url = URL.parse(value);
  if (
    url &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username &&
    !url.password
  ) {
    return url;
  }
}

export function pausedTabToken(hash: string): string | undefined {
  if (!hash.startsWith(PAUSED_TAB_HASH_PREFIX)) return;
  const token = hash.slice(PAUSED_TAB_HASH_PREFIX.length);
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(token)) return token;
}

export function pausedTabUrl(token: string) {
  return pausedTabBase + PAUSED_TAB_HASH_PREFIX + token;
}

export function pausedTabTokenFromUrl(url: string) {
  return url.startsWith(pausedTabBase)
    ? pausedTabToken(url.slice(pausedTabBase.length))
    : undefined;
}

export function restoreAddressOf(
  tab: Pick<chrome.tabs.Tab, "url" | "pendingUrl">,
) {
  const address = tab.url || tab.pendingUrl;
  if (address && (!tab.pendingUrl || address === tab.pendingUrl))
    return address;
}

export function showsStartupRestore(tab: Tab, started: number) {
  // Chrome can expose the saved address before a restored document has loaded.
  // A new startup-page navigation initially has a pending address only.
  return (
    !!tab.url &&
    (!tab.pendingUrl || tab.pendingUrl === tab.url) &&
    ((!tab.discarded && tab.status === "unloaded") ||
      tab.pendingUrl === tab.url ||
      (tab.lastAccessed > 0 && tab.lastAccessed < started - 1_500))
  );
}

export function windowLayout(tabs: chrome.tabs.Tab[]) {
  if (!tabs.length || tabs.length > maxRestoredTabs) return;
  const layout = [];
  let length = 0;
  for (const [index, tab] of tabs.entries()) {
    const address = restoreAddressOf(tab);
    if (
      !address ||
      address.length > maxDestinationLength ||
      tab.index !== index ||
      tab.incognito
    )
      return;
    length += address.length;
    if (length > maxLayoutLength) return;
    layout.push([address, tab.pinned]);
  }
  // Chrome may choose a different selected tab when reopening a window.
  return JSON.stringify(layout);
}
