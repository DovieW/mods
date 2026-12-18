import { address, observe, title, type Entry } from "../domain/library";
import { providers, sites, siteOf, displayTitle } from "../domain/providers";
import { savedSchema, validProject, type Saved } from "../domain/organization";
import { update, searchKey, type Update } from "./store";
import { saved, synchronize } from "./sync";
export function backup(items: Entry[], searches: Saved[]) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify({ version: 2, items, searches })], {
      type: "application/json",
    }),
  );
  a.download = "ai-chat-history.json";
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
    (raw.version !== 1 && raw.version !== 2) ||
    !("items" in raw) ||
    !Array.isArray(raw.items)
  )
    throw Error("Select an AI Chat History backup.");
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
      custom: title(value.custom),
      note: typeof value.note === "string" ? value.note.slice(0, 1000) : "",
      created: number(value.created),
      updated: number(value.updated),
      closed: number(value.closed),
      rank: number(value.rank) || number(value.first),
      archived: value.archived === true,
      project: link.project || validProject(link.id, value.project),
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
  const searches =
    "searches" in raw ? savedSchema.array().parse(raw.searches) : [];
  await update(id, [...changes.values()]);
  if (searches.length) {
    const before = await saved(id);
    await chrome.storage.local.set({
      [searchKey + id]: [
        ...before,
        ...searches.filter((s) => !before.some((b) => b.id === s.id)),
      ],
    });
  }
  await synchronize(id);
}
export async function importChrome(id: string) {
  if (!(await chrome.permissions.request({ permissions: ["history"] })))
    throw Error("Allow Chrome history access to import.");
  const changes = new Map<string, Update>();
  for (const site of providers) {
    let endTime = Date.now();
    while (endTime > 0) {
      const page = await chrome.history.search({
        text: new URL(sites[site].origin).hostname,
        startTime: 0,
        endTime,
        maxResults: 1000,
      });
      for (const row of page) {
        const link = address(row.url ?? "");
        const name = title(displayTitle(row.title ?? ""));
        if (
          !link ||
          siteOf(link.id) !== site ||
          !name ||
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
  }
  await update(id, [...changes.values()]);
  return changes.size;
}
