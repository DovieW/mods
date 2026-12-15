import type { BookmarkScope } from "../../../contracts/quick-bookmark";

export type BookmarkEntry = {
  id: string;
  title: string;
  path: string;
  url?: string;
  parentId?: string | undefined;
  dateAdded?: number | undefined;
};
type FolderUse = { count: number; recent: number };
export type FolderUsage = Record<string, FolderUse>;
const recentFolderLimit = 10;
const resultLimit = 100;

export function collectBookmarks(roots: chrome.bookmarks.BookmarkTreeNode[]) {
  const items: BookmarkEntry[] = [];
  const visit = (
    node: chrome.bookmarks.BookmarkTreeNode,
    path: string,
    managed: boolean,
  ) => {
    const blocked = managed || !!node.unmodifiable;
    if (node.url) {
      items.push({
        id: node.id,
        title: node.title || node.url,
        path,
        url: node.url,
        parentId: node.parentId,
        dateAdded: node.dateAdded,
      });
      return;
    }
    const next = node.title
      ? [path, node.title].filter(Boolean).join(" / ")
      : path;
    if (node.parentId !== undefined && node.title && !blocked)
      items.push({ id: node.id, title: node.title, path });
    for (const child of node.children ?? []) visit(child, next, blocked);
  };
  for (const root of roots) visit(root, "", false);
  return items;
}

const words = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function oneEdit(left: string, right: string) {
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left.length > right.length) return oneEdit(right, left);
  let changes = 0;
  for (let i = 0, j = 0; i < left.length; i++, j++) {
    if (left[i] === right[j]) continue;
    if (++changes > 1) return false;
    if (left.length !== right.length) i--;
  }
  return true;
}

function termRank(term: string, field: string, fuzzy: boolean) {
  const tokens = words(field);
  if (tokens.includes(term)) return 5;
  if (tokens.some((word) => word.startsWith(term))) return 4;
  if (field.includes(term)) return 3;
  if (
    fuzzy &&
    term.length >= 4 &&
    !/\d/.test(term) &&
    tokens.some((word) => oneEdit(term, word))
  )
    return 1;
  return 0;
}

function recentBookmarks(
  items: readonly BookmarkEntry[],
  scope: BookmarkScope,
  usage: FolderUsage,
) {
  const folders = items
    .filter(({ id, url }) => !url && Object.hasOwn(usage, id))
    .sort(
      (a, b) =>
        (usage[b.id]?.recent ?? 0) - (usage[a.id]?.recent ?? 0) ||
        a.title.localeCompare(b.title),
    )
    .slice(0, recentFolderLimit);
  if (scope === "folders" || !folders.length) return folders;

  const order = new Map(folders.map(({ id }, index) => [id, index]));
  return items
    .flatMap((item) => {
      const folderRank = order.get(item.parentId ?? "");
      return folderRank !== undefined && item.url && openableBookmark(item.url)
        ? [{ item, folderRank }]
        : [];
    })
    .sort(
      (a, b) =>
        a.folderRank - b.folderRank ||
        (b.item.dateAdded ?? 0) - (a.item.dateAdded ?? 0) ||
        a.item.title.localeCompare(b.item.title),
    )
    .slice(0, resultLimit)
    .map(({ item }) => item);
}

export function rankBookmarks(
  items: readonly BookmarkEntry[],
  scope: BookmarkScope,
  search: string,
  includeUrls: boolean,
  usage: FolderUsage,
) {
  const query = search.trim().toLocaleLowerCase().slice(0, 160);
  if (!query) {
    const recent = recentBookmarks(items, scope, usage);
    if (recent.length) return recent;
  }
  const terms = query.split(/\s+/).filter(Boolean);
  const matches = [];
  for (const item of items) {
    if ((scope === "folders") === !!item.url) continue;
    const title = item.title.toLocaleLowerCase();
    const extra = (
      scope === "folders" ? item.path : includeUrls ? (item.url ?? "") : ""
    ).toLocaleLowerCase();
    let score = title === query ? 1000 : title.startsWith(query) ? 30 : 0;
    for (const term of terms) {
      const rank = termRank(term, title, true);
      const extraRank = extra ? termRank(term, extra, false) : 0;
      if (!rank && !extraRank) {
        score = -1;
        break;
      }
      score += Math.max(rank * 2, extraRank);
    }
    if (score >= 0) matches.push({ item, score });
  }
  return matches
    .sort(
      (a, b) =>
        b.score - a.score ||
        (usage[b.item.id]?.count ?? 0) - (usage[a.item.id]?.count ?? 0) ||
        (usage[b.item.id]?.recent ?? 0) - (usage[a.item.id]?.recent ?? 0) ||
        a.item.title.localeCompare(b.item.title),
    )
    .slice(0, resultLimit)
    .map(({ item }) => item);
}

export function openableBookmark(value: string) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}
