import { pageScriptsHandoffKey } from "../../contracts/options-source";
import type { Tab } from "../../contracts/browser";
import { commandError } from "../../core/actions/errors";
import type { BrowserPort } from "./browser";

export async function openPageScripts(
  chrome: Pick<BrowserPort, "runtime" | "tabs" | "storage">,
  active: Tab | undefined,
  source: chrome.tabs.Tab | undefined,
) {
  if (
    !active ||
    active.id !== source?.id ||
    active.url !== source.url ||
    active.windowId !== source.windowId ||
    active.incognito !== source.incognito ||
    active.pendingUrl ||
    !/^https?:\/\//.test(active.url)
  )
    throw commandError("no_web_url");
  const nonce = crypto.randomUUID();
  await chrome.storage.session.set({
    [pageScriptsHandoffKey(active.id)]: {
      nonce,
      url: active.url,
      windowId: active.windowId,
      incognito: active.incognito,
      expiresAt: Date.now() + 120_000,
    },
  });
  const url = new URL(chrome.runtime.getURL("options.html"));
  url.searchParams.set("sourceTab", String(active.id));
  url.searchParams.set("pageSource", nonce);
  url.hash = encodeURIComponent("Page rules|page-scripts");
  await chrome.tabs.create({
    url: url.href,
    windowId: active.windowId,
    index: active.index + 1,
  });
}
