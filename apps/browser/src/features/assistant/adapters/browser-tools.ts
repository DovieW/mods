import { z } from "zod";
import { fail, reference, succeed, type Tools } from "../domain/tools";
import { publicUrl, siteGrant, type Scope } from "./scope";

const group = "Tabs and bookmarks";
function label(tab: chrome.tabs.Tab) {
  const url = publicUrl(tab.url);
  return url ? `${tab.title?.slice(0, 120) || url} · ${url}` : "Protected tab";
}
const target = { tab: reference };

export function addBrowserTools(tools: Tools, scope: Scope, windowId: number) {
  tools.add({
    group,
    name: "browser_list_tabs",
    access: "read",
    schema: z.strictObject({
      query: z.string().trim().max(160).nullable(),
      offset: z.number().int().min(0).max(10000).nullable(),
    }),
    description:
      "List or search tabs across the selected scope. Set query and offset to null for the first unfiltered page. Use next for pagination.",
    async run({ query, offset }) {
      const tabs = (await scope.list()).filter(
        (tab) =>
          !query || label(tab).toLowerCase().includes(query.toLowerCase()),
      );
      const start = offset ?? 0;
      const visible = tabs.slice(start, start + 24);
      const items = await Promise.all(
        visible.map(async (tab) => {
          const url = publicUrl(tab.url);
          const grant = siteGrant(tab.url);
          return {
            tab: scope.remember(tab),
            title: url ? tab.title?.slice(0, 120) : "Protected tab",
            url: url ?? null,
            window: tab.windowId,
            group: tab.groupId >= 0 ? tab.groupId : null,
            active: tab.active,
            pinned: tab.pinned,
            discarded: tab.discarded,
            siteAccess:
              grant && !tab.discarded && !tab.frozen
                ? (await chrome.permissions.contains(grant))
                  ? "granted"
                  : "check-on-use"
                : "unavailable",
          };
        }),
      );
      return succeed({
        items,
        total: tabs.length,
        next: start + items.length < tabs.length ? start + items.length : null,
      });
    },
  });
  tools.add({
    group,
    name: "browser_tab_group",
    access: "read",
    schema: z.strictObject(target),
    description: "Read the group title and color for a specific tab.",
    async run({ tab }) {
      const current = await scope.resolve(tab);
      const group =
        current.groupId >= 0
          ? await chrome.tabGroups.get(current.groupId)
          : undefined;
      return succeed(
        group
          ? {
              name: group.title?.slice(0, 120),
              color: group.color,
              collapsed: group.collapsed,
            }
          : null,
      );
    },
  });
  tools.add({
    group,
    name: "browser_focus_tab",
    access: "routine",
    schema: z.strictObject(target),
    description: "Focus a specific web tab and its window.",
    async run({ tab }, { signal }) {
      const current = await scope.resolve(tab, true);
      await chrome.tabs.update(current.id, { active: true });
      signal.throwIfAborted();
      await chrome.windows.update(current.windowId, { focused: true });
      return succeed({ focused: tab });
    },
  });
  tools.add({
    group,
    name: "browser_open_tab",
    access: "review",
    schema: z.strictObject({ url: z.string().max(2000) }),
    description:
      "Propose opening a normal web URL in a new background tab. Provide a public HTTP(S) URL.",
    async run({ url }) {
      const clean = publicUrl(url);
      const current = await chrome.windows.get(windowId);
      if (current.incognito) return fail("Window is unavailable.");
      if (!clean || clean !== URL.parse(url)?.href)
        return fail(
          "Use an HTTP(S) URL without a query or fragment, or open a visible link by reference.",
        );
      return {
        preview: "Open " + clean + " in a new background tab.",
        async check() {
          const current = await chrome.windows.get(windowId);
          if (current.incognito || current.type !== "normal")
            throw Error("Window is unavailable.");
        },
        async apply() {
          await chrome.tabs.create({ url: clean, windowId, active: false });
          return { opened: clean };
        },
      };
    },
  });
  for (const [name, verb] of [
    ["browser_close_tab", "Close"],
    ["browser_reload_tab", "Reload"],
  ] as const) {
    tools.add({
      group,
      name,
      access: "review",
      schema: z.strictObject(target),
      description: verb + " a specific web tab after approval.",
      async run({ tab }) {
        const before = await scope.resolve(tab, true);
        return {
          preview: verb + " " + label(before),
          check: async () => {
            await scope.resolve(tab, true);
          },
          apply: async () => {
            if (name === "browser_close_tab")
              await chrome.tabs.remove((await scope.resolve(tab, true)).id);
            else await chrome.tabs.reload((await scope.resolve(tab, true)).id);
            return { tab, action: verb };
          },
        };
      },
    });
  }
  tools.add({
    group,
    name: "browser_set_pin",
    access: "review",
    schema: z.strictObject({ ...target, pinned: z.boolean() }),
    description: "Pin or unpin a tab after approval.",
    async run({ tab, pinned }) {
      const before = await scope.resolve(tab, true);
      return {
        preview: (pinned ? "Pin " : "Unpin ") + label(before),
        async check() {
          if ((await scope.resolve(tab, true)).pinned !== before.pinned)
            throw Error("Pin state changed during review.");
        },
        async apply() {
          await chrome.tabs.update((await scope.resolve(tab, true)).id, {
            pinned,
          });
          return { tab, pinned };
        },
      };
    },
  });
  tools.add({
    group,
    name: "browser_mute_tab",
    access: "routine",
    schema: z.strictObject({ ...target, muted: z.boolean() }),
    description: "Mute or unmute a web tab’s audio.",
    async run({ tab, muted }) {
      await chrome.tabs.update((await scope.resolve(tab, true)).id, { muted });
      return succeed({ tab, muted });
    },
  });
  tools.add({
    group,
    name: "browser_move_tab",
    access: "review",
    schema: z.strictObject({
      ...target,
      index: z.number().int().min(0).max(10000),
    }),
    description: "Move a tab to a zero-based position in its current window.",
    async run({ tab, index }) {
      const before = await scope.resolve(tab, true);
      return {
        preview: `Move ${label(before)} to position ${index + 1} in its window.`,
        async check() {
          if ((await scope.resolve(tab, true)).index !== before.index)
            throw Error("Tab position changed during review.");
        },
        async apply() {
          const moved = await chrome.tabs.move(
            (await scope.resolve(tab, true)).id,
            { index },
          );
          return { tab, index: moved.index };
        },
      };
    },
  });
  tools.add({
    group,
    name: "browser_group_tabs",
    access: "review",
    schema: z.strictObject({
      tabs: z.array(reference).min(1).max(12),
      title: z.string().min(1).max(80),
    }),
    description: "Put selected tabs from the same window in a new named group.",
    async run({ tabs, title }) {
      const refs = [...new Set(tabs)];
      const before = await Promise.all(
        refs.map((ref) => scope.resolve(ref, true)),
      );
      const first = before[0];
      if (!first || before.some((tab) => tab.windowId !== first.windowId))
        return fail("Choose tabs in the same window.");
      return {
        preview: `Group ${before.map(label).join(", ")} under “${title}”.`,
        async check() {
          const now = await Promise.all(
            refs.map((ref) => scope.resolve(ref, true)),
          );
          if (now.some((tab, i) => tab.groupId !== before[i]?.groupId))
            throw Error("Tab groups changed during review.");
        },
        async apply() {
          await Promise.all(refs.map((ref) => scope.resolve(ref, true)));
          const id = await chrome.tabs.group({
            tabIds: [first.id, ...before.slice(1).map((tab) => tab.id)],
          });
          try {
            await chrome.tabGroups.update(id, { title });
          } catch {
            return { grouped: refs, named: false };
          }
          return { grouped: refs, title };
        },
      };
    },
  });
  tools.add({
    group,
    name: "bookmark_search",
    access: "read",
    schema: z.strictObject({ query: z.string().trim().min(1).max(160) }),
    description:
      "Find bookmarks by title or URL. Requires bookmarks access previously granted by the user.",
    async run({ query }) {
      if (!(await chrome.permissions.contains({ permissions: ["bookmarks"] })))
        return fail("Grant bookmarks access from Browser Mods settings first.");
      const matches = await chrome.bookmarks.search(query);
      return succeed(
        matches
          .filter((entry) => publicUrl(entry.url))
          .slice(0, 25)
          .map((entry) => ({
            title: entry.title.slice(0, 120),
            url: publicUrl(entry.url),
          })),
      );
    },
  });
  tools.add({
    group,
    name: "bookmark_save_tab",
    access: "review",
    schema: z.strictObject(target),
    description: "Propose bookmarking the current page of a specific tab.",
    async run({ tab }) {
      const before = await scope.resolve(tab, true);
      const url = before.url;
      if (
        !(await chrome.permissions.contains({ permissions: ["bookmarks"] })) ||
        !url
      )
        return fail("Grant bookmarks access from Browser Mods settings first.");
      return {
        preview: "Bookmark " + label(before),
        check: async () => {
          await scope.resolve(tab, true);
        },
        async apply() {
          const current = await scope.resolve(tab, true);
          await chrome.bookmarks.create({
            title: current.title ?? "Bookmark",
            url,
          });
          return { saved: publicUrl(url) };
        },
      };
    },
  });
}
