import type { SavedGroupRequest } from "../../../contracts/worker-messages";
import type { TabLoads } from "../../../contracts/tab-load";
import type { BrowserPort } from "../../../platform/chrome/browser";
import {
  maxSavedGroups,
  maxSavedGroupTabs,
  readSavedGroups,
  sameGroup,
  savedGroupSchema,
} from "../domain/saved-groups";
import { groupInWindow } from "./groups";

const key = "mods.tabs.savedGroups.v1";

export async function savedGroupAction(
  api: BrowserPort,
  openTab: TabLoads["open"],
  windowId: number,
  request: SavedGroupRequest,
  signal?: AbortSignal,
) {
  const storage = api.storage.local;
  const groups = readSavedGroups((await storage.get(key))[key]);
  if (request.action === "list")
    return {
      groups: groups.map(({ id, title, color, urls }) => ({
        id,
        title,
        color,
        count: urls.length,
      })),
    };

  if (request.action === "save") {
    const { group, members } = await groupInWindow(
      api,
      request.groupId,
      request.windowId,
      false,
    );
    if (members.length > maxSavedGroupTabs)
      return {
        error: `A saved group can contain up to ${maxSavedGroupTabs} tabs.`,
      };
    const parsed = savedGroupSchema.safeParse({
      id: crypto.randomUUID(),
      title: group.title?.trim().slice(0, 160) ?? "",
      color: group.color,
      urls: [...members]
        .sort((left, right) => left.index - right.index)
        .map((tab) => (tab.pendingUrl ? "" : tab.url)),
    });
    if (!parsed.success)
      return {
        error:
          "Wait for navigation to settle. Each tab needs a regular web address of up to 2,048 characters.",
      };
    if (groups.some((saved) => sameGroup(saved, parsed.data)))
      return { message: "This group is already saved." };
    if (groups.length >= maxSavedGroups)
      return {
        error: `Remove a saved group to make room. You can keep up to ${maxSavedGroups}.`,
      };
    await storage.set({ [key]: [parsed.data, ...groups] });
    return { message: "Group saved on this device." };
  }

  const saved = groups.find(({ id }) => id === request.id);
  if (!saved) return { error: "This saved group is no longer available." };

  if (request.action === "remove") {
    await storage.set({ [key]: groups.filter(({ id }) => id !== saved.id) });
    return { message: "Saved group removed." };
  }

  const tabIds: number[] = [];
  try {
    for (const url of saved.urls) {
      signal?.throwIfAborted();
      const tab = await openTab({ windowId, url, active: false }, false);
      tabIds.push(tab.id);
    }
    signal?.throwIfAborted();
    const groupId = await api.tabs.group({
      tabIds,
      createProperties: { windowId },
    });
    await api.tabGroups.update(groupId, {
      title: saved.title,
      color: saved.color,
    });
    const first = tabIds[0];
    if (first !== undefined) await api.tabs.update(first, { active: true });
    return { message: "Saved group reopened." };
  } catch {
    return {
      error: tabIds.length
        ? `Restoring stopped after opening ${tabIds.length} of ${saved.urls.length} tabs. Your saved group is still available.`
        : "Could not open the saved group in this window.",
    };
  }
}
