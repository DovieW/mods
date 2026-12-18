import { index, type Entry } from "../domain/library";
import { editEntry, type Edit } from "../domain/organization";
import { nameOf, filterRows, fresh, type View } from "../domain/views";
import {
  sites,
  providers,
  patterns,
  siteOf,
  type Site,
} from "../domain/providers";
import {
  profile,
  profileStateKey,
  revision,
  optionsKey,
  searchKey,
  healthKey,
  syncStatusKey,
  prefs,
  options,
  health,
  granted,
  sharedId,
  list,
  update,
  type Preferences,
} from "./store";
import { saved, save, synchronize } from "./sync";
import { openTabs, bindings } from "./tabs";
import { openModsSidebar } from "../../../platform/chrome/side-panel";
export {
  open,
  close,
  openMany,
  openTabs,
  watchTabs,
  settings,
  shortcutSettings,
} from "./tabs";
export { synchronize } from "./sync";
export { backup, restore, importChrome } from "./backup";
export async function historySites() {
  return (await options(await profile())).sites.map((site) => patterns([site]));
}
async function version(id: string) {
  const key = revision + id;
  const value: unknown = (await chrome.storage.local.get(key))[key];
  return typeof value === "string" ? value : "";
}
export async function state(
  edit = false,
  last?: { id: string; generation: string; items: Entry[] },
) {
  if (chrome.extension.inIncognitoContext)
    throw Error("Use a regular Chrome window.");
  const id = await profile(edit);
  const generation = await version(id);
  const [
    window,
    config,
    shared,
    items,
    searches,
    checks,
    permissions,
    keys,
    status,
  ] = await Promise.all([
    chrome.windows.getCurrent(),
    options(id),
    sharedId(id),
    last?.id === id && last.generation === generation ? last.items : list(id),
    saved(id),
    health(id),
    Promise.all(
      providers.map(async (site) => [site, await granted(site)] as const),
    ),
    edit ? bindings() : undefined,
    chrome.storage.local.get(syncStatusKey + id),
  ]);
  return {
    id,
    generation,
    windowId: window.id,
    config,
    shared: !!shared,
    items,
    searches: searches.filter((s) => !s.deleted),
    health: checks,
    keys,
    granted: Object.fromEntries(permissions) as Record<Site, boolean>,
    status: status[syncStatusKey + id] as
      { at: number; error: string } | undefined,
  };
}
export function watch(
  currentId: () => string | undefined,
  refresh: () => void,
) {
  const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
    const id = currentId();
    if (
      profileStateKey in changes ||
      [revision, optionsKey, searchKey, healthKey, syncStatusKey].some((k) =>
        id
          ? k + id in changes
          : Object.keys(changes).some((key) => key.startsWith(k)),
      )
    )
      refresh();
  };
  chrome.storage.local.onChanged.addListener(listener);
  chrome.permissions.onAdded.addListener(refresh);
  chrome.permissions.onRemoved.addListener(refresh);
  return () => {
    chrome.storage.local.onChanged.removeListener(listener);
    chrome.permissions.onAdded.removeListener(refresh);
    chrome.permissions.onRemoved.removeListener(refresh);
  };
}
export async function configure(id: string, patch: Partial<Preferences>) {
  await prefs(id, () => patch);
  // Settings can target a shared profile that isn't active in this window.
  if (patch.sync) await synchronize(id);
}
export async function toggle(id: string, site: Site, on: boolean) {
  if (on && !(await chrome.permissions.request({ origins: patterns([site]) })))
    throw Error("Allow access to " + sites[site].label + " to collect links.");
  await prefs(id, (current) => ({
    sites: providers.filter((s) =>
      site === s ? on : current.sites.includes(s),
    ),
  }));
}
export function library(windowId?: number) {
  if (windowId !== undefined)
    return openModsSidebar(chrome, { windowId }, "history");
  return chrome.tabs.create({
    url: chrome.runtime.getURL("chatgpt-history.html"),
  });
}
// The launcher document owns this one profile-scoped index. Reuse it while
// typing and discard it on revision/profile changes or when the frame closes.
let cached:
  | { id: string; generation: string; rows: Promise<ReturnType<typeof index>> }
  | undefined;
async function paletteIndex() {
  const id = await profile();
  const generation = await version(id);
  if (cached?.id === id && cached.generation === generation) return cached.rows;
  const rows = list(id).then(index);
  const snapshot = { id, generation, rows };
  cached = snapshot;
  try {
    return await rows;
  } catch (error) {
    if (cached === snapshot) cached = undefined;
    throw error;
  }
}
export async function palette(
  query: string,
  group: View["group"] = "all",
  chatgpt = false,
) {
  if (chrome.extension.inIncognitoContext) return [];
  const rows = await paletteIndex();
  const tabs =
    group === "open" ? await openTabs() : new Map<string, chrome.tabs.Tab[]>();
  const { pinned, ordinary } = filterRows(
    rows,
    { ...fresh, query, group, related: true, site: chatgpt ? "chatgpt" : "" },
    tabs,
    undefined,
    Date.now(),
  );
  return [...pinned, ...ordinary].slice(0, 40).map(({ item, project }) => ({
    id: item.id,
    title: nameOf(item),
    url: item.url,
    detail: [
      sites[siteOf(item.id)].label,
      item.pin ? "Pinned" : "",
      item.id.startsWith("p:") ? "Project" : project ? nameOf(project) : "",
      item.folder,
    ]
      .filter(Boolean)
      .join(" · "),
  }));
}
export async function modify(id: string, items: Entry[], patch: Edit) {
  const now = Date.now();
  await update(
    id,
    items.map((item) => ({
      id: item.id,
      change: (old) => editEntry(old, patch, now),
    })),
  );
  await synchronize(id);
}
export async function reorder(
  id: string,
  item: Entry,
  before: Entry | undefined,
) {
  const all = (await list(id))
    .filter((e) => e.pin && e.id !== item.id)
    .sort(
      (a, b) =>
        (a.rank ?? a.first) - (b.rank ?? b.first) || a.id.localeCompare(b.id),
    );
  const position = all.findIndex((e) => e.id === before?.id);
  all.splice(position < 0 ? all.length : position, 0, item);
  const now = Date.now();
  await update(
    id,
    all.map((e, i) => ({
      id: e.id,
      change: (old) =>
        old && (old.pin || e.id === item.id) && (!old.pin || old.rank !== i + 1)
          ? editEntry(old, { pin: true, rank: i + 1 }, now)
          : undefined,
    })),
  );
  await synchronize(id);
}
export async function saveSearch(
  id: string,
  name: string,
  view: View,
  remove?: string,
) {
  await save(id, name, view, remove);
  await synchronize(id);
}
export async function clear(id: string) {
  await configure(id, { sites: [], sync: false });
  await chrome.storage.local.remove([
    searchKey + id,
    healthKey + id,
    syncStatusKey + id,
  ]);
  await update(id, [], true);
}
