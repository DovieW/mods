import { readBrowserCommands } from "../../../platform/chrome/commands";
import { address, type Entry } from "../domain/library";
import { nameOf, type Destination } from "../domain/views";
import { access } from "./store";
type Ref = Pick<Entry, "id" | "url">;
function checked(item: Ref) {
  const link = address(item.url);
  if (!link || link.id !== item.id)
    throw Error("This link is no longer valid.");
  return link.url;
}
function identity(tab: chrome.tabs.Tab) {
  if (tab.incognito || tab.id === undefined) return;
  return address(tab.pendingUrl || tab.url || "")?.id;
}
export async function openTabs() {
  const result = new Map<string, chrome.tabs.Tab[]>();
  for (const tab of await chrome.tabs.query({ url: access.origins })) {
    const id = identity(tab);
    if (id) result.set(id, [...(result.get(id) ?? []), tab]);
  }
  return result;
}
export function watchTabs(refresh: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 60);
  };
  const changed = (_: number, info: chrome.tabs.OnUpdatedInfo) => {
    if (info.url) schedule();
  };
  chrome.tabs.onUpdated.addListener(changed);
  chrome.tabs.onRemoved.addListener(schedule);
  chrome.tabs.onActivated.addListener(schedule);
  chrome.tabs.onAttached.addListener(schedule);
  chrome.tabs.onReplaced.addListener(schedule);
  return () => {
    clearTimeout(timer);
    chrome.tabs.onUpdated.removeListener(changed);
    chrome.tabs.onRemoved.removeListener(schedule);
    chrome.tabs.onActivated.removeListener(schedule);
    chrome.tabs.onAttached.removeListener(schedule);
    chrome.tabs.onReplaced.removeListener(schedule);
  };
}
async function source(tabId?: number) {
  const tab =
    tabId === undefined
      ? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
      : await chrome.tabs.get(tabId);
  if (!tab?.id || !tab.active || tab.incognito)
    throw Error("Select a regular tab first.");
  return tab;
}
export async function open(
  item: Ref,
  where: Destination = "current",
  from?: number,
) {
  const url = checked(item);
  const active = await source(from);
  const { windowId } = active;
  if (where === "window") {
    await chrome.windows.create({ url });
    return;
  }
  if (where !== "current") {
    await chrome.tabs.create({
      url,
      windowId,
      ...(where === "adjacent" ? { index: active.index + 1 } : {}),
      active: true,
    });
    return;
  }
  const tabs = (await openTabs()).get(item.id) ?? [];
  const match =
    tabs.find((t) => t.id === active.id) ??
    tabs.find((t) => t.windowId === windowId) ??
    tabs[0];
  if (
    match?.id !== undefined &&
    identity(await chrome.tabs.get(match.id)) === item.id
  ) {
    if (!match.active) await chrome.tabs.update(match.id, { active: true });
    if (match.windowId !== windowId)
      await chrome.windows.update(match.windowId, { focused: true });
    return;
  }
  if (!active.id || !(await chrome.tabs.get(active.id)).active)
    throw Error("The current tab changed.");
  await chrome.tabs.update(active.id, { url });
}
export async function close(item: Ref, latest: boolean) {
  const matches = (await openTabs()).get(item.id) ?? [];
  // Within one running Chrome session tab IDs follow creation, not focus order.
  const targets = latest
    ? matches.sort((a, b) => (b.id ?? 0) - (a.id ?? 0)).slice(0, 1)
    : matches;
  if (latest && matches.length < 2) return;
  const ids: number[] = [];
  for (const target of targets) {
    if (!target.id) continue;
    const current = await chrome.tabs.get(target.id).catch(() => undefined);
    if (current && identity(current) === item.id) ids.push(target.id);
  }
  if (ids.length) await chrome.tabs.remove(ids);
}
export async function openMany(
  items: Entry[],
  where: "tabs" | "window" | "group",
  groupName?: string,
  from?: number,
) {
  const urls = items.map(checked);
  if (!urls.length) return;
  if (where === "window") {
    await chrome.windows.create({ url: urls });
    return;
  }
  const active = await source(from);
  const ids: number[] = [];
  for (const [offset, url] of urls.entries()) {
    const tab = await chrome.tabs.create({
      url,
      windowId: active.windowId,
      index: active.index + 1 + offset,
      active: false,
    });
    if (tab.id !== undefined) ids.push(tab.id);
  }
  const [first, ...rest] = ids;
  if (where === "group" && first !== undefined) {
    const id = await chrome.tabs.group({
      tabIds: [first, ...rest],
      createProperties: { windowId: active.windowId },
    });
    const name =
      groupName?.trim() ||
      items[0]?.folder ||
      (items.length === 1 && items[0] ? nameOf(items[0]) : "AI chats");
    await chrome.tabGroups.update(id, {
      title: name.slice(0, 60),
      color: "blue",
    });
  }
}
export function settings() {
  return chrome.tabs.create({
    url: chrome.runtime.getURL("options.html#AI%20Chat%20History"),
  });
}
export function shortcutSettings() {
  return chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
}
export async function bindings() {
  const commands = await readBrowserCommands(chrome.commands);
  return Object.fromEntries(
    commands.map((c) => [c.name, c.shortcut || "Unassigned"]),
  ) as Record<string, string>;
}
