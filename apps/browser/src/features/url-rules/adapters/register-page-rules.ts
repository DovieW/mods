import {
  originPattern,
  readNavigationRules,
  type NavigationRule,
} from "../domain/rules";
import { activePageUrlRulesKey } from "./storage";

const id = "browser-mods-url-page-rules";
const file = "url-page-rules.js";

export async function applyPageUrlRules(rules: NavigationRule[]) {
  const [registered, previous] = await Promise.all([
    chrome.scripting.getRegisteredContentScripts({ ids: [id] }),
    chrome.storage.local.get(activePageUrlRulesKey),
  ]);
  const oldMatches = registered[0]?.matches ?? [];
  const matches = [...new Set(rules.map(originPattern))].sort();
  const stored = readNavigationRules(previous[activePageUrlRulesKey]);
  const previouslyActive = new Set(stored.map(originPattern));
  const added = matches.filter((pattern) => !previouslyActive.has(pattern));
  if (JSON.stringify(matches) !== JSON.stringify([...oldMatches].sort())) {
    if (!matches.length)
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    else if (registered.length)
      await chrome.scripting.updateContentScripts([
        { id, matches, js: [file] },
      ]);
    else
      await chrome.scripting.registerContentScripts([
        { id, matches, js: [file], runAt: "document_idle" },
      ]);
  }
  if (
    JSON.stringify(rules) !==
    JSON.stringify(previous[activePageUrlRulesKey] ?? [])
  ) {
    await chrome.storage.local.set({ [activePageUrlRulesKey]: rules });
  }
  if (!added.length) return;
  const tabs = await chrome.tabs.query({ url: added, status: "complete" });
  await Promise.allSettled(
    tabs.flatMap((tab) =>
      tab.id === undefined || tab.pendingUrl || tab.discarded || tab.frozen
        ? []
        : [
            chrome.scripting.executeScript({
              target: { tabId: tab.id },
              files: [file],
            }),
          ],
    ),
  );
}
