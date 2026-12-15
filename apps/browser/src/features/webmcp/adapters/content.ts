import { webmcpMutePrefix } from "../../../core/settings-profiles/model";
import { succeeded } from "../../../contracts/action-messages";
import { pageNotice } from "../../../ui/page-notice";
import {
  toolMetadata,
  webmcpBridge,
  webmcpPanel,
  type ToolMetadata,
} from "../domain/tools";
import { webmcp } from "./settings";

export function startWebmcpNotice() {
  if (chrome.extension.inIncognitoContext) return;
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  const muteKey = webmcpMutePrefix + location.hostname;
  let tools: ToolMetadata = [];
  let muted = true;
  let dismissed = false;
  let notice: (() => void) | undefined;
  let readAt = -Infinity;

  function dismiss() {
    dismissed = true;
    notice?.();
    notice = undefined;
  }
  async function openPanel() {
    const response: unknown = await chrome.runtime.sendMessage({
      type: "mods.webmcp.openPanel",
    });
    if (!succeeded(response))
      throw Error("Chrome could not open the WebMCP side panel.");
    dismiss();
  }
  function render() {
    if (notice && !tools.length) {
      notice();
      notice = undefined;
    }
    if (!muted && !document.hidden && !dismissed && !notice && tools.length) {
      notice = pageNotice(
        "tools",
        "WebMCP tools available",
        "Inspect the tools this page provides.",
        [
          { label: "Show details", run: openPanel },
          {
            label: "Never show again",
            run: async () => {
              const response: unknown = await chrome.runtime.sendMessage({
                type: "mods.webmcp.muteSite",
              });
              if (!succeeded(response))
                throw Error("Could not save this WebMCP exception.");
              muted = true;
              dismiss();
            },
          },
        ],
        dismiss,
        "left",
      );
    }
  }
  function receive(event: MessageEvent<unknown>) {
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      !event.data ||
      typeof event.data !== "object" ||
      !("type" in event.data) ||
      event.data.type !== webmcpBridge ||
      !("metadata" in event.data)
    )
      return;
    // An inspected page controls its metadata. Rate-limit parsing and never
    // interpret it as HTML, a command, a URL to load or a tool invocation.
    const now = performance.now();
    if (now - readAt < 80) {
      clearTimeout(updateTimer);
      updateTimer = setTimeout(request, 100);
      return;
    }
    readAt = now;
    if (!Array.isArray(event.data.metadata) || event.data.metadata.length > 32)
      return;
    const result = toolMetadata.safeParse(event.data.metadata);
    if (result.success) {
      tools = result.data;
      render();
    }
  }
  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  function request() {
    if (!signal.aborted)
      window.postMessage(`${webmcpBridge}:read`, location.origin);
  }
  function read(
    raw: unknown,
    sender: chrome.runtime.MessageSender,
    send: (value: unknown) => void,
  ) {
    if (
      sender.id === chrome.runtime.id &&
      sender.url === chrome.runtime.getURL(webmcpPanel) &&
      raw === "mods.webmcp.read"
    )
      send(tools);
    return false;
  }
  let muteChanged = false;
  function changed(changes: Record<string, chrome.storage.StorageChange>) {
    if (!(muteKey in changes)) return;
    muteChanged = true;
    muted = changes[muteKey]?.newValue === true;
    if (muted) {
      notice?.();
      notice = undefined;
    } else render();
  }
  function dispose() {
    lifecycle.abort();
    clearTimeout(updateTimer);
    dismiss();
    chrome.runtime.onMessage.removeListener(read);
    chrome.storage.local.onChanged.removeListener(changed);
    unwatch();
    window.postMessage(`${webmcpBridge}:close`, location.origin);
  }
  const unwatch = webmcp.onDisabled(dispose);
  chrome.runtime.onMessage.addListener(read);
  chrome.storage.local.onChanged.addListener(changed);
  window.addEventListener("message", receive, { signal });
  window.addEventListener(
    "pagehide",
    (event) => {
      if (!event.persisted) dispose();
    },
    { signal },
  );
  document.addEventListener("visibilitychange", render, { signal });
  void chrome.storage.local.get(muteKey).then((data) => {
    if (signal.aborted) return;
    if (!muteChanged) muted = data[muteKey] === true;
    request();
    render();
  }, dispose);
}
