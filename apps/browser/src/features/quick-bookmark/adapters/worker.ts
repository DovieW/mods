import { openDestination } from "../../../platform/chrome/destination";
import type { BookmarkRequest } from "../../../contracts/quick-bookmark";
import type { CommandHandler, Tab } from "../../../contracts/browser";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { commandError } from "../../../core/actions/errors";
import { permission, recordFolder } from "./library";
import { openableBookmark } from "../domain/search";
import { readInstantFolder } from "./instant-folder";

async function saveInFolder(
  api: BrowserPort,
  folder: chrome.bookmarks.BookmarkTreeNode | undefined,
  url: string,
  source: () => Promise<Tab>,
) {
  if (
    !folder ||
    folder.url ||
    folder.unmodifiable ||
    folder.parentId === undefined
  )
    throw commandError("bookmark_unavailable");
  if (!openableBookmark(url)) throw commandError("no_web_url");
  const existing = await api.bookmarks.getChildren(folder.id);
  const tab = await source();
  if (existing.some((child) => child.url === url)) return;
  await api.bookmarks.create({
    parentId: folder.id,
    title: tab.title || url,
    url,
  });
  await recordFolder(folder.id).catch(() => {});
}

export function createInstantBookmark(api: BrowserPort): CommandHandler {
  return async ({ active }, _granted, invokedTab) => {
    if (!active || active.incognito) throw commandError("no_web_url");
    const target = invokedTab ?? active;
    const source = async () => {
      const live = await api.tabs.get(active.id);
      if (
        target.id !== live.id ||
        target.url !== live.url ||
        target.windowId !== live.windowId ||
        !live.active ||
        live.incognito ||
        live.pendingUrl
      )
        throw commandError("bookmark_source_changed");
      return live;
    };
    if (!(await api.permissions.contains(permission)))
      throw commandError("bookmark_permission");
    const folderId = await readInstantFolder();
    if (!folderId) throw commandError("instant_bookmark_folder");
    const [folder] = await api.bookmarks.get(folderId).catch(() => []);
    if (!folder) throw commandError("instant_bookmark_folder");
    await saveInFolder(api, folder, active.url, source);
  };
}

export async function performBookmark(
  chrome: BrowserPort,
  request: BookmarkRequest,
  sender: chrome.runtime.MessageSender,
  windowId: number,
  copyText: (text: string) => Promise<unknown>,
) {
  if (!(await chrome.permissions.contains(permission)))
    throw commandError("bookmark_permission");
  const source = async () => {
    const tab = await chrome.tabs.get(request.source.id);
    if (
      !tab.active ||
      tab.url !== request.source.url ||
      tab.windowId !== windowId ||
      (sender.tab && sender.tab.incognito !== tab.incognito)
    )
      throw commandError("bookmark_source_changed");
    return tab;
  };
  await source();

  const [node] = await chrome.bookmarks.get(request.bookmarkId).catch(() => []);
  if (!node) throw commandError("bookmark_unavailable");
  if (request.placement === "save") {
    if (!openableBookmark(request.source.url))
      throw commandError("bookmark_unavailable");
    await saveInFolder(chrome, node, request.source.url, source);
    return;
  }
  if (request.placement === "manager") {
    const folder = node.url ? node.parentId : node.id;
    if (!folder || !node.parentId) throw commandError("bookmark_unavailable");
    await openDestination(
      chrome.tabs,
      await source(),
      "chrome://bookmarks/?id=" + encodeURIComponent(folder),
      "end",
    );
    return;
  }
  if (request.placement === "copy-path") {
    if (node.url || !node.parentId) throw commandError("bookmark_unavailable");
    const path = [node.title];
    let id: string | undefined = node.parentId;
    while (id) {
      const parent: chrome.bookmarks.BookmarkTreeNode | undefined = (
        await chrome.bookmarks.get(id)
      )[0];
      if (!parent || path.length >= 128)
        throw commandError("bookmark_unavailable");
      if (parent.parentId) path.push(parent.title);
      id = parent.parentId;
    }
    await source();
    await copyText(path.reverse().join(" / "));
    return;
  }
  if (!node.url || !openableBookmark(node.url))
    throw commandError("bookmark_unavailable");
  const tab = await source();
  if (request.placement === "copy-url" || request.placement === "copy-domain") {
    await copyText(
      request.placement === "copy-url" ? node.url : new URL(node.url).hostname,
    );
    return;
  }
  await openDestination(chrome.tabs, tab, node.url, request.placement);
}
