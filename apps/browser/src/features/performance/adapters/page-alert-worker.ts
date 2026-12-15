import type { BrowserPort } from "../../../platform/chrome/browser";
import type { listenerScope } from "../../../platform/chrome/listeners";
import { pagePerformance } from "./page-alert-settings";

export function registerPageAlertActions(
  scope: ReturnType<typeof listenerScope>,
  chrome: BrowserPort,
  details: (windowId: number, incognito: boolean) => Promise<void>,
) {
  scope.listen(chrome.runtime.onMessage, (raw: unknown, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      sender.tab?.id === undefined ||
      sender.tab.incognito ||
      !sender.url?.startsWith("http") ||
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      raw.type !== "mods.performance.alertAction" ||
      !("action" in raw) ||
      (raw.action !== "details" && raw.action !== "unload")
    )
      return false;
    const { id, windowId } = sender.tab;
    const url = sender.url;
    void (async () => {
      const [{ enabled, allowed }, tab, window] = await Promise.all([
        pagePerformance.read(),
        chrome.tabs.get(id),
        chrome.windows.get(windowId),
      ]);
      if (
        !enabled ||
        !allowed ||
        !tab.active ||
        tab.incognito ||
        tab.windowId !== windowId ||
        tab.pendingUrl ||
        tab.url !== url ||
        window.type !== "normal" ||
        !window.focused
      )
        return false;
      if (raw.action === "details") {
        await details(windowId, false);
        return true;
      }
      const review = new URL(chrome.runtime.getURL("options.html"));
      review.searchParams.set("sourceTab", String(id));
      review.hash = encodeURIComponent("Tab Discarder|slow-tab");
      await chrome.tabs.create({ windowId, url: review.href });
      return true;
    })().then(
      (ok) => {
        respond({ ok });
      },
      () => {
        respond({ ok: false });
      },
    );
    return true;
  });
}
