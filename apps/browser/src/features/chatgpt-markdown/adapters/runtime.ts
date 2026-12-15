import type { CommandHandler } from "../../../contracts/browser";
import {
  chatgptExportLimits,
  chatgptMarkdownMessage,
  type ChatgptExportMode,
} from "../../../contracts/chatgpt-markdown";
import { conversationId } from "../../../contracts/chatgpt-screenshot";
import { succeeded } from "../../../contracts/action-messages";
import { commandError } from "../../../core/actions/errors";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { OffscreenClient } from "../../../platform/chrome/offscreen";

export function createChatgptMarkdown(
  chrome: Pick<BrowserPort, "scripting" | "tabs" | "windows">,
  offscreen: OffscreenClient,
) {
  function run(mode: ChatgptExportMode): CommandHandler {
    return async ({ active }, _granted, source) => {
      if (!active?.url || !conversationId(active.url))
        throw commandError("chatgpt_export_target");
      if (
        !source ||
        active.id !== source.id ||
        active.url !== source.url ||
        active.windowId !== source.windowId ||
        active.incognito !== source.incognito ||
        active.pendingUrl ||
        active.discarded
      )
        throw commandError("chatgpt_export_changed");

      const { captureConversation } = await import("./capture");
      const resultingFrames = await chrome.scripting
        .executeScript({
          target: { tabId: active.id },
          func: captureConversation,
          args: [active.url, chatgptExportLimits],
        })
        .catch(() => {
          throw commandError("chatgpt_export_access");
        });
      const capture = resultingFrames.find(
        (frame) => frame.frameId === 0,
      )?.result;
      if (!capture) throw commandError("chatgpt_export_incomplete");
      if ("error" in capture) throw commandError(capture.error);

      const [tab, focusedWindow] = await Promise.all([
        chrome.tabs.get(active.id),
        chrome.windows.getLastFocused({ windowTypes: ["normal"] }),
      ]);
      if (
        !tab.active ||
        tab.url !== active.url ||
        tab.pendingUrl ||
        tab.windowId !== active.windowId ||
        tab.incognito !== active.incognito ||
        // Chrome can mark the source window unfocused while its popup is open.
        focusedWindow.id !== active.windowId
      )
        throw commandError("chatgpt_export_changed");

      const failed =
        mode === "copy" ? "clipboard_failed" : "chatgpt_export_download";
      const result = await offscreen
        .send(chatgptMarkdownMessage, { mode, snapshot: capture.snapshot })
        .catch(() => {
          throw commandError(failed);
        });
      if (!succeeded(result)) throw commandError(failed);
    };
  }

  return { copy: run("copy"), download: run("download") };
}
