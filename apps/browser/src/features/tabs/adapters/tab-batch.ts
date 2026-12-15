import type { Tab } from "../../../contracts/browser";
import type {
  TabBatchAction,
  TabBatchResult,
} from "../../../contracts/tab-actions";
import type { DiscardTarget } from "../../../contracts/tab-discard";
import type { TabLoads } from "../../../contracts/tab-load";
import {
  createBrowserPort,
  type BrowserPort,
} from "../../../platform/chrome/browser";
import {
  duplicateCloseProtection,
  duplicatesByAddress,
  matchesTab,
} from "../domain/tab-actions";

export async function liveTab(
  api: BrowserPort,
  target: DiscardTarget,
  privateMode: boolean,
) {
  const tab = await api.tabs.get(target.id).catch(() => undefined);
  if (!tab || !matchesTab(tab, target, privateMode)) return;
  const window = await api.windows.get(tab.windowId).catch(() => undefined);
  if (window?.type === "normal" && window.incognito === privateMode) return tab;
}

async function keeper(
  api: BrowserPort,
  tab: Tab,
  peers: Tab[],
  removed: Set<number>,
) {
  for (const peer of peers) {
    if (peer.id === tab.id || removed.has(peer.id)) continue;
    if (await liveTab(api, peer, tab.incognito)) return true;
    removed.add(peer.id);
  }
  return false;
}

export async function executeTabBatch(
  action: TabBatchAction,
  targets: DiscardTarget[],
  privateMode: boolean,
  loads: TabLoads,
): Promise<TabBatchResult> {
  const api = createBrowserPort(chrome);
  const duplicates =
    action === "close-duplicates"
      ? duplicatesByAddress(
          (await api.tabs.query({ windowType: "normal" })).filter(
            (tab) => tab.incognito === privateMode,
          ),
        )
      : undefined;
  const removed = new Set<number>();
  const skipped: Record<string, number> = {};
  let changed = 0;
  let queued = 0;
  const skip = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  for (const target of targets) {
    const tab = await liveTab(api, target, privateMode);
    if (!tab) {
      skip("Tab changed or closed");
      continue;
    }
    try {
      if (action === "close-duplicates") {
        const protection = duplicateCloseProtection(tab);
        if (protection) {
          skip(protection);
          continue;
        }
        const peers = duplicates?.get(tab.url);
        if (!peers || !(await keeper(api, tab, peers, removed))) {
          skip("Kept the last copy");
          continue;
        }
        const current = await liveTab(api, tab, privateMode);
        if (!current || duplicateCloseProtection(current)) {
          skip("Tab changed or became protected");
          continue;
        }
        await api.tabs.remove(tab.id);
        removed.add(tab.id);
      } else {
        if (tab.mutedInfo?.reason === "capture" || tab.status === "loading") {
          skip("Tab is busy");
          continue;
        }
        if (tab.discarded) {
          skip("Discarded. Activate the tab to wake it");
          continue;
        }
        const result = await loads.reload(tab);
        if (result === "queued") {
          queued++;
          continue;
        }
        if (result === "skipped") {
          skip("Tab changed or became busy");
          continue;
        }
      }
      changed++;
    } catch {
      skip("Chrome declined the action");
    }
  }
  return { changed, queued, skipped };
}
