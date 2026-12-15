import type { BrowserPort } from "../../../platform/chrome/browser";
import type { CommandContext } from "../../../contracts/browser";
import { commandError } from "../../../core/actions/errors";
import { createContextService } from "../../../platform/chrome/context";

export function createMedia(
  chrome: Pick<BrowserPort, "tabs" | "windows" | "scripting" | "storage">,
) {
  const { normalWindows } = createContextService(chrome);
  function pauseMedia() {
    let paused = 0;
    function visit(root: Document | ShadowRoot) {
      for (const media of root.querySelectorAll<HTMLMediaElement>(
        "audio, video",
      )) {
        if (!media.paused) {
          media.pause();
          paused++;
        }
      }
      for (const element of root.querySelectorAll("*"))
        if (element.shadowRoot) visit(element.shadowRoot);
    }
    visit(document);
    return paused;
  }

  async function pauseTab(id: number) {
    await chrome.scripting.executeScript({
      target: { tabId: id, allFrames: true },
      func: pauseMedia,
    });
  }

  async function pauseAllTabs(context: CommandContext, granted?: boolean) {
    if (!granted) throw commandError("permission_denied");
    const windows = (await normalWindows()).filter(
      (window) => window.incognito === context.window.incognito,
    );
    const ids = new Set(windows.map((window) => window.id));
    const tabs = (await chrome.tabs.query({})).filter(
      (tab) =>
        ids.has(tab.windowId) &&
        /^https?:/.test(tab.url || "") &&
        !tab.discarded,
    );
    const results = await Promise.allSettled(
      tabs.map((tab) => pauseTab(tab.id)),
    );
    const failed = results.filter(
      (result) => result.status === "rejected",
    ).length;
    await chrome.storage.session.set({
      mediaResult: { tabs: tabs.length - failed, failed, at: Date.now() },
    });
    if (failed) throw commandError("media_partial");
  }
  async function muteAllTabs({ window }: CommandContext) {
    const targets = (
      await chrome.tabs.query({ windowType: "normal", muted: false })
    ).filter((tab) => tab.incognito === window.incognito);
    let failed = false;
    for (let index = 0; index < targets.length; index += 8) {
      const results = await Promise.allSettled(
        targets
          .slice(index, index + 8)
          .map(({ id }) => chrome.tabs.update(id, { muted: true })),
      );
      if (
        results.some(
          (result) =>
            result.status === "rejected" || !result.value.mutedInfo?.muted,
        )
      )
        failed = true;
    }
    if (failed) throw commandError("mute_partial");
  }

  return { muteAllTabs, pauseAllTabs, pauseTab };
}
