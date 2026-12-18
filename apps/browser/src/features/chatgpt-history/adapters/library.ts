import {
  address,
  observe,
  title,
  index,
  search,
  type Entry,
} from "../domain/library";
import {
  profile,
  profileStateKey,
  revision,
  pref,
  access,
  enabled,
  list,
  update,
  type Update,
} from "./store";
import { openModsSidebar } from "../../../platform/chrome/side-panel";

export async function historySites() {
  return (await enabled(await profile())) ? [access.origins] : [];
}
export async function state(edit = false) {
  if (chrome.extension.inIncognitoContext)
    throw Error("Use a regular Chrome window.");
  const id = await profile(edit);
  return {
    id,
    windowId: (await chrome.windows.getCurrent()).id,
    enabled: await enabled(id),
    granted: await chrome.permissions.contains(access),
    items: await list(id),
  };
}
export function watch(id: string, refresh: () => void) {
  const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
    if (
      profileStateKey in changes ||
      revision + id in changes ||
      pref + id in changes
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
export async function toggle(id: string, on: boolean) {
  if (on && !(await chrome.permissions.request(access)))
    throw Error("Allow access to ChatGPT to start collecting.");
  await chrome.storage.local.set({ [pref + id]: on });
}
export function library(windowId?: number) {
  if (windowId !== undefined)
    return openModsSidebar(chrome, { windowId }, "history");
  return chrome.tabs.create({
    url: chrome.runtime.getURL("chatgpt-history.html"),
  });
}
export async function openTabs() {
  const result = new Map<string, chrome.tabs.Tab>();
  for (const tab of await chrome.tabs.query({ url: access.origins })) {
    const link = address(tab.url ?? "");
    if (link && tab.id !== undefined && !tab.incognito)
      result.set(link.id, tab);
  }
  return result;
}
export function watchTabs(refresh: () => void) {
  const changed = (_: number, info: chrome.tabs.OnUpdatedInfo) => {
    if (info.url) refresh();
  };
  chrome.tabs.onUpdated.addListener(changed);
  chrome.tabs.onRemoved.addListener(refresh);
  return () => {
    chrome.tabs.onUpdated.removeListener(changed);
    chrome.tabs.onRemoved.removeListener(refresh);
  };
}
export async function open(item: Pick<Entry, "id" | "url">) {
  const tab = (await openTabs()).get(item.id);
  if (tab?.id !== undefined) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else await chrome.tabs.create({ url: item.url });
}
export async function palette(query: string) {
  if (chrome.extension.inIncognitoContext) return [];
  const data = await list(await profile());
  return search(index(data), query, true)
    .slice(0, 12)
    .map(({ item, project }) => ({
      id: item.id,
      title: item.title,
      url: item.url,
      detail: [project?.title, item.folder].filter(Boolean).join(" · "),
    }));
}
export async function modify(
  id: string,
  items: Entry[],
  patch: Partial<Pick<Entry, "folder" | "pin" | "hidden">>,
) {
  await update(
    id,
    items.map((item) => ({
      id: item.id,
      change: (old) =>
        old
          ? patch.hidden
            ? {
                ...old,
                hidden: true,
                title: "",
                aliases: [],
                folder: "",
                pin: false,
                url: "",
                project: "",
                opened: 0,
                seen: 0,
                first: 0,
                visits: 0,
              }
            : { ...old, ...patch }
          : undefined,
    })),
  );
}
export async function clear(id: string) {
  await toggle(id, false);
  await update(id, [], true);
}
export function backup(items: Entry[]) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify({ version: 1, items })], {
      type: "application/json",
    }),
  );
  a.download = "chatgpt-history.json";
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
  }, 1000);
}
export async function restore(id: string, file: File) {
  if (file.size > 50000000) throw Error("Choose a backup under 50 MB.");
  const raw: unknown = JSON.parse(await file.text());
  if (
    !raw ||
    typeof raw !== "object" ||
    !("version" in raw) ||
    raw.version !== 1 ||
    !("items" in raw) ||
    !Array.isArray(raw.items)
  )
    throw Error("Select a ChatGPT History backup.");
  const changes = new Map<string, Update>();
  const number = (v: unknown) =>
    typeof v === "number" &&
    Number.isSafeInteger(v) &&
    v >= 0 &&
    v <= Date.now()
      ? v
      : 0;
  for (const value of raw.items as (Partial<Entry> | null)[]) {
    const link = address(typeof value?.url === "string" ? value.url : ""),
      name = title(value?.title);
    if (!value || !link || !name) throw Error("Invalid chat or project link.");
    const entry = {
      ...observe(link, name, number(value.seen), false),
      first: number(value.first),
      opened: number(value.opened),
      visits: number(value.visits),
      aliases: Array.isArray(value.aliases)
        ? value.aliases.map(title).filter(Boolean).slice(0, 12)
        : [],
      folder: title(value.folder).slice(0, 60),
      pin: value.pin === true,
    };
    changes.set(link.id, {
      id: link.id,
      change: (old) => (old && !old.hidden ? undefined : entry),
    });
  }
  await update(id, [...changes.values()]);
}
export async function importChrome(id: string) {
  if (!(await chrome.permissions.request({ permissions: ["history"] })))
    throw Error("Allow Chrome history access to import.");
  let endTime = Date.now();
  const changes = new Map<string, Update>();
  while (endTime > 0) {
    const page = await chrome.history.search({
      text: "chatgpt.com",
      startTime: 0,
      endTime,
      maxResults: 1000,
    });
    for (const row of page) {
      const link = address(row.url ?? "");
      const name = title(
        row.title?.replace(/^ChatGPT\s*[-–—|]\s*|\s*[-–—|]\s*ChatGPT$/gi, ""),
      );
      if (
        !link ||
        !name ||
        name === "ChatGPT" ||
        !row.lastVisitTime ||
        changes.has(link.id)
      )
        continue;
      const time = Math.floor(row.lastVisitTime);
      changes.set(link.id, {
        id: link.id,
        change: (old) =>
          old?.hidden
            ? undefined
            : {
                ...observe(link, name, time, false, old),
                opened: Math.max(old?.opened ?? 0, time),
                visits: Math.max(old?.visits ?? 0, row.visitCount ?? 1),
              },
      });
    }
    const last = page.at(-1)?.lastVisitTime;
    if (page.length < 1000 || !last || last >= endTime) break;
    endTime = last - 1;
  }
  await update(id, [...changes.values()]);
  return changes.size;
}
