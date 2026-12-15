import { createOffscreenClient } from "../../../platform/chrome/offscreen";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type {
  CommandContext,
  CommandHandler,
  Tab,
} from "../../../contracts/browser";
import { commandError } from "../../../core/actions/errors";
import { succeeded } from "../../../contracts/action-messages";
import { createScreenshot } from "./screenshot";
import type { ScreenshotLabelStyle } from "../../../core/clipboard/screenshot-label";
import {
  MAX_SCREENSHOT_MESSAGE,
  PNG_DATA_PREFIX,
} from "../../../contracts/clipboard";

type Capture = {
  dataUrl: string;
  url?: string;
  labelStyle?: ScreenshotLabelStyle;
  secondDataUrl?: string;
  secondUrl?: string;
};

function screenshotUrl(raw: string, limit: number): string {
  const url = URL.parse(raw);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:"))
    return "";
  url.username = "";
  url.password = "";
  return url.href.length > limit
    ? url.href.slice(0, limit - 1) + "…"
    : url.href;
}

export function createClipboard(
  chrome: Pick<
    BrowserPort,
    "tabs" | "windows" | "permissions" | "runtime" | "offscreen"
  >,
  readScreenshotLabelStyle: () => Promise<ScreenshotLabelStyle>,
  activatePane: (tab: Tab) => Promise<unknown>,
  document = createOffscreenClient(chrome),
) {
  const captureScreenshot = createScreenshot(chrome, activatePane);
  async function offscreen(type: string, payload: Record<string, unknown>) {
    try {
      const response = await document.send(type, payload);
      if (!succeeded(response)) throw commandError("clipboard_failed");
      return response;
    } catch {
      throw commandError("clipboard_failed");
    }
  }

  async function copyUrls(context: CommandContext) {
    let selected = context.selected.length
      ? context.selected
      : context.active
        ? [context.active]
        : [];
    const splitId = context.active?.splitViewId;
    if (splitId !== undefined && splitId >= 0) {
      const selectedIds = new Set(selected.map((tab) => tab.id));
      selected = context.tabs.filter(
        (tab) => tab.splitViewId === splitId || selectedIds.has(tab.id),
      );
    }
    if (!selected.length) throw commandError("no_tab");
    if (selected.some((tab) => !tab.url)) throw commandError("no_url");
    await offscreen("copy-url", {
      text: selected.map((tab) => tab.url).join("\n"),
    });
  }

  async function takeScreenshot(
    context: CommandContext,
    withUrl: boolean,
    invokedTab?: chrome.tabs.Tab,
  ): Promise<Capture> {
    const [first, second] = await captureScreenshot(context, invokedTab);
    if (
      second &&
      first.dataUrl.length + second.dataUrl.length > MAX_SCREENSHOT_MESSAGE
    )
      throw commandError("screenshot_failed");

    const labelStyle = withUrl ? await readScreenshotLabelStyle() : undefined;
    const label = (url: string) =>
      labelStyle ? screenshotUrl(url, labelStyle.screenshotLabelMaxLength) : "";
    return {
      dataUrl: first.dataUrl,
      ...(labelStyle ? { url: label(first.url), labelStyle } : {}),
      ...(second ? { secondDataUrl: second.dataUrl } : {}),
      ...(second && labelStyle ? { secondUrl: label(second.url) } : {}),
    };
  }
  async function copyImage(capture: Capture) {
    await offscreen("copy-image", capture);
  }
  async function prepareImage(capture: Capture) {
    if (!capture.url && !capture.secondDataUrl) return capture.dataUrl;
    const response = await offscreen("prepare-image", capture);
    if (
      "dataUrl" in response &&
      typeof response.dataUrl === "string" &&
      response.dataUrl.startsWith(PNG_DATA_PREFIX) &&
      response.dataUrl.length <= MAX_SCREENSHOT_MESSAGE
    )
      return response.dataUrl;
    throw commandError("screenshot_failed");
  }
  function screenshotCommand(withUrl: boolean): CommandHandler {
    return async (context, _granted, invokedTab) => {
      await copyImage(await takeScreenshot(context, withUrl, invokedTab));
    };
  }
  return {
    copyUrls,
    copyScreenshot: screenshotCommand(true),
    copyPlainScreenshot: screenshotCommand(false),
    takeScreenshot,
    copyImage,
    prepareImage,
    offscreen,
  };
}
