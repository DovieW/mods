import {
  CHATGPT_ORIGIN,
  CHATGPT_ORIGINS,
} from "../../../contracts/chatgpt-screenshot";
import { sendInComposer, type Prompt, type SendResult } from "./composer";

const access = { origins: CHATGPT_ORIGINS };
const chatgptHome = CHATGPT_ORIGIN + "/";
export function requestChatAccess() {
  return chrome.permissions.request(access);
}

function waitForChat(tabId: number) {
  return new Promise<"ready" | "sign_in" | "unavailable">((resolve) => {
    const timer = setTimeout(() => {
      finish("unavailable");
    }, 15000);
    function finish(ready: "ready" | "sign_in" | "unavailable") {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
      resolve(ready);
    }
    function inspect(tab: chrome.tabs.Tab) {
      if (tab.status !== "complete" || tab.pendingUrl) return;
      if (tab.url === "about:blank" || !tab.url) return;
      const url = new URL(tab.url);
      if (tab.url === chatgptHome) finish("ready");
      else if (url.origin === CHATGPT_ORIGIN && url.pathname === "/auth/login")
        finish("sign_in");
      else finish("unavailable");
    }
    function updated(id: number, _: unknown, tab: chrome.tabs.Tab) {
      if (id === tabId) inspect(tab);
    }
    function removed(id: number) {
      if (id === tabId) finish("unavailable");
    }
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    void chrome.tabs.get(tabId).then(inspect, () => {
      finish("unavailable");
    });
  });
}

export async function handoff(
  prompt: Prompt,
): Promise<{ result: SendResult | "sign_in"; tabId?: number }> {
  const source = await chrome.tabs.getCurrent();
  if (source?.id === undefined) return { result: "unavailable" };
  const target = await chrome.tabs.create({
    url: "about:blank",
    windowId: source.windowId,
    index: source.index + 1,
    active: true,
  });
  const tabId = target.id;
  if (tabId === undefined) return { result: "unavailable" };
  await chrome.tabs.update(tabId, { url: chatgptHome });
  const ready = await waitForChat(tabId);
  let result: SendResult | "sign_in" =
    ready === "ready" ? "unavailable" : ready;
  if (ready === "ready") {
    try {
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId },
        func: sendInComposer,
        args: [prompt],
      });
      result = execution?.result ?? "uncertain";
    } catch {
      result = "uncertain";
    }
  }
  if (result !== "sent") {
    const current = await chrome.tabs.get(tabId).catch(() => undefined);
    if (current?.active) {
      await chrome.tabs
        .update(source.id, { active: true })
        .catch(() => undefined);
    }
  }
  return { result, tabId };
}

export async function openChat(tabId?: number) {
  if (tabId !== undefined) {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (tab?.url?.startsWith(chatgptHome)) {
      await chrome.tabs.update(tabId, { active: true });
      return;
    }
  }
  await chrome.tabs.create({ url: chatgptHome });
}
