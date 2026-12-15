import type {
  CommandHandler,
  CommandContext,
} from "../../../contracts/browser";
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
  chrome: Pick<BrowserPort, "scripting" | "tabs">,
  offscreen: OffscreenClient,
): CommandHandler {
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
      const capture = frames.find(({ frameId }) => frameId === 0)?.result;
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
  };
}
