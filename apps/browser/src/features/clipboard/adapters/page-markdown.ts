import type {
  CommandHandler,
  CommandContext,
} from "../../../contracts/browser";
import { listenerScope } from "../../../platform/chrome/listeners";
import { commandError } from "../../../core/actions/errors";
import { succeeded } from "../../../contracts/action-messages";
import {
  pageMarkdownLimits,
  pageMarkdownMessage,
  pageMarkdownOmit,
  type PageMarkdownSnapshot,
} from "../../../contracts/page-markdown";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { OffscreenClient } from "../../../platform/chrome/offscreen";

function targets({ selected, active }: CommandContext) {
  return selected.length ? selected : active ? [active] : [];
}

export function createPageMarkdown(
  chrome: Pick<BrowserPort, "scripting" | "tabs" | "runtime">,
  offscreen: OffscreenClient,
): CommandHandler {
  let clearLast: (() => void) | undefined;
  return async (context, _granted, source) => {
    const { active, window } = context;
    const selected = targets(context);
    if (!active || !selected.length) throw commandError("no_tab");
    if (
      source?.id !== active.id ||
      source.url !== active.url ||
      source.windowId !== window.id ||
      source.incognito !== active.incognito
    )
      throw commandError("page_markdown_changed");
    if (selected.length > pageMarkdownLimits.tabs)
      throw commandError("page_markdown_limit");
    for (const tab of selected) {
      const address = URL.parse(tab.url);
      if (
        !address ||
        !["http:", "https:"].includes(address.protocol) ||
        tab.url.length > 8_192
      )
        throw commandError("page_markdown_web");
      if (
        tab.pendingUrl ||
        tab.discarded ||
        tab.windowId !== window.id ||
        tab.incognito !== active.incognito
      )
        throw commandError("page_markdown_changed");
    }

    const { capturePageMarkdown } = await import("./page-markdown-capture");
    const snapshots: PageMarkdownSnapshot[] = [];
    let activeDocument: string | undefined;
    let remaining = pageMarkdownLimits.characters;
    for (const tab of selected) {
      const frames = await chrome.scripting
        .executeScript({
          target: { tabId: tab.id },
          func: capturePageMarkdown,
          args: [tab.url, remaining, pageMarkdownOmit],
        })
        .catch(() => {
          throw commandError(
            selected.length > 1
              ? "page_markdown_multiple_access"
              : "page_markdown_access",
          );
        });
      const main = frames.find(({ frameId }) => frameId === 0);
      if (tab.id === active.id) activeDocument = main?.documentId;
      const capture = main?.result;
      if (!capture) throw commandError("page_markdown_changed");
      if ("error" in capture) throw commandError(capture.error);
      remaining -= capture.snapshot.html.length;
      snapshots.push(capture.snapshot);
    }

    const now = await chrome.tabs.query({ windowId: window.id });
    const highlighted = now.filter((tab) => tab.highlighted);
    const chosen = highlighted.length
      ? highlighted
      : now.filter((tab) => tab.active);
    chosen.sort((a, b) => a.index - b.index);
    if (
      now.find((tab) => tab.active)?.id !== active.id ||
      chosen.length !== selected.length ||
      selected.some((tab, index) => {
        const current = chosen[index];
        return (
          current?.id !== tab.id ||
          current.url !== tab.url ||
          current.incognito !== tab.incognito ||
          current.pendingUrl ||
          current.discarded
        );
      })
    )
      throw commandError("page_markdown_changed");

    const response = await offscreen
      .send(pageMarkdownMessage, { snapshots })
      .catch(() => {
        throw commandError("clipboard_failed");
      });
    if (!succeeded(response)) throw commandError("clipboard_failed");
    clearLast?.();
    if (!activeDocument) return;
    // Hold only the last successful batch in memory. Navigation, a new copy,
    // worker suspension or expiry invalidates the alternative formats.
    const scope = listenerScope();
    const ids = new Set(selected.map((tab) => tab.id));
    const clear = () => {
      clearTimeout(timer);
      scope.dispose();
      if (clearLast === clear) clearLast = undefined;
    };
    const timer = setTimeout(clear, 120_000);
    clearLast = clear;
    scope.listen(chrome.tabs.onRemoved, (id) => {
      if (ids.has(id)) clear();
    });
    scope.listen(chrome.tabs.onUpdated, (id, change) => {
      if (
        ids.has(id) &&
        (change.status === "loading" || change.url || change.discarded)
      )
        clear();
    });
    scope.listen(chrome.runtime.onMessage, (raw: unknown, sender, reply) => {
      if (
        sender.id !== chrome.runtime.id ||
        sender.documentId !== activeDocument ||
        sender.tab?.id !== active.id ||
        sender.frameId !== 0 ||
        sender.url !== active.url ||
        !raw ||
        typeof raw !== "object" ||
        !("type" in raw) ||
        raw.type !== "mods.page-copy" ||
        !("format" in raw)
      )
        return;
      const format = raw.format;
      if (format !== "clean" && format !== "full" && format !== "text") return;
      void chrome.tabs
        .get(active.id)
        .then((tab) => {
          if (
            !tab.active ||
            tab.url !== active.url ||
            tab.pendingUrl ||
            clearLast !== clear
          )
            return false;
          return offscreen.send(pageMarkdownMessage, { snapshots, format });
        })
        .then(
          (data) => {
            reply(succeeded(data));
          },
          () => {
            reply(false);
          },
        );
      return true;
    });
    await chrome.scripting
      .executeScript({
        target: { tabId: active.id, documentIds: [activeDocument] },
        files: ["page-copy-notice.js"],
        injectImmediately: true,
      })
      .catch(clear);
  };
}
