import { address } from "../domain/library";
import { siteOf, type Site } from "../domain/providers";
import { granted, options, profile, update } from "./store";

// Track only tabs that the opted-in collector actually observed. Session
// storage survives service worker suspension without retaining a tab log.
const key = "mods.chatHistory.tabs";
type Active = { profile: string; id: string };
type Tracked = Record<number, Active | undefined>;
// All access runs on the collector's serial queue. After the first event in
// a worker lifetime, unrelated tab actions require no storage or tab queries.
let cache: Tracked | undefined;
async function tracked() {
  cache ??=
    ((await chrome.storage.session.get(key))[key] as Tracked | undefined) ?? {};
  return cache;
}
async function persist(tabs: Tracked) {
  if (Object.keys(tabs).length)
    await chrome.storage.session.set({ [key]: tabs });
  else await chrome.storage.session.remove(key);
}
export async function retain(target: string, sites: Site[]) {
  const tabs = await tracked();
  let dirty = false;
  for (const [tab, row] of Object.entries(tabs)) {
    if (row?.profile === target && sites.includes(siteOf(row.id))) continue;
    Reflect.deleteProperty(tabs, tab);
    dirty = true;
  }
  if (dirty) await persist(tabs);
}
export async function activity(
  tab: number,
  kind: "activate" | "close" | "navigate",
  url?: string,
) {
  const tabs = await tracked();
  const before = tabs[tab];
  if (!before) return;
  if (kind === "navigate" && address(url ?? "")?.id === before.id) return;
  if (kind !== "activate") {
    Reflect.deleteProperty(tabs, tab);
    await persist(tabs);
  }
  if (kind === "navigate") return;
  const site = siteOf(before.id);
  if (
    (await profile()) !== before.profile ||
    !(await options(before.profile)).sites.includes(site) ||
    !(await granted(site))
  )
    return;
  if (kind === "activate") {
    const t = await chrome.tabs.get(tab).catch(() => undefined);
    if (
      !t?.active ||
      t.incognito ||
      address(t.pendingUrl || t.url || "")?.id !== before.id
    )
      return;
  }
  const now = Date.now();
  await update(before.profile, [
    {
      id: before.id,
      change: (old) =>
        !old || old.hidden
          ? undefined
          : kind === "close"
            ? { ...old, closed: now }
            : { ...old, opened: now, visits: old.visits + 1 },
    },
  ]);
}
export async function track(tab: number, target: string, id: string) {
  const tabs = await tracked();
  const current = tabs[tab];
  if (current?.id === id && current.profile === target) return false;
  tabs[tab] = { profile: target, id };
  await persist(tabs);
  return true;
}
