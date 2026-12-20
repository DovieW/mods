import { z } from "zod";
import { index, search, type Entry } from "./library";
import { siteOf, providers } from "./providers";

export const filters = {
  all: "All",
  pins: "Pinned",
  chats: "Chats",
  projects: "Projects",
  open: "Open",
  here: "This window",
  elsewhere: "Other windows",
  duplicates: "Duplicates",
  closed: "Recently closed",
  recent: "Last 7 days",
  notes: "With notes",
  unfiled: "Unfiled",
  archived: "Archive",
} as const;
export const orders = {
  opened: "Last opened",
  closed: "Recently closed",
  updated: "Updated",
  created: "Created",
  visits: "Most visited",
  title: "Title",
} as const;
export const viewSchema = z.object({
  query: z.string().max(300),
  group: z.enum(filtersKeys()),
  sort: z.enum(Object.keys(orders) as (keyof typeof orders)[]),
  site: z.union([z.literal(""), z.enum(providers)]),
  project: z.string().max(210),
  folder: z.string().max(64),
  date: z.string().max(10),
  related: z.boolean(),
  account: z.string().max(120),
});
function filtersKeys() {
  return Object.keys(filters) as (keyof typeof filters)[];
}
export type View = z.infer<typeof viewSchema>;
export const fresh: View = {
  query: "",
  group: "all",
  sort: "opened",
  site: "",
  project: "",
  folder: "",
  date: "",
  related: false,
  account: "",
};
export const shortcuts = {
  sidebar: "Open history in sidebar",
  library: "Open library in a tab",
  search: "Search ChatGPT in the palette",
  searchTab: "Search ChatGPT in a tab",
  pins: "Show pinned",
  open: "Show open chats",
  duplicates: "Find duplicate tabs",
  projects: "Browse projects",
  closed: "Show recently closed",
  archived: "View archive",
  notes: "Show chats with notes",
  save: "Toggle pin on current chat",
  archive: "Toggle archive on current chat",
  group: "Open pins in a tab group",
  chatgpt: "New ChatGPT chat",
  claude: "New Claude chat",
  gemini: "New Gemini chat",
  grok: "New Grok chat",
  settings: "Open history settings",
} as const;
export const commands = [
  "chat-history-1",
  "chat-history-2",
  "chat-history-3",
] as const;
export type Shortcut = keyof typeof shortcuts;
export const defaults: Shortcut[] = ["sidebar", "search", "save"];
export type Place = { windowId: number; active: boolean };
export type Locations = ReadonlyMap<string, readonly Place[]>;
export function tabState(tabs: readonly Place[], windowId?: number) {
  if (tabs.some((t) => t.windowId === windowId && t.active)) return "current";
  if (tabs.some((t) => t.windowId === windowId)) return "here";
  return tabs.length ? "elsewhere" : "none";
}
export const nameOf = (e: Entry) => e.custom || e.title;
export function filterRows(
  rows: ReturnType<typeof index>,
  view: View,
  tabs: Locations,
  windowId: number | undefined,
  now: number,
) {
  const { group, project, folder, date, sort, account, site } = view;
  const since = date ? new Date(date + "T00:00").getTime() : 0;
  const hits = search(
    rows.filter(({ item: e }) => {
      if (
        !!e.archived !== (group === "archived") ||
        (site && siteOf(e.id) !== site) ||
        (account && e.account !== account) ||
        (project &&
          (e.id.startsWith("p:") ||
            (project === "none" ? !!e.project : e.project !== project))) ||
        (folder && folder !== "f:" + e.folder) ||
        (since && e.opened < since)
      )
        return false;
      switch (group) {
        case "pins":
          return e.pin;
        case "projects":
          return e.id.startsWith("p:");
        case "chats":
          return e.id.startsWith("c:");
        case "open":
          return tabs.has(e.id);
        case "here":
          return !!tabs.get(e.id)?.some((t) => t.windowId === windowId);
        case "elsewhere":
          return !!tabs.get(e.id)?.some((t) => t.windowId !== windowId);
        case "duplicates":
          return (tabs.get(e.id)?.length ?? 0) > 1;
        case "closed":
          return !!e.closed && !tabs.has(e.id);
        case "recent":
          return e.opened > now - 604800000;
        case "notes":
          return !!e.note;
        case "unfiled":
          return !e.folder;
        default:
          return true;
      }
    }),
    view.query,
    view.related,
  );
  const pinned = hits
    .filter((r) => r.item.pin)
    .sort(
      (a, b) =>
        (a.item.rank ?? a.item.first) - (b.item.rank ?? b.item.first) ||
        a.item.id.localeCompare(b.item.id),
    );
  const ordinary = hits.filter((r) => !r.item.pin);
  // Relevance wins over recency while typing. The default list doubles as Continue.
  if (sort !== "opened")
    ordinary.sort(({ item: a }, { item: b }) =>
      sort === "title"
        ? nameOf(a).localeCompare(nameOf(b))
        : (b[sort] ?? 0) - (a[sort] ?? 0),
    );
  return { pinned, ordinary };
}
export function disposition(event: {
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}) {
  return event.ctrlKey || event.metaKey
    ? event.shiftKey
      ? "end"
      : "adjacent"
    : event.shiftKey
      ? "window"
      : "current";
}
export type Destination = ReturnType<typeof disposition>;
