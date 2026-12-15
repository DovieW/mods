export type GroupEntry = {
  id: number;
  windowId: number;
  title: string;
  windowLabel: string;
  color: string;
  count: number;
  duplicate: boolean;
};

type GroupMember = { groupId: number; url: string };

export function describeGroups(
  groups: chrome.tabGroups.TabGroup[],
  tabs: GroupMember[],
  currentWindow: number,
): GroupEntry[] {
  const windows = [...new Set(groups.map(({ windowId }) => windowId))].sort(
    (a, b) => a - b,
  );
  const entries = new Map(
    groups.map((group) => [
      group.id,
      {
        id: group.id,
        windowId: group.windowId,
        title: group.title?.trim() || "Unnamed group",
        windowLabel:
          group.windowId === currentWindow
            ? "This window"
            : `Window ${windows.indexOf(group.windowId) + 1}`,
        color: group.color,
        count: 0,
        duplicate: false,
      },
    ]),
  );
  const names = new Map<string, GroupEntry>();
  const urls = new Map<string, GroupEntry>();
  function markDuplicate(
    index: Map<string, GroupEntry>,
    key: string,
    entry: GroupEntry,
  ) {
    if (!key) return;
    const other = index.get(key);
    if (!other) index.set(key, entry);
    else if (other.id !== entry.id) {
      other.duplicate = true;
      entry.duplicate = true;
    }
  }
  for (const group of groups) {
    const entry = entries.get(group.id);
    if (entry)
      markDuplicate(
        names,
        group.title?.trim().toLocaleLowerCase() ?? "",
        entry,
      );
  }
  for (const tab of tabs) {
    const entry = entries.get(tab.groupId);
    if (!entry) continue;
    entry.count++;
    if (/^https?:\/\//.test(tab.url)) markDuplicate(urls, tab.url, entry);
  }
  return [...entries.values()].filter(({ count }) => count > 0);
}

function nameRank(title: string, query: string) {
  if (!query || title === query) return 0;
  if (title.startsWith(query)) return 1;
  if (title.includes(query)) return 2;
  let end = 0;
  for (const letter of query) {
    const next = title.indexOf(letter, end);
    if (next < 0) return Infinity;
    end = next + 1;
  }
  return 3 + end - query.length;
}

export function rankGroups(groups: GroupEntry[], search: string) {
  const query = search.trim().toLocaleLowerCase().slice(0, 160);
  return groups
    .map((group) => ({
      group,
      rank: nameRank(group.title.toLocaleLowerCase(), query),
    }))
    .filter(({ rank }) => Number.isFinite(rank))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.group.title.localeCompare(b.group.title) ||
        a.group.windowId - b.group.windowId,
    )
    .map(({ group }) => group);
}
