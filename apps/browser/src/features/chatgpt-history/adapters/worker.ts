import { registerOptionalPageLifecycle } from "../../../platform/chrome/optional-page-lifecycle";
import { CHATGPT_ORIGIN } from "../../../contracts/chatgpt-screenshot";
import { address, title, observe } from "../domain/library";
import {
  access,
  activeKey,
  pref,
  profile,
  enabled,
  profileStateKey,
  update,
  type Update,
} from "./store";

const id = "mods-chat-history";
const file = "collect-chats.js";
async function reconcile(force: boolean) {
  const target = await profile();
  const active =
    (await enabled(target)) && (await chrome.permissions.contains(access))
      ? target
      : "";
  const before = (await chrome.storage.local.get(activeKey))[activeKey];
  const [registered] = await chrome.scripting.getRegisteredContentScripts({
    ids: [id],
  });
  if (before !== active)
    await chrome.storage.local.set({ [activeKey]: active });
  if (!active) {
    if (registered)
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    return;
  }
  if (!registered)
    await chrome.scripting.registerContentScripts([
      { id, matches: access.origins, js: [file], runAt: "document_idle" },
    ]);
  if (registered && active === before && !force) return;
  const tabs = await chrome.tabs.query({ url: access.origins });
  await Promise.allSettled(
    tabs
      .filter(
        (t) => !t.incognito && !t.discarded && !t.frozen && t.id !== undefined,
      )
      .map((t) =>
        chrome.scripting.executeScript({
          target: { tabId: Number(t.id) },
          files: [file],
        }),
      ),
  );
}
export function registerChatHistory() {
  const onError = () => {
    console.warn("ChatGPT History could not update collection.");
  };
  const queue = registerOptionalPageLifecycle({
    origins: access.origins,
    reconcile: (change) => reconcile(change.kind === "update"),
    onError,
  });
  chrome.storage.local.onChanged.addListener((changes) => {
    if (
      profileStateKey in changes ||
      Object.keys(changes).some((k) => k.startsWith(pref))
    )
      void queue(() => reconcile(false)).catch(onError);
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender, send) => {
    if (
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      message.type !== "mods.history.links" ||
      !("items" in message) ||
      !Array.isArray(message.items) ||
      message.items.length > 500 ||
      !("profile" in message) ||
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      !sender.tab ||
      sender.tab.incognito ||
      sender.origin !== CHATGPT_ORIGIN
    )
      return false;
    const current = address(sender.url ?? "");
    const changes = new Map<string, Update>();
    const now = Date.now();
    for (const raw of message.items as unknown[]) {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("url" in raw) ||
        typeof raw.url !== "string" ||
        !("title" in raw)
      )
        continue;
      const link = address(raw.url),
        name = title(raw.title);
      if (!link || !name || name === "ChatGPT" || name === "New chat") continue;
      const visit =
        link.id === current?.id && "visit" in raw && raw.visit === true;
      changes.set(link.id, {
        id: link.id,
        change: (old) =>
          old?.hidden ? undefined : observe(link, name, now, visit, old),
      });
    }
    void queue(async () => {
      const target = await profile();
      if (
        target !== message.profile ||
        !(await enabled(target)) ||
        !(await chrome.permissions.contains(access))
      )
        return false;
      if (changes.size) await update(target, [...changes.values()]);
      return true;
    }).then(send, () => {
      send(false);
    });
    return true;
  });
}
