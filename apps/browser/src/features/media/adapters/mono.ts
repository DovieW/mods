import { commandError } from "../../../core/actions/errors";
import { succeeded } from "../../../contracts/action-messages";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { OffscreenClient } from "../../../platform/chrome/offscreen";

export function createTabMono(chrome: BrowserPort, document: OffscreenClient) {
  async function toggle(tabId: number) {
    if (!(await chrome.permissions.contains({ permissions: ["tabCapture"] })))
      throw commandError("mono_permission");
    try {
      const current = await chrome.tabCapture.getCapturedTabs();
      if (
        current.some((tab) => tab.tabId === tabId && tab.status === "active")
      ) {
        if (!succeeded(await document.send("mono-stop", { tabId }, false)))
          throw Error();
        return;
      }
      const streamId = await chrome.tabCapture.getMediaStreamId({
        targetTabId: tabId,
      });
      if (!succeeded(await document.send("mono-start", { tabId, streamId })))
        throw Error();
    } catch {
      throw commandError("mono_capture");
    }
  }
  function register() {
    chrome.permissions.onRemoved.addListener(({ permissions }) => {
      if (permissions?.includes("tabCapture")) stopAll();
    });
  }
  function stopAll() {
    void document.send("mono-stop-all", {}, false).catch(() => {});
  }
  return { toggle, register, stopAll };
}
