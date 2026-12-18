import {
  personalId,
  profileStateKey,
} from "../../../core/settings-profiles/model";
import {
  legacySettingsProfileId,
  writeProfileTarget,
  readEditingProfile,
} from "../../../platform/storage/settings-profiles";
import { CHATGPT_ORIGINS } from "../../../contracts/chatgpt-screenshot";
import type { Entry } from "../domain/library";
export const access = { origins: CHATGPT_ORIGINS };
export const activeKey = "mods.chatHistory.collector";
export const pref = "mods.chatHistory.enabled.";
export const revision = "mods.chatHistory.revision.";
export { profileStateKey };
export async function profile(edit = false) {
  const target =
    (edit ? (await readEditingProfile())?.id : await writeProfileTarget()) ??
    personalId;
  return target === (await legacySettingsProfileId()) ? personalId : target;
}
export async function enabled(id: string) {
  const key = pref + id;
  return (await chrome.storage.local.get(key))[key] === true;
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
export async function list(id: string) {
  const db = await database(id);
  return new Promise<Entry[]>((resolve, reject) => {
    const request = db.transaction("links").objectStore("links").getAll();
    request.onsuccess = () => {
      resolve((request.result as Entry[]).filter((e) => !e.hidden));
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
  await chrome.storage.local.set({ [revision + id]: Date.now() });
}
