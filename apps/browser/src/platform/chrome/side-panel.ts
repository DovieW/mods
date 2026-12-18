type PanelView = "assistant" | "webmcp" | "meeting" | "history";

export function openModsSidebar(
  api: Pick<typeof chrome, "sidePanel">,
  destination: { windowId: number },
  view: PanelView = "assistant",
) {
  // Chrome requires both calls during the initiating user gesture.
  return Promise.all([
    api.sidePanel.setOptions({
      path:
        view === "assistant" ? "assistant.html" : "assistant.html?view=" + view,
      enabled: true,
    }),
    api.sidePanel.open(destination),
  ]).then(() => undefined);
}

export async function isAssistantPanel(sender?: chrome.runtime.MessageSender) {
  const path = chrome.runtime.getURL("assistant.html");
  if (
    sender &&
    (sender.id !== chrome.runtime.id ||
      sender.url?.split("?", 1)[0] !== path ||
      sender.tab)
  )
    return false;
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.SIDE_PANEL],
    // Chrome can omit documentId on messages from a side panel. The sender
    // must still be tabless and match a real panel document for this extension.
    ...(sender?.documentId
      ? { documentIds: [sender.documentId] }
      : { documentUrls: [sender?.url ?? location.href] }),
  });
  return contexts.some(
    (ctx) =>
      ctx.contextType === "SIDE_PANEL" &&
      !ctx.incognito &&
      ctx.documentUrl?.split("?", 1)[0] === path,
  );
}

export async function toggleModsSidebar(
  api: Pick<typeof chrome, "runtime" | "sidePanel">,
  destination: { windowId: number },
  assistantOnly = false,
) {
  // Probe existing documents first. Awaiting a reply before open loses the
  // keyboard gesture in the worker. Opening an already visible panel is a no-op.
  const visible: Promise<unknown> = api.runtime
    .sendMessage({
      type: "mods.panel.visible",
      windowId: destination.windowId,
      assistantOnly,
    })
    .catch(() => false);
  const [open, attempt] = await Promise.allSettled([
    visible,
    assistantOnly
      ? openModsSidebar(api, destination)
      : api.sidePanel.open(destination),
  ]);
  if (open.status !== "fulfilled" || open.value !== true) {
    if (attempt.status === "rejected") throw attempt.reason;
    return;
  }
  if (typeof api.sidePanel.close !== "function")
    throw Error("Closing the side panel requires Chrome 141 or newer.");
  return api.sidePanel.close(destination);
}

export function repairRequestKey(windowId: number) {
  return "mods.styleRepair." + String(windowId);
}
export async function openStyleRepair(destination: { windowId: number }) {
  const [, [tab]] = await Promise.all([
    openModsSidebar(chrome, destination),
    chrome.tabs.query({ ...destination, active: true }),
  ]);
  if (!tab?.id || tab.incognito)
    throw Error("Open a site in a regular window.");
  await chrome.storage.session.set({
    [repairRequestKey(destination.windowId)]: { tab: tab.id, time: Date.now() },
  });
}
