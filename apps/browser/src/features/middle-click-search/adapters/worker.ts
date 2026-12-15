import { origins, searchUrl, settingsForPage, webUrl } from "../domain/search";
import { readSearchSettings, scopeKey, settingsKey } from "./storage";

const scriptId = "browser-mods-middle-click-search";
const file = "middle-click-search.js";

export function registerMiddleClickSearch(loads: TabLoads) {
  let current = Promise.resolve();
  function reconcile(reinject = false) {
    current = current
      .then(async () => {
        const enabled =
          (await readSearchSettings()).enabled &&
          (await chrome.permissions.contains({ origins }));
        const [registered] = await chrome.scripting.getRegisteredContentScripts(
          {
            ids: [scriptId],
          },
        );
        if (!enabled && registered)
          await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
        if (enabled && !registered)
          await chrome.scripting.registerContentScripts([
            {
              id: scriptId,
              matches: origins,
              js: [file],
              allFrames: true,
              matchOriginAsFallback: true,
            },
          ]);
        const previous = (await chrome.storage.local.get(scopeKey))[scopeKey];
        if (previous !== enabled)
          await chrome.storage.local.set({ [scopeKey]: enabled });
        if (!enabled || (registered && !reinject)) return;
        const tabs = await chrome.tabs.query({ url: origins });
        for (let offset = 0; offset < tabs.length; offset += 16) {
          await Promise.allSettled(
            tabs
              .slice(offset, offset + 16)
              .flatMap(({ id, discarded, frozen }) =>
                id === undefined || discarded || frozen
                  ? []
                  : [
                      chrome.scripting.executeScript({
                        target: { tabId: id, allFrames: true },
                        files: [file],
                      }),
                    ],
              ),
          );
        }
      })
      .catch(() => {});
  }

  async function search(
    sender: chrome.runtime.MessageSender,
    text: string,
    reverse: boolean,
  ) {
    const id = sender.tab?.id;
    if (id === undefined || !sender.origin || !webUrl(sender.origin))
      return false;
    const [tab, saved] = await Promise.all([
      chrome.tabs.get(id),
      readSearchSettings(),
    ]);
    const frame = webUrl(sender.url ?? "") ?? webUrl(sender.origin);
    if (!frame) return false;
    const settings = settingsForPage(saved, frame);
    if (
      !tab.url ||
      !webUrl(tab.url) ||
      tab.url !== sender.tab?.url ||
      !settings.enabled ||
      !(await chrome.permissions.contains({ origins }))
    )
      return false;
    const url = searchUrl(text, settings);
    if (!url) return false;
    await loads.open(
      {
        url,
        windowId: tab.windowId,
        index: tab.index + 1,
        active: settings.foreground !== reverse,
      },
      tab.incognito,
    );
    return true;
  }
  chrome.runtime.onInstalled.addListener(() => {
    reconcile(true);
  });
  chrome.runtime.onStartup.addListener(() => {
    reconcile();
  });
  chrome.permissions.onAdded.addListener(() => {
    reconcile();
  });
  chrome.permissions.onRemoved.addListener(() => {
    reconcile();
  });
  chrome.storage.onChanged.addListener((changed, area) => {
    if (area === "local" && settingsKey in changed) reconcile();
  });
  chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      raw.type !== "middle-click-search" ||
      !("text" in raw) ||
      typeof raw.text !== "string" ||
      raw.text.length > 8000 ||
      !("reverse" in raw) ||
      typeof raw.reverse !== "boolean" ||
      sender.id !== chrome.runtime.id
    )
      return false;
    void search(sender, raw.text, raw.reverse)
      .then((ok) => {
        respond(ok);
      })
      .catch(() => {
        respond(false);
      });
    return true;
  });
}
import type { TabLoads } from "../../../contracts/tab-load";
