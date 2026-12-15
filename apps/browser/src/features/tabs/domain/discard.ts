import {
  maxDiscardUrlLength,
  type DiscardOptions,
  type DiscardTarget,
  type PopupDiscardSource,
} from "../../../contracts/tab-discard";
import type { Tab } from "../../../contracts/browser";

export function discardHostname(url: string) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol)
      ? parsed.hostname.replace(/\.$/, "")
      : "";
  } catch {
    return "";
  }
}

export function matchesDiscardHostname(
  hostname: string,
  domain: string,
  includeSubdomains: boolean,
) {
  return (
    hostname === domain ||
    (includeSubdomains && hostname.endsWith(`.${domain}`))
  );
}

export function discardProtection(tab: Tab, options: DiscardOptions) {
  if (!discardHostname(tab.url)) return "Browser page";
  if (tab.url.length > maxDiscardUrlLength) return "URL too long";
  if (tab.discarded) return "Already discarded";
  if (tab.mutedInfo?.reason === "capture") return "Being captured";
  if (tab.status === "loading" || tab.pendingUrl)
    return "Loading or navigating";
  if (!tab.autoDiscardable) return "Protected by Chrome";
  if (!options.includeActive && tab.id === options.sourceTabId)
    return "Starting tab";
  if (tab.active && !options.includeActive) return "Active in its window";
  if (tab.pinned && !options.includePinned) return "Pinned";
  if (tab.audible && !options.includeAudible) return "Playing audio";
  return "";
}

export function matchesPopupDiscardScope(
  tab: DiscardTarget,
  source: PopupDiscardSource,
) {
  if (source.scope === "current")
    return (
      tab.id === source.id &&
      tab.windowId === source.windowId &&
      tab.url === source.url
    );
  if (source.scope === "browser") return true;
  if (source.scope === "window") return tab.windowId === source.windowId;
  const domain = discardHostname(source.url);
  return (
    !!domain &&
    matchesDiscardHostname(
      discardHostname(tab.url),
      domain,
      source.scope === "subdomains",
    )
  );
}
