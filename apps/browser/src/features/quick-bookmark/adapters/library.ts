import { collectBookmarks, type FolderUsage } from "../domain/search";

export const permission: chrome.permissions.Permissions = {
  permissions: ["bookmarks"],
};
const usageKey = "mods.bookmarkFolderUsage.v1";

async function readUsage(): Promise<FolderUsage> {
  const value: unknown = (await chrome.storage.local.get(usageKey))[usageKey];
  if (!value || typeof value !== "object") return {};
  const entries = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, FolderUsage[string]] => {
      const item = entry[1];
      return (
        !!item &&
        typeof item === "object" &&
        "count" in item &&
        typeof item.count === "number" &&
        Number.isSafeInteger(item.count) &&
        item.count > 0 &&
        "recent" in item &&
        typeof item.recent === "number" &&
        Number.isFinite(item.recent)
      );
    },
  );
  return Object.fromEntries(entries);
}

export async function recordFolder(folderId: string) {
  const usage = await readUsage();
  const record = {
    ...usage,
    [folderId]: {
      count: (usage[folderId]?.count ?? 0) + 1,
      recent: Date.now(),
    },
  };
  const capped = Object.fromEntries(
    Object.entries(record)
      .sort((a, b) => b[1].recent - a[1].recent)
      .slice(0, 1000),
  );
  await chrome.storage.local.set({ [usageKey]: capped });
}

export async function readBookmarkLibrary() {
  if (!(await chrome.permissions.contains(permission))) return undefined;
  const [roots, usage] = await Promise.all([
    chrome.bookmarks.getTree(),
    readUsage(),
  ]);
  return { items: collectBookmarks(roots), usage };
}

export function watchBookmarkLibrary(refresh: () => void) {
  // The optional API appears only while access is granted.
  const api = (chrome as Partial<typeof chrome>).bookmarks;
  const events = api
    ? [
        api.onCreated,
        api.onChanged,
        api.onMoved,
        api.onRemoved,
        api.onImportEnded,
      ]
    : [];
  for (const event of events) event.addListener(refresh);
  chrome.permissions.onRemoved.addListener(refresh);
  return () => {
    for (const event of events) event.removeListener(refresh);
    chrome.permissions.onRemoved.removeListener(refresh);
  };
}
