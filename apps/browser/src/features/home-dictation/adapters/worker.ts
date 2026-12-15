import { aiHost } from "../../../platform/chrome/ai-helper";
import { portName, siteRule } from "../domain/rules";
import { key, origins, read } from "./storage";

const script = "mods-home-dictation";
const file = "dictation-focus.js";
export function registerHomeDictation() {
  const active = new Set<() => void>();
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== portName) return;
    const sender = port.sender;
    const tabId = sender?.tab?.id;
    if (
      !sender ||
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      !sender.documentId ||
      sender.tab?.incognito ||
      tabId === undefined ||
      !sender.url ||
      !/^https?:/.test(sender.url)
    ) {
      port.disconnect();
      return;
    }
    const url = sender.url;
    let native: chrome.runtime.Port | undefined;
    let pending: string | undefined;
    function close() {
      if (!active.delete(close)) return;
      native?.disconnect();
      port.disconnect();
    }
    active.add(close);
    port.onDisconnect.addListener(close);
    async function rule() {
      if (tabId === undefined) return "block";
      const [tab, prefs] = await Promise.all([chrome.tabs.get(tabId), read()]);
      if (
        !prefs.enabled ||
        !tab.active ||
        tab.incognito ||
        tab.url !== url ||
        tab.pendingUrl ||
        !(await chrome.windows.get(tab.windowId)).focused
      )
        return "block";
      return siteRule(prefs.rules, new URL(url).hostname.replace(/\.$/, ""));
    }
    port.onMessage.addListener(
      ({ id, field }: { id: string; field: string | null }) => {
        if (!pending || pending !== id) {
          close();
          return;
        }
        pending = undefined;
        void rule()
          .then((value) =>
            native?.postMessage({
              id,
              answer: field ? { field, rule: value } : null,
            }),
          )
          .catch(close);
      },
    );
    void read()
      .then((prefs) => {
        if (!active.has(close) || !prefs.enabled) {
          close();
          return;
        }
        native = chrome.runtime.connectNative(aiHost);
        native.onDisconnect.addListener(() => {
          if (chrome.runtime.lastError) close();
          close();
        });
        native.onMessage.addListener(
          ({ id, phase }: { id: string; phase: string }) => {
            if (
              pending ||
              typeof id !== "string" ||
              !["check", "paste", "enter"].includes(phase)
            ) {
              close();
              return;
            }
            pending = id;
            port.postMessage({ id, phase });
          },
        );
        native.postMessage({ action: "dictation-focus", protocol: 1 });
      })
      .catch(close);
  });
  let queue = Promise.resolve();
  function sync(reload = false) {
    queue = queue
      .then(async () => {
        const prefs = await read();
        const [existing] = await chrome.scripting.getRegisteredContentScripts({
          ids: [script],
        });
        if (!prefs.enabled) {
          for (const close of active) close();
          if (existing)
            await chrome.scripting.unregisterContentScripts({ ids: [script] });
          return;
        }
        if (!existing)
          await chrome.scripting.registerContentScripts([
            { id: script, matches: origins, js: [file] },
          ]);
        if (!existing || reload) {
          const tabs = await chrome.tabs.query({ url: origins, active: true });
          await Promise.allSettled(
            tabs.flatMap((tab) =>
              tab.id && !tab.incognito
                ? [
                    chrome.scripting.executeScript({
                      target: { tabId: tab.id },
                      files: [file],
                    }),
                  ]
                : [],
            ),
          );
        }
      })
      .catch(() => {
        for (const close of active) close();
      });
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && key in changes) sync(true);
  });
  chrome.permissions.onRemoved.addListener(() => {
    sync();
  });
  chrome.permissions.onAdded.addListener(() => {
    sync();
  });
  chrome.runtime.onInstalled.addListener(() => {
    sync(true);
  });
  sync();
}
