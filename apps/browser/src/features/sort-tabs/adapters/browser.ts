import { layout, type Row, type Plan } from "../domain/layout";
import { labels, grant, title } from "./titles";
const key = "mods.sortTabs.undo";
export async function snapshot(): Promise<Row[]> {
  const [tabs, groups] = await Promise.all([
    chrome.tabs.query({ windowType: "normal" }),
    chrome.tabGroups.query({}),
  ]);
  return tabs.flatMap((t) => {
    if (
      t.incognito ||
      t.id === undefined ||
      t.url?.startsWith(chrome.runtime.getURL("options.html"))
    )
      return [];
    const g = groups.find((g) => g.id === t.groupId);
    return [
      {
        id: t.id,
        win: t.windowId,
        title: t.title ?? "",
        url: t.url ?? "",
        gid: t.groupId,
        group: g?.title ?? "",
        color: g?.color ?? chrome.tabGroups.Color.GREY,
        collapsed: g?.collapsed ?? false,
        pinned: t.pinned,
        split: t.splitViewId ?? -1,
        pending: !!t.pendingUrl,
        active: t.active,
      },
    ];
  });
}
type Undo = {
  titles?: Record<number, string>;
  before: Row[];
  after: Row[];
  ids: number[];
};
function check(rows: Row[], expected: Row[]) {
  const state = (list: Row[]) =>
    JSON.stringify(
      list.map((t) => [
        t.id,
        t.win,
        t.url,
        t.pending,
        t.gid,
        t.group,
        t.color,
        t.collapsed,
        t.pinned,
        t.split,
      ]),
    );
  if (state(rows) !== state(expected))
    throw Error(
      "Tabs or groups changed. Review a fresh preview before sorting.",
    );
}
async function detach(ids: number[], rows: Row[]) {
  const grouped = rows.filter((t) => ids.includes(t.id) && t.gid >= 0);
  if (grouped.length)
    await chrome.tabs.ungroup(
      grouped.map((t) => t.id) as [number, ...number[]],
    );
}
async function restore(data: Undo) {
  const { ids, before } = data;
  const now = await snapshot();
  if (
    ids.some(
      (id) =>
        !now.some(
          (t) =>
            t.id === id &&
            !t.pinned &&
            t.split < 0 &&
            t.url === before.find((x) => x.id === id)?.url,
        ),
    )
  )
    throw Error("A sorted tab changed. Cannot safely undo.");
  for (const t of before) {
    const expected = data.titles?.[t.id];
    if (expected) await title(t.id, t.url, expected, t.title);
  }
  await detach(ids, now);
  const groups = new Map<number, Row[]>();
  for (const win of new Set(before.map((t) => t.win))) {
    const rows = before.filter((t) => t.win === win);
    for (const t of rows) {
      if (!ids.includes(t.id)) continue;
      await chrome.tabs.move(t.id, { windowId: win, index: -1 });
      if (t.gid >= 0) groups.set(t.gid, [...(groups.get(t.gid) ?? []), t]);
    }
  }
  for (const win of new Set(before.map((t) => t.win))) {
    const rows = before.filter((t) => t.win === win);
    for (const [index, t] of rows.entries())
      if (ids.includes(t.id)) {
        const current = (await chrome.tabs.query({ windowId: win })).filter(
          (x) => !x.url?.startsWith(chrome.runtime.getURL("options.html")),
        );
        await chrome.tabs.move(t.id, {
          windowId: win,
          index: current[index]?.index ?? -1,
        });
      }
  }
  for (const [gid, rows] of groups) {
    const first = rows[0];
    if (!first) continue;
    const tabIds = rows.map((t) => t.id) as [number, ...number[]];
    if (before.some((t) => t.gid === gid && !ids.includes(t.id)))
      await chrome.tabs.group({ groupId: gid, tabIds });
    else {
      const group = await chrome.tabs.group({
        tabIds,
        createProperties: { windowId: first.win },
      });
      await chrome.tabGroups.update(group, {
        title: first.group,
        color: first.color,
        collapsed: first.collapsed,
      });
    }
  }
  for (const t of before)
    if (t.active && ids.includes(t.id))
      await chrome.tabs.update(t.id, { active: true });
}
export async function apply(p: Plan) {
  const edits = labels(p);
  await grant(p, edits);
  return navigator.locks.request(key, async () => {
    const before = await snapshot();
    check(before, p.rows);
    const blocks = layout(p);
    const ids = blocks.flatMap((b) => b.ids);
    if (!ids.length) throw Error("Nothing to sort.");
    for (const win of new Set(before.map((t) => t.win))) {
      if (
        before.every(
          (t) =>
            t.win !== win ||
            blocks.some((b) => b.win !== win && b.ids.includes(t.id)),
        )
      )
        throw Error(
          "This would empty a window. Keep one tab there or change the destination.",
        );
    }
    const data: Undo = { before, after: [], ids };
    await chrome.storage.session.set({ [key]: data });
    try {
      await detach(ids, before);
      for (const b of blocks) {
        await chrome.tabs.move(b.ids, { windowId: b.win, index: -1 });
        if (p.settings.groups && b.ids.length > 1) {
          const group = await chrome.tabs.group({
            tabIds: b.ids as [number, ...number[]],
            createProperties: { windowId: b.win },
          });
          await chrome.tabGroups.update(group, {
            title: p.topics[b.topic]?.name ?? "",
          });
        }
      }
      for (const t of before)
        if (
          t.active &&
          ids.includes(t.id) &&
          blocks.some((b) => b.win === t.win && b.ids.includes(t.id))
        )
          await chrome.tabs.update(t.id, { active: true });
      const changed: Record<number, string> = {};
      data.titles = changed;
      for (const t of before) {
        const mark = edits.get(t.id);
        if (
          mark &&
          !t.title.startsWith(mark) &&
          (await title(t.id, t.url, t.title, mark + t.title))
        )
          changed[t.id] = mark + t.title;
      }
      data.after = await snapshot();
      await chrome.storage.session.set({ [key]: data });
      return edits.size - Object.keys(changed).length;
    } catch (error) {
      await restore(data);
      await chrome.storage.session.remove(key);
      throw error;
    }
  });
}
export async function undo() {
  await navigator.locks.request(key, async () => {
    const data = (await chrome.storage.session.get(key))[key] as
      Undo | undefined;
    if (!data) throw Error("No sort to undo in this session.");
    if (data.after.length) check(await snapshot(), data.after);
    await restore(data);
    await chrome.storage.session.remove(key);
  });
}
import type { Topic } from "../domain/classify";
import { defaults, type Settings } from "../domain/layout";
export type Entry = {
  name: string;
  time: number;
  topics: Topic[];
  count: number;
};
const localKey = "mods.sortTabs.local";
export async function load() {
  if (chrome.extension.inIncognitoContext)
    throw Error("Use Sort Tabs in a regular window.");
  const win = await chrome.windows.getCurrent();
  if (!win.id || win.type !== "normal")
    throw Error("Open Sort Tabs in a normal window.");
  const data = (await chrome.storage.local.get(localKey))[localKey] as
    { settings: Settings; entries: Entry[] } | undefined;
  return {
    settings: { ...defaults, ...data?.settings },
    entries: data?.entries ?? [],
    current: win.id,
    rows: await snapshot(),
  };
}
export async function save(settings: Settings, entries: Entry[]) {
  await chrome.storage.local.set({ [localKey]: { settings, entries } });
}
