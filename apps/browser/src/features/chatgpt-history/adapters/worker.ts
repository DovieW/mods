import { registerOptionalPageLifecycle } from "../../../platform/chrome/optional-page-lifecycle";
import { address, title, observe } from "../domain/library";
import {
  provider,
  patterns,
  displayTitle,
  type Site,
} from "../domain/providers";
import { validProject } from "../domain/organization";
import { activeKey, sessionKey, dateValue } from "../domain/collector";
import { activity, track, retain } from "./activity";
import {
  access,
  optionsKey,
  options,
  granted,
  profile,
  profileStateKey,
  update,
  healthKey,
  health,
  type Update,
} from "./store";
import { syncPrefix, synchronize } from "./sync";

const id = "mods-chat-history";
const file = "collect-chats.js";
async function reconcile(force: boolean) {
  const target = await profile();
  const config = await options(target);
  const sites: Site[] = [];
  for (const s of config.sites) if (await granted(s)) sites.push(s);
  await retain(target, sites);
  const active = sessionKey(target, sites, config.key);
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
  const matches = patterns(sites);
  const spec = { id, matches, js: [file], runAt: "document_start" as const };
  if (!registered) await chrome.scripting.registerContentScripts([spec]);
  else if (
    force ||
    registered.runAt !== spec.runAt ||
    registered.matches?.join() !== matches.join()
  )
    await chrome.scripting.updateContentScripts([spec]);
  else if (active === before) return;
  const tabs = await chrome.tabs.query({ url: matches });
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
async function ingest(
  target: string,
  site: Site,
  tab: number,
  url: string,
  items: unknown[],
  account: unknown,
  count: unknown,
) {
  const current = address(url);
  const changes = new Map<string, Update>();
  const now = Date.now();
  for (const raw of items) {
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
    if (
      !link ||
      provider(URL.parse(link.url)?.origin) !== site ||
      !name ||
      !displayTitle(name)
    )
      continue;
    const visit =
      link.id === current?.id &&
      "visit" in raw &&
      raw.visit === true &&
      (await track(tab, target, link.id));
    const project =
      link.project ||
      validProject(link.id, "project" in raw ? raw.project : "");
    const created = dateValue("created" in raw ? raw.created : null, now);
    const updated = dateValue("updated" in raw ? raw.updated : null, now);
    const hint = title(account).slice(0, 120);
    changes.set(link.id, {
      id: link.id,
      change: (old) =>
        old?.hidden
          ? undefined
          : {
              ...observe({ ...link, project }, name, now, visit, old),
              ...(created ? { created } : {}),
              ...(updated ? { updated } : {}),
              ...(hint ? { account: hint } : {}),
            },
    });
  }
  if (changes.size) await update(target, [...changes.values()]);
  const previous = await health(target);
  if (changes.size || !previous[site] || now - previous[site].at > 60000)
    await chrome.storage.local.set({
      [healthKey + target]: {
        ...previous,
        [site]: {
          at: now,
          count:
            typeof count === "number" && Number.isSafeInteger(count)
              ? count
              : changes.size,
        },
      },
    });
}
export function registerChatHistory(launch: (tab: number) => Promise<boolean>) {
  const onError = () => {
    console.warn("AI Chat History could not update collection.");
  };
  const sync = async () => synchronize(await profile());
  const queue = registerOptionalPageLifecycle({
    origins: access.origins,
    reconcile: async (change) => {
      await reconcile(change.kind === "update");
      if (change.kind !== "permission") await sync();
    },
    onError,
  });
  const refresh = () => {
    void queue(async () => {
      await reconcile(false);
      await sync();
    }).catch(onError);
  };
  // A freshly opened extension page can enable a shared library before this
  // worker registers its storage listeners. Replay that state on first install.
  // The optional page lifecycle already covers updates and browser restarts.
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install") refresh();
  });
  chrome.storage.local.onChanged.addListener((changes) => {
    if (
      profileStateKey in changes ||
      Object.keys(changes).some((k) => k.startsWith(optionsKey))
    )
      refresh();
  });
  chrome.storage.sync.onChanged.addListener((changes) => {
    if (Object.keys(changes).some((k) => k.startsWith(syncPrefix)))
      void queue(sync).catch(onError);
  });
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void queue(() => activity(tabId, "activate")).catch(onError);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void queue(() => activity(tabId, "close")).catch(onError);
  });
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.url)
      void queue(() => activity(tabId, "navigate", change.url)).catch(onError);
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender, send) => {
    const site = provider(sender.origin);
    const tab = sender.tab;
    const url = sender.url;
    if (
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      (message.type !== "mods.history.links" &&
        message.type !== "mods.history.search") ||
      !("profile" in message) ||
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      !tab?.id ||
      tab.incognito ||
      !site ||
      !url ||
      URL.parse(url)?.origin !== sender.origin ||
      URL.parse(tab.url ?? "")?.origin !== sender.origin
    )
      return false;
    const tabId = tab.id;
    void queue(async () => {
      const target = await profile();
      const config = await options(target);
      if (
        target !== message.profile ||
        !config.sites.includes(site) ||
        !(await granted(site))
      )
        return false;
      if (message.type === "mods.history.search")
        return site === "chatgpt" && config.key && tab.active && launch(tabId);
      if (
        !("items" in message) ||
        !Array.isArray(message.items) ||
        message.items.length > 500
      )
        return false;
      await ingest(
        target,
        site,
        tabId,
        url,
        message.items,
        "account" in message ? message.account : "",
        "count" in message ? message.count : 0,
      );
      return true;
    }).then(send, () => {
      send(false);
    });
    return true;
  });
}
