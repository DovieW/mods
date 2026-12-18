import { sha256 } from "../../../platform/crypto/sha256";
import { address } from "../domain/library";
import {
  curated,
  integrate,
  packet,
  packetSchema,
  savedSchema,
  type Saved,
} from "../domain/organization";
import { fresh, type View } from "../domain/views";
import {
  list,
  options,
  searchKey,
  sharedId,
  syncStatusKey,
  update,
  type Update,
} from "./store";

export const syncPrefix = "mods.chatHistory.v1.";
const lock = (id: string) => syncPrefix + id;
export async function saved(id: string) {
  const raw: unknown = (await chrome.storage.local.get(searchKey + id))[
    searchKey + id
  ];
  return Array.isArray(raw)
    ? raw.flatMap((v: unknown) => {
        const parsed = savedSchema.safeParse(v);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
}
export async function save(
  id: string,
  name: string,
  view: View,
  remove?: string,
) {
  await navigator.locks.request(lock(id), async () => {
    const current = await saved(id);
    const entry: Saved = {
      id: remove ?? crypto.randomUUID(),
      name: name.trim().slice(0, 80),
      view: remove ? fresh : view,
      changed: Date.now(),
      deleted: !!remove,
    };
    if (!remove && !entry.name) throw Error("Give the search a name.");
    if (remove && current.find((v) => v.id === remove)?.view.account)
      entry.view = { ...fresh, account: "local" };
    await chrome.storage.local.set({
      [searchKey + id]: [...current.filter((v) => v.id !== entry.id), entry],
    });
  });
}
const short = async (v: string) => (await sha256(v)).slice(0, 24);
function size(text: string) {
  return new TextEncoder().encode(text).byteLength;
}
async function merge(id: string, uuid: string) {
  const prefix = syncPrefix + uuid + ".";
  const [items, searches, all] = await Promise.all([
    list(id, true),
    saved(id),
    chrome.storage.sync.get(null),
  ]);
  const packets = new Map(
    await Promise.all(
      items
        .filter((e) => e.edited || curated(e))
        .map(async (e) => [prefix + "e." + (await short(e.id)), e] as const),
    ),
  );
  const changes: Update[] = [];
  const writes: Record<string, unknown> = {};
  const local = new Map(searches.map((s) => [s.id, s]));
  let changed = false;
  const now = Date.now();
  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith(prefix)) continue;
    if (key.startsWith(prefix + "s.")) {
      const result = savedSchema.safeParse(value);
      if (
        !result.success ||
        result.data.view.account ||
        key !== prefix + "s." + result.data.id ||
        result.data.changed > now + 300000
      )
        continue;
      const s = result.data;
      if ((local.get(s.id)?.changed ?? 0) < s.changed) {
        local.set(s.id, s);
        changed = true;
      }
      continue;
    }
    const result = packetSchema.safeParse(value);
    if (!result.success || result.data.at > now + 300000) continue;
    const p = result.data;
    const known = packets.get(key);
    const link = p.entry ? address(p.entry.url) : undefined;
    const itemId = link?.id ?? known?.id;
    if (
      !itemId ||
      key !== prefix + "e." + (await short(itemId)) ||
      (p.entry && link?.url !== p.entry.url)
    )
      continue;
    if (known && (known.edited || 1) > p.at) continue;
    packets.delete(key);
    if (!known || (known.edited || 1) < p.at)
      changes.push({ id: itemId, change: (old) => integrate(old, p, now) });
  }
  for (const [key, entry] of packets) {
    if (!curated(entry) && !(key in all)) continue;
    writes[key] = packet(entry);
  }
  for (const s of local.values()) {
    if (s.view.account) continue;
    const key = prefix + "s." + s.id;
    const result = savedSchema.safeParse(all[key]);
    if (!result.success || result.data.changed < s.changed) writes[key] = s;
  }
  if ((await sharedId(id)) !== uuid || !(await options(id)).sync) return;
  if (changed)
    await chrome.storage.local.set({
      [searchKey + id]: Array.from(local.values()),
    });
  if (changes.length) await update(id, changes);
  if (!Object.keys(writes).length) return;
  const storage = chrome.storage.sync;
  const merged = { ...all, ...writes };
  let total = 0;
  for (const [k, v] of Object.entries(merged)) {
    const n = size(k) + size(JSON.stringify(v));
    if (n > storage.QUOTA_BYTES_PER_ITEM) throw Error("Item too large");
    total += n;
  }
  if (
    total > storage.QUOTA_BYTES ||
    Object.keys(merged).length > storage.MAX_ITEMS
  )
    throw Error("Sync full");
  await storage.set(writes);
}
export async function synchronize(id: string) {
  if (!(await options(id)).sync) return;
  await navigator.locks.request(lock(id), async () => {
    const uuid = await sharedId(id);
    if (!uuid) return;
    let error = "";
    try {
      await merge(id, uuid);
    } catch {
      error = "Changes kept locally. Check Browser Sync storage and retry.";
    }
    const key = syncStatusKey + id;
    await chrome.storage.local.set({ [key]: { at: Date.now(), error } });
  });
}
