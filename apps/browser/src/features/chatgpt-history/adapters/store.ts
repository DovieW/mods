import {
  personalId,
  profileStateKey,
} from "../../../core/settings-profiles/model";
import {
  legacySettingsProfileId,
  writeProfileTarget,
  readEditingProfile,
} from "../../../platform/storage/settings-profiles";
import { patterns, providers, type Site } from "../domain/providers";
import { readProfileState } from "../../../core/settings-profiles/model";
import { defaults, shortcuts, type Shortcut } from "../domain/views";
import type { Entry } from "../domain/library";
export const access = { origins: patterns(providers) };
export const optionsKey = "mods.chatHistory.options.";
export const healthKey = "mods.chatHistory.health.";
export const searchKey = "mods.chatHistory.searches.";
export const syncStatusKey = "mods.chatHistory.status.";
export type Preferences = {
  sites: Site[];
  remember: boolean;
  key: boolean;
  sync: boolean;
  shortcuts: Shortcut[];
};
export async function options(id: string): Promise<Preferences> {
  const data = await chrome.storage.local.get([pref + id, optionsKey + id]);
  const raw = data[optionsKey + id] as Partial<Preferences> | undefined;
  const sites = Array.isArray(raw?.sites)
    ? providers.filter((s) => raw.sites?.includes(s))
    : data[pref + id] === true
      ? ["chatgpt" as const]
      : [];
  return {
    sites,
    remember: raw?.remember !== false,
    key: raw?.key !== false,
    sync: raw?.sync === true,
    shortcuts: defaults.map((fallback, i) => {
      const action = raw?.shortcuts?.[i];
      return action && Object.hasOwn(shortcuts, action) ? action : fallback;
    }),
  };
}
export async function prefs(
  id: string,
  change: (current: Preferences) => Partial<Preferences>,
) {
  await navigator.locks.request(optionsKey + id, async () => {
    const old = await options(id);
    const next = { ...old, ...change(old) };
    await chrome.storage.local.set({
      [optionsKey + id]: next,
      [pref + id]: next.sites.includes("chatgpt"),
    });
  });
}
export async function sharedId(id: string) {
  const state = readProfileState(
    (await chrome.storage.local.get(profileStateKey))[profileStateKey],
  );
  const p =
    id === personalId
      ? state?.profiles[0]
      : state?.profiles.find((p) => p.id === id);
  return p?.shared ? p.id : undefined;
}
export const granted = (site: Site) =>
  chrome.permissions.contains({ origins: patterns([site]) });
export type Health = Partial<Record<Site, { at: number; count: number }>>;
export async function health(id: string): Promise<Health> {
  return (
    ((await chrome.storage.local.get(healthKey + id))[healthKey + id] as
      Health | undefined) ?? {}
  );
}

const pref = "mods.chatHistory.enabled.";
export const revision = "mods.chatHistory.revision.";
export { profileStateKey };
export async function profile(edit = false) {
  const target =
    (edit ? (await readEditingProfile())?.id : await writeProfileTarget()) ??
    personalId;
  return target === (await legacySettingsProfileId()) ? personalId : target;
}
function database(id: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("mods.chat-history." + id, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("links", { keyPath: "id" });
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? Error("History access failed."));
    };
  });
}
export async function list(id: string, includeHidden = false) {
  const db = await database(id);
  return new Promise<Entry[]>((resolve, reject) => {
    const request = db.transaction("links").objectStore("links").getAll();
    request.onsuccess = () => {
      resolve(
        (request.result as Entry[]).filter((e) => includeHidden || !e.hidden),
      );
    };
    request.onerror = () => {
      reject(request.error ?? Error("History access failed."));
    };
    db.close();
  });
}
export type Update = {
  id: string;
  change: (old: Entry | undefined) => Entry | undefined;
};
export async function update(id: string, updates: Update[], clear = false) {
  const db = await database(id);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("links", "readwrite");
    const store = tx.objectStore("links");
    tx.oncomplete = () => {
      resolve();
    };
    tx.onabort = () => {
      reject(tx.error ?? Error("History update failed."));
    };
    if (clear) store.clear();
    for (const item of updates) {
      const req = store.get(item.id);
      req.onsuccess = () => {
        const next = item.change(req.result as Entry | undefined);
        if (next) store.put(next);
      };
    }
    db.close();
  });
  await chrome.storage.local.set({ [revision + id]: crypto.randomUUID() });
}
