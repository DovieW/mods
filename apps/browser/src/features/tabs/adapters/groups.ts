import { commandError } from "../../../core/actions/errors";
import {
  createBrowserPort,
  type BrowserPort,
} from "../../../platform/chrome/browser";
import { describeGroups } from "../domain/groups";

export async function listOpenGroups() {
  const api = createBrowserPort(chrome);
  const [active] = await api.tabs.query({ active: true, currentWindow: true });
  if (!active) return [];
  const [allGroups, tabs] = await Promise.all([
    api.tabGroups.query({}),
    api.tabs.query({ windowType: "normal" }),
  ]);
  const visible = tabs.filter(
    (tab) => tab.incognito === active.incognito && tab.groupId >= 0,
  );
  const ids = new Set(visible.map((tab) => tab.groupId));
  return describeGroups(
    allGroups.filter((group) => ids.has(group.id)),
    visible,
    active.windowId,
  );
}

export async function groupInWindow(
  api: BrowserPort,
  groupId: number,
  windowId: number,
  privateMode: boolean,
) {
  const [group, win, members] = await Promise.all([
    api.tabGroups.get(groupId),
    api.windows.get(windowId),
    api.tabs.query({ windowId, groupId }),
  ]);
  if (
    group.windowId !== windowId ||
    win.type !== "normal" ||
    win.incognito !== privateMode ||
    !members.length
  )
    throw commandError("no_group");
  return { group, members };
}

export async function actOnGroup(
  api: BrowserPort,
  groupId: number,
  windowId: number,
  action: "jump" | "new-tab",
  privateMode: boolean,
) {
  const { members } = await groupInWindow(api, groupId, windowId, privateMode);
  await api.tabGroups.update(groupId, { collapsed: false });
  let selected =
    members.find((tab) => tab.active) ??
    [...members].sort((a, b) => b.lastAccessed - a.lastAccessed)[0];
  if (action === "new-tab") {
    const created = await api.tabs.create({
      windowId,
      index: Math.max(...members.map((tab) => tab.index)) + 1,
      active: false,
    });
    try {
      if (created.groupId !== groupId)
        await api.tabs.group({ groupId, tabIds: created.id });
    } catch (reason) {
      const live = await api.tabs.get(created.id).catch(() => undefined);
      if (
        live &&
        !live.active &&
        live.groupId < 0 &&
        !live.pendingUrl &&
        (!live.url ||
          live.url === "chrome://newtab/" ||
          live.url === "about:blank")
      )
        await api.tabs.remove(created.id).catch(() => {});
      throw reason;
    }
    selected = created;
  }
  if (!selected) throw commandError("no_group");
  const target = await api.tabs.get(selected.id);
  if (
    target.groupId !== groupId ||
    target.windowId !== windowId ||
    target.incognito !== privateMode
  )
    throw commandError("no_group");
  await api.tabs.update(target.id, { active: true });
  await api.windows.update(windowId, { focused: true });
}
