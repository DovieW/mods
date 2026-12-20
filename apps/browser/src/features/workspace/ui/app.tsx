import { paletteRoutines, requestRoutine } from "../../routines/public-ui";
import { BookmarkMenu, type MenuTarget } from "./bookmark-menu";
import { ArrowLeft, Ellipsis, Search, X } from "lucide-react";
import { useHotkeys } from "@tanstack/react-hotkeys";
import {
  isBookmarkScope,
  type BookmarkPlacement,
  type BookmarkScope,
} from "../../../contracts/quick-bookmark";
import {
  loadYouTubePicker,
  rankBookmarks,
  readBookmarkLibrary,
  watchBookmarkLibrary,
  youtubeVideoId,
} from "../../quick-bookmark/public-ui";
import { Input } from "../../../ui/input";
import { ModIcon } from "../../../ui/mod-icon";
import { shortCommandLabel } from "../../../ui/shortcut-labels";
import {
  siteActions,
  siteGroup,
  type SiteAction,
} from "../../../contracts/site-actions";
import { httpUrl } from "../../../core/rules/scope";
import { commandErrorMessage } from "../../../core/actions/errors";
import { SettingsButtons } from "./settings-buttons";
import type { OptionsProps } from "./options";
import type { ComponentType } from "react";
import {
  featureRoutes,
  defaultOptionsPage,
  settings,
  searchSettings,
  settingsPage,
  workflow,
  type Result,
} from "./model";
import { createRoot } from "react-dom/client";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { commands, type CommandId } from "../../../core/actions/catalog";
import { commandIcons } from "./mod-icons";
import {
  actionSection,
  preferenceDefaults,
  searchSources,
  type Preferences,
} from "../domain/preferences";
import { workspaceBrowser, type WorkspacePort } from "../adapters/browser";
import { useGroupPicker } from "./group-picker";

const YouTubePicker = lazy(async () => {
  const { YouTubePicker } = await loadYouTubePicker();
  return { default: YouTubePicker };
});

const message = (e: unknown) =>
  e instanceof Error ? e.message : "Could not complete this action.";
function App({
  port,
  mode,
  Settings,
  initialScope,
  backToToolbar,
}: {
  port: WorkspacePort;
  mode: "popup" | "options" | "launcher";
  Settings: ComponentType<OptionsProps> | undefined;
  initialScope: "" | BookmarkScope | "chatgpt" | "history-search";
  backToToolbar: (() => void) | undefined;
}) {
  const [menu, setMenu] = useState<MenuTarget>();
  const [prefs, setPrefs] = useState<Preferences>({ ...preferenceDefaults });
  const [recent, setRecent] = useState<string[]>([]);
  const sources = searchSources(prefs.searchMode);
  const actions = sources.includes("Actions");
  const searchTabs = sources.includes("Open tabs");
  const searchBookmarks = sources.includes("Bookmarks");
  const [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [query, setQuery] = useState(""),
    [scope, setScope] = useState<string>(initialScope),
    [selected, setSelected] = useState(0);
  const [keys, setKeys] = useState<Record<string, string>>({}),
    [tabs, setTabs] = useState<Awaited<ReturnType<WorkspacePort["tabs"]>>>([]);
  const [bookmarks, setBookmarks] = useState<
    Awaited<ReturnType<WorkspacePort["bookmarks"]>>
  >([]);
  const [library, setLibrary] =
    useState<Awaited<ReturnType<typeof readBookmarkLibrary>>>();
  const [bookmarkLoading, setBookmarkLoading] = useState(false);
  const [showPlaylists, setShowPlaylists] = useState(false);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const bookmarkScope = isBookmarkScope(scope) ? scope : undefined;
  const bookmarksEnabled = !prefs.disabled.includes("Bookmarks");
  const groupsEnabled = !prefs.disabled.includes("Tabs");
  const groupScope =
    scope === "groups" || scope === "saved groups" ? scope : "";
  const nativeSearch = initialScope === "chatgpt";
  const dedicated = nativeSearch || initialScope === "history-search";
  const searchingChats = dedicated || (!scope && /^(?:gpt|ai)\s/i.test(query));
  const mixedGroups =
    groupsEnabled && !searchingChats && !scope && Boolean(query.trim());
  const savedMatches = useGroupPicker(
    mixedGroups && sources.includes("Saved groups") ? "saved groups" : "",
    query,
    port,
  );
  const groupPicker = useGroupPicker(
    groupsEnabled
      ? groupScope ||
          (mixedGroups && sources.includes("Open groups") ? "groups" : "")
      : "",
    query,
    port,
  );
  const [busy, setBusy] = useState(false);
  const [current, setCurrent] = useState<
    Awaited<ReturnType<WorkspacePort["currentTab"]>>
  >({
    id: undefined,
    windowId: undefined,
    url: "",
    incognito: false,
  });
  const [routines, setRoutines] = useState<
    Awaited<ReturnType<typeof paletteRoutines>>
  >([]);
  const showRoutines =
    actions &&
    !prefs.disabled.includes("Routines") &&
    !current.incognito &&
    mode !== "options" &&
    ready &&
    current.id !== undefined;
  useEffect(() => {
    if (!showRoutines) return;
    let subscribed = true;
    void paletteRoutines()
      .then((items) => {
        if (subscribed) setRoutines(items);
      })
      .catch(() => {});
    return () => {
      subscribed = false;
    };
  }, [showRoutines]);
  const chatFilters = {
    all: "All",
    pins: "Pinned",
    projects: "Projects",
    chats: "Chats",
    open: "Open",
    recent: "Last 7 days",
    archived: "Archive",
  };
  const [chatFilter, setChatFilter] = useState<keyof typeof chatFilters>("all");

  const chatQuery =
    ready && current.id !== undefined && !current.incognito && searchingChats
      ? dedicated
        ? "gpt " + query
        : query
      : undefined;
  const chatgpt = !!chatQuery && /^gpt\s/i.test(chatQuery);
  const [chatHits, setChatHits] = useState<{
    q: string;
    group: keyof typeof chatFilters;
    items: Awaited<ReturnType<WorkspacePort["chatLinks"]>>;
  }>();
  useEffect(() => {
    if (!chatQuery) return;
    let live = true;
    const timer = setTimeout(
      () => {
        void port
          .chatLinks(
            chatQuery.replace(/^(?:gpt|ai)\s/i, ""),
            chatFilter,
            chatgpt,
          )
          .then((items) => {
            if (live) setChatHits({ q: chatQuery, group: chatFilter, items });
          })
          .catch(fail);
      },
      dedicated && query === "" ? 0 : 80,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [chatQuery, chatFilter, chatgpt, dedicated, query, port]);
  const historyQuery =
    ready &&
    !scope &&
    !chatQuery &&
    !current.incognito &&
    sources.includes("History")
      ? query.trim()
      : "";
  const [historyResults, setHistoryResults] = useState<{
    query: string;
    items: Awaited<ReturnType<WorkspacePort["history"]>>;
  }>();
  useEffect(() => {
    if (!historyQuery) return;
    let active = true;
    const timer = setTimeout(() => {
      void port
        .history(historyQuery)
        .then((items) => {
          if (active) setHistoryResults({ query: historyQuery, items });
        })
        .catch((e: unknown) => {
          if (active) fail(e);
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [port, historyQuery]);
  const playlistSource =
    bookmarkScope === "folders" &&
    current.id !== undefined &&
    !current.incognito &&
    youtubeVideoId(current.url)
      ? { id: current.id, url: current.url }
      : undefined;
  const playlistView = !!playlistSource && showPlaylists && bookmarksEnabled;
  useEffect(() => {
    if (mode !== "popup" && mode !== "launcher") return;
    let active = true;
    void port
      .currentTab()
      .then((tab) => {
        if (active) setCurrent(tab);
      })
      .catch(fail);
    return () => {
      active = false;
    };
  }, [mode, port, bookmarkScope]);
  const palette = mode !== "options";
  const input = useRef<HTMLInputElement>(null),
    connection = useRef<MessagePort | null>(null);
  const close = () => {
    if (mode === "launcher") connection.current?.postMessage("close");
    else window.close();
  };
  const fail = (e: unknown) => {
    setError(message(e));
  };
  useEffect(() => {
    let alive = true;
    const recentSnapshot =
      mode === "options"
        ? Promise.resolve([])
        : port.recentCommands().catch(() => []);
    const refresh = () => {
      void Promise.all([port.readPreferences(), recentSnapshot])
        .then(([p, commands]) => {
          if (alive) setRecent(commands);
          if (alive) {
            setPrefs(p);
            setReady(true);
          }
        })
        .catch(fail);
    };
    refresh();
    const unwatch = port.watchPreferences(refresh);
    void port
      .commands()
      .then((c) => {
        setKeys(
          Object.fromEntries(c.map((x) => [x.name ?? "", x.shortcut ?? ""])),
        );
      })
      .catch(fail);
    void port
      .error()
      .then((e) => {
        if (e) setError(`${e.command}: ${commandErrorMessage(e.code)}`);
      })
      .catch(fail);
    const focus = () => {
      void port
        .commands()
        .then((c) => {
          setKeys(
            Object.fromEntries(c.map((x) => [x.name ?? "", x.shortcut ?? ""])),
          );
        })
        .catch(fail);
    };
    window.addEventListener("focus", focus);
    return () => {
      alive = false;
      unwatch();
      window.removeEventListener("focus", focus);
    };
  }, [port]);
  useEffect(() => {
    const focusSearch = () => {
      if (document.activeElement === document.body) input.current?.focus();
    };
    const listener = (e: MessageEvent<unknown>) => {
      if (
        e.source === window.parent &&
        e.data === "mods.launcher.connect" &&
        e.ports[0] &&
        !connection.current
      ) {
        const channel = e.ports[0];
        connection.current = channel;
        channel.onmessage = (event) => {
          if (event.data === "focus") focusSearch();
        };
        channel.postMessage("connected");
      }
    };
    if (mode === "launcher") {
      window.addEventListener("message", listener);
      window.addEventListener("focus", focusSearch);
      window.parent.postMessage("mods.launcher.ready", "*");
    }
    return () => {
      window.removeEventListener("message", listener);
      window.removeEventListener("focus", focusSearch);
      connection.current?.close();
    };
  }, [mode]);
  useEffect(() => {
    if (ready && palette) input.current?.focus();
  }, [ready, palette]);
  useEffect(() => {
    let alive = true;
    if ((!scope && !searchingChats && searchTabs && query) || scope === "tabs")
      void port
        .tabs()
        .then((t) => {
          if (alive) setTabs(t);
        })
        .catch(fail);
    return () => {
      alive = false;
    };
  }, [port, searchTabs, searchingChats, scope, Boolean(query)]);
  useEffect(() => {
    let alive = true;
    if (
      !bookmarksEnabled ||
      scope ||
      searchingChats ||
      !searchBookmarks ||
      !query
    )
      return;
    const timer = setTimeout(() => {
      void port
        .bookmarks(query)
        .then((items) => {
          if (alive) setBookmarks(items);
        })
        .catch(fail);
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [port, searchBookmarks, query, scope, searchingChats, bookmarksEnabled]);

  useEffect(() => {
    let active = true;
    let revision = 0;
    setLibrary(undefined);
    if (!ready || !bookmarksEnabled || !bookmarkScope) return;
    setBookmarkLoading(true);
    const refresh = () => {
      const requested = ++revision;
      void readBookmarkLibrary()
        .then((data) => {
          if (active && revision === requested) {
            setLibrary(data);
            setBookmarkLoading(false);
          }
        })
        .catch((error: unknown) => {
          if (active && revision === requested) {
            setBookmarkLoading(false);
            fail(error);
          }
        });
    };
    refresh();
    const detach = watchBookmarkLibrary(refresh);
    return () => {
      active = false;
      detach();
    };
  }, [bookmarkScope, libraryRevision, bookmarksEnabled, ready]);

  const rankedBookmarks = useMemo(
    () =>
      bookmarkScope && library
        ? rankBookmarks(
            library.items,
            bookmarkScope,
            query,
            prefs.bookmarkSearchUrls,
            library.usage,
          )
        : [],
    [bookmarkScope, library, query, prefs.bookmarkSearchUrls],
  );

  function switchBookmarkScope(next: BookmarkScope) {
    setShowPlaylists(false);
    setScope(next);
    setQuery("");
    input.current?.focus();
  }

  async function allowBookmarks() {
    if (!(await port.requestBookmarks()))
      throw Error("Bookmark access declined.");
    setLibraryRevision((previous) => previous + 1);
  }
  useEffect(() => {
    setSelected(0);
  }, [query, scope]);
  useEffect(() => {
    document
      .getElementById(`result-${selected}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  async function save<K extends keyof Preferences>(
    key: K,
    value: Preferences[K],
  ) {
    setError("");
    setNotice("Saving…");
    try {
      await port.savePreference(key, value);
      setPrefs((p) => ({ ...p, [key]: value }));
      setNotice("Saved.");
    } catch (e) {
      fail(e);
      setNotice("Not saved. Try again.");
    }
  }
  const destination = (modifier?: BookmarkPlacement) =>
    modifier ??
    (prefs.paletteDestination === "legacy"
      ? undefined
      : prefs.paletteDestination);
  function source() {
    if (current.id === undefined) throw Error("No active tab is available.");
    return { id: current.id, url: current.url };
  }
  async function openOptions(target: string, placement?: BookmarkPlacement) {
    if (placement)
      return port.openPage(source(), { settings: target }, placement);
    await port.openOptions(encodeURIComponent(target), current.id);
    close();
  }
  const allActions: Result[] = Object.entries(commands).map(([id, c]) => ({
    id,
    label: shortCommandLabel({ name: id, description: c.description }),
    icon: commandIcons[id as CommandId],
    description: c.description,
    group: actionSection(id),
    setting: id.startsWith("chat-history-")
      ? "AI Chat History"
      : id === "repair-site-style"
        ? "Dark mode"
        : id === "open-assistant" || id === "toggle-side-panel"
          ? "AI Assistant"
          : id === "page-scripts"
            ? "Page rules"
            : featureRoutes[actionSection(id)][1],
    key: keys[id] ?? "",
    stay: [
      "pin-tab",
      "toggle-collapse-groups",
      "save-bookmark",
      "open-bookmark",
    ].includes(id),
    run: async (placement?: BookmarkPlacement) => {
      if (id === "open-bookmark" || id === "save-bookmark") {
        switchBookmarkScope(id === "save-bookmark" ? "folders" : "bookmarks");
        return;
      }
      const target = destination(placement);
      await port.run(
        id,
        current.windowId,
        target &&
          [
            "open-mods-settings",
            "open-chrome-settings",
            "sort-tabs",
            "go-home",
            "open-performance",
          ].includes(id)
          ? { placement: target, tabId: source().id }
          : undefined,
      );
    },
  }));
  const enabled = allActions.filter(
    (r) =>
      r.id !== "open-palette" &&
      !r.id.startsWith("routine-") &&
      !prefs.disabled.includes(r.group),
  );
  const byOrder = (a: Result, b: Result) => {
    const rank = (id: string) => {
      if (prefs.paletteSort === "recent" && !current.incognito) {
        const index = recent.indexOf(id);
        if (index >= 0) return index - 1000;
      }
      const i = prefs.order.indexOf(id);
      return i < 0 ? 10000 : i;
    };
    return rank(a.id) - rank(b.id) || a.label.localeCompare(b.label);
  };
  let results: Result[] = (actions ? enabled : [])
    .filter((r) => !prefs.hidden.includes(r.id))
    .sort(byOrder);
  if (scope === "tabs") results = [];
  if (bookmarkScope) results = [];
  if (groupScope) results = groupsEnabled ? groupPicker.results : [];
  if (!scope && actions && groupsEnabled)
    results.push({
      id: "find-tab-groups",
      label: "Find tab groups",
      icon: "tab-groups",
      description: "Search and open a Chrome tab group",
      group: "Tabs",
      stay: true,
      run: () => {
        setScope("groups");
        setQuery("");
        input.current?.focus();
        return Promise.resolve();
      },
    });
  if (!scope && actions && groupsEnabled)
    results.push({
      id: "saved-tab-groups",
      label: "Saved tab groups",
      icon: "tab-groups",
      description:
        "Reopen and manage copies of tab groups saved on this device",
      group: "Tabs",
      stay: true,
      run: () => {
        setScope("saved groups");
        setQuery("");
        input.current?.focus();
        return Promise.resolve();
      },
    });
  const host =
    current.id !== undefined &&
    !current.incognito &&
    httpUrl(current.url)?.hostname;
  if (!scope && actions && host && !host.includes("*") && query.trim()) {
    for (const action of Object.keys(siteActions) as SiteAction[]) {
      const [label, page, keywords] = siteActions[action];
      if (prefs.disabled.includes(siteGroup(action))) continue;
      results.push({
        id: "site-" + action,
        label,
        description:
          "current site rule " +
          keywords +
          (action.startsWith("dark-") ? " darkreader" : "") +
          (label.startsWith("Exclude")
            ? " exclusion exceptions"
            : label.startsWith("Include")
              ? " inclusion allowlist"
              : ""),
        icon: settingsPage(page).icon,
        group: "Site rules",
        setting: page,
        detail: host + " · " + page,
        run: () => port.siteAction({ ...source(), action }),
      });
    }
    results.push({
      id: "site-rules",
      label: "Manage rules for this site",
      description: "current website exceptions exclusions inclusions",
      icon: settingsPage("Rules").icon,
      group: "Site rules",
      detail: host,
      run: () => openOptions("Rules|this-site"),
    });
    for (const s of settings) {
      if (!s.control.startsWith("create-rule-")) continue;
      const control =
        s.control === "create-rule-link"
          ? "new-link-rule"
          : "site-" + s.control;
      results.push({
        id: "site-" + s.control,
        label:
          s.control === "create-rule-block-site"
            ? "Block this site"
            : s.control === "create-rule-pin"
              ? "Pin tabs from this site"
              : s.label + " on this site",
        description: "current site new rule " + s.page,
        icon: settingsPage(s.page).icon,
        group: "Site rules",
        setting: s.page,
        detail: host + " · Review in " + s.page,
        run: () => openOptions(s.page + "|" + control),
      });
    }
  }
  if (!scope && showRoutines) {
    results.push(
      ...routines.map<Result>((routine) => ({
        id: "run-routine-" + routine.id,
        label: routine.name,
        description: "run local routine",
        icon: "routines",
        group: "Routines",
        detail: routine.setup ? "Setup needed · Open Routines" : "Run routine",
        run: () =>
          routine.setup
            ? openOptions("Routines|pick-" + routine.id)
            : requestRoutine("run", routine.id),
      })),
    );
  }
  if (!scope && sources.includes("Settings"))
    results.push(
      ...settings.map((s) => ({
        id: `setting-${s.page}-${s.control}`,
        label: s.label,
        searchEntry: s,
        icon: settingsPage(s.page).icon,
        detail: `Options → ${s.page}`,
        group: "Settings",
        run: (placement?: BookmarkPlacement) =>
          openOptions(s.page + "|" + s.control, destination(placement)),
      })),
    );
  if (!scope && actions)
    results.push({
      id: "find-tabs",
      label: "Find tab",
      icon: "find-tab",
      group: "Search",
      stay: true,
      run: () => {
        setScope("tabs");
        setQuery("");
        input.current?.focus();
        return Promise.resolve();
      },
    });
  if (scope === "tabs" || (!scope && searchTabs && query))
    results.push(
      ...tabs.map<Result>((t) => ({
        id: `tab-${t.id}`,
        label: t.title,
        icon: "find-tab",
        group: "Tabs search",
        run: () => port.focus(t.id),
      })),
    );
  if (!scope && bookmarksEnabled && searchBookmarks && query)
    results.push(
      ...bookmarks.map<Result>((b) => ({
        id: `bookmark-${b.id}`,
        bookmark: { id: b.id, folder: false },
        label: b.title,
        icon: "quick-bookmark",
        group: "Bookmarks",
        run: (placement) =>
          port.bookmark({
            source: source(),
            bookmarkId: b.id,
            placement: destination(placement) ?? "end",
          }),
      })),
    );
  if (historyQuery && historyResults?.query === historyQuery)
    results.push(
      ...historyResults.items.map<Result>((item) => ({
        id: "history-" + item.id,
        label: item.title,
        icon: "assignment-history",
        detail: "History · " + item.detail,
        group: "History",
        run: (placement) =>
          port.openPage(
            source(),
            { url: item.url },
            destination(placement) ?? "end",
          ),
      })),
    );
  if (mixedGroups) {
    if (sources.includes("Open groups"))
      results.push(
        ...groupPicker.results.filter((r) => r.id.startsWith("jump-group-")),
      );
    if (sources.includes("Saved groups"))
      results.push(
        ...savedMatches.results.filter((r) =>
          r.id.startsWith("restore-group-"),
        ),
      );
  }
  if (bookmarkScope && bookmarksEnabled)
    results = rankedBookmarks.map((item) => ({
      id: `quick-bookmark-${item.id}`,
      bookmark: { id: item.id, folder: bookmarkScope === "folders" },
      label: item.title,
      icon: "quick-bookmark",
      detail: item.path,
      group: "Bookmarks",
      run: async (placement) => {
        if (current.id === undefined)
          throw Error("No active tab is available.");
        await port.bookmark({
          source: { id: current.id, url: current.url },
          bookmarkId: item.id,
          placement:
            bookmarkScope === "folders"
              ? "save"
              : (destination(placement) ?? "current"),
        });
      },
    }));
  if (actions && prefs.includeDisabled && !scope && query)
    results.push(
      ...allActions
        .filter((r) => prefs.disabled.includes(r.group))
        .map((r) => ({
          ...r,
          label: `Enable ${r.group} to use: ${r.label}`,
          group: "Disabled",
          run: (placement?: BookmarkPlacement) =>
            openOptions(
              r.setting ?? defaultOptionsPage,
              destination(placement),
            ),
        })),
    );
  if (
    !scope &&
    (prefs.paletteSort === "ascending" || prefs.paletteSort === "descending")
  ) {
    const direction = prefs.paletteSort === "ascending" ? 1 : -1;
    results.sort((a, b) => direction * a.label.localeCompare(b.label));
  }
  const aliases: Record<string, string> = {
    "repair-site-style":
      "maintain fix custom site styles css amazon gmail dark reader assistant",
    "open-assistant": "chat ask agent openai tools sidebar side panel",
    "toggle-side-panel": "assistant sidebar open close",
    "oryx-macro": "ZSA Voyager keyboard sequence spacing delay steps",
    "page-images": "gallery photos pictures copy images thumbnails clipboard",
    "copy-screenshot": "screenshot capture image clipboard with url",
    "copy-screenshot-plain": "screenshot capture image clipboard plain no url",
    "copy-url": "link address clipboard",
    "page-scripts":
      "inspect inline external javascript block explain scripts fingerprint",
    "pause-all-tabs": "audio video sound media",
    "open-bookmark": "find bookmark quick bookmark",
    "find-tab-groups": "open save snapshot tab group",
    "saved-tab-groups": "restore snapshot reopen saved tab group",
    "save-bookmark": "add bookmark folder quick bookmark",
  };
  const search = query.toLocaleLowerCase().trim();
  if (search && !searchingChats && !bookmarkScope && !groupScope) {
    const terms = search.split(/\s+/);
    const matches: [Result[], Result[], Result[], Result[]] = [[], [], [], []];
    const matchingEntries = new Set(searchSettings(search));
    for (const result of results) {
      const label = result.label.toLocaleLowerCase();
      if (label === search) matches[0].push(result);
      else if (label.startsWith(search)) matches[1].push(result);
      else if (terms.every((term) => label.includes(term)))
        matches[2].push(result);
      else {
        const text =
          `${label} ${result.description ?? ""} ${result.detail ?? ""} ${result.id} ${workflow(result)} ${aliases[result.id] ?? ""}`.toLocaleLowerCase();
        if (
          (result.searchEntry && matchingEntries.has(result.searchEntry)) ||
          terms.every((term) => text.includes(term))
        )
          matches[3].push(result);
      }
    }
    const weight = (r: Result) =>
      prefs.paletteWeights[
        r.id.startsWith("setting-")
          ? "Settings"
          : r.group === "Tabs search"
            ? "Open tabs"
            : r.id.startsWith("bookmark-")
              ? "Bookmarks"
              : r.id.startsWith("history-")
                ? "History"
                : r.id.startsWith("jump-group-")
                  ? "Open groups"
                  : r.id.startsWith("restore-group-")
                    ? "Saved groups"
                    : "Actions"
      ] ?? 5;
    results = matches
      .flatMap((bucket, i) =>
        bucket.map((result) => ({ result, score: (4 - i) * weight(result) })),
      )
      .sort((a, b) => b.score - a.score)
      .map((row) => row.result);
  }
  if (searchingChats)
    results =
      chatHits && chatHits.q === chatQuery && chatHits.group === chatFilter
        ? chatHits.items.map<Result>((item) => ({
            id: "chat-link-" + item.id,
            label: item.title,
            icon: "chatgpt-history",
            detail: "AI Chat History · " + (item.detail || item.url),
            group: "AI Chat History",
            run: (where) => port.openChat(source(), item, where),
            newWindow: () => port.openChat(source(), item, "window"),
          }))
        : [];
  results = results.slice(0, 100);
  async function activate(
    r: Result,
    placement?: BookmarkPlacement,
    shift = false,
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (shift && !placement && r.newWindow) await r.newWindow();
      else await r.run(placement);
      if (!r.stay) close();
      else setSelected(0);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  function moveSelection(offset: number) {
    setSelected((index) =>
      results.length ? (index + offset + results.length) % results.length : 0,
    );
  }
  function goBack() {
    if (playlistView) {
      switchBookmarkScope("folders");
    } else if (backToToolbar && (!scope || initialScope)) {
      backToToolbar();
    } else if (scope) {
      setScope("");
      setQuery("");
      input.current?.focus();
    } else close();
  }
  const searchPlaceholder = dedicated
    ? "Search ChatGPT titles, notes and folders…"
    : playlistView
      ? "Search YouTube playlists…"
      : scope
        ? `Search ${scope}…`
        : "Search " + sources.join(", ").toLowerCase() + "…";
  useHotkeys(
    [
      {
        hotkey: "ArrowDown",
        callback: () => {
          moveSelection(1);
        },
      },
      {
        hotkey: "ArrowUp",
        callback: () => {
          moveSelection(-1);
        },
      },
    ],
    {
      target: input,
      enabled: ready && mode !== "options",
      ignoreInputs: false,
    },
  );
  return (
    <div
      onKeyDown={(event) => {
        if (
          mode === "options" ||
          menu ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing
        )
          return;
        const key = event.key.toLowerCase();
        if (key === "escape") {
          event.preventDefault();
          event.stopPropagation();
          if (initialScope) close();
          else if (query && !bookmarkScope) setQuery("");
          else goBack();
        } else if (
          !playlistView &&
          // Chrome may handle Ctrl+N before the launcher receives keydown.
          event.ctrlKey !== event.altKey &&
          !event.metaKey &&
          !event.shiftKey &&
          (key === "n" || key === "p")
        ) {
          event.preventDefault();
          event.stopPropagation();
          moveSelection(key === "n" ? 1 : -1);
        } else if (
          event.shiftKey &&
          event.key === "F10" &&
          results[selected]?.bookmark
        ) {
          event.preventDefault();
          document.getElementById("more-" + String(selected))?.click();
        }
      }}
      className={`workspace ${mode === "options" ? "options-workspace" : "palette-workspace"}`}
    >
      {error && (
        <div role="alert" className="error">
          {error}
          <button
            onClick={() => {
              setError("");
            }}
            aria-label="Dismiss error"
          >
            ×
          </button>
        </div>
      )}
      {!ready ? (
        <p role="status">Loading your setup…</p>
      ) : mode === "options" && Settings ? (
        <Settings
          port={port}
          prefs={prefs}
          save={save}
          fail={fail}
          notice={notice}
          setNotice={setNotice}
          actions={allActions}
        />
      ) : (
        <>
          <header className="workspace-toolbar">
            {(playlistView || (scope && !initialScope) || backToToolbar) && (
              <button
                className="workspace-icon-button palette-nav"
                aria-label="Back"
                title="Back"
                onClick={goBack}
              >
                <ArrowLeft aria-hidden="true" />
              </button>
            )}
            <Input
              ref={input}
              id="search"
              type="search"
              role={playlistView ? "searchbox" : "combobox"}
              aria-label={
                playlistView
                  ? "Search YouTube playlists"
                  : dedicated
                    ? "Search ChatGPT history"
                    : scope
                      ? `Search ${scope}`
                      : "Search Browser Mods"
              }
              aria-expanded={playlistView ? undefined : results.length > 0}
              aria-keyshortcuts={
                playlistView
                  ? undefined
                  : "ArrowDown ArrowUp Alt+n Alt+p Control+n Control+p"
              }
              aria-controls={playlistView ? undefined : "results"}
              aria-activedescendant={
                !playlistView && results[selected]
                  ? `result-${selected}`
                  : undefined
              }
              placeholder={searchPlaceholder}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
              onKeyDown={(event) => {
                if (
                  playlistView ||
                  event.key !== "Enter" ||
                  event.nativeEvent.isComposing
                )
                  return;
                const result = results[selected];
                if (!result) return;
                event.preventDefault();
                void activate(
                  result,
                  event.ctrlKey || event.metaKey
                    ? event.shiftKey
                      ? "end"
                      : "near"
                    : undefined,
                  event.shiftKey,
                );
              }}
            />
            {mode === "launcher" && (
              <button
                type="button"
                onClick={close}
                className="workspace-icon-button palette-nav"
                title="Close"
                aria-label="Close command palette"
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
            {mode === "popup" && (
              <SettingsButtons
                openOptions={() => {
                  const page = bookmarkScope ? featureRoutes.Bookmarks[1] : "";
                  void openOptions(page).catch(fail);
                }}
                openChromeDetails={() => {
                  void port
                    .openChromeDetails(current.id)
                    .then(close)
                    .catch(fail);
                }}
              />
            )}
          </header>
          {(chatQuery || dedicated) && (
            <div
              className="chat-quick-filters"
              role="group"
              aria-label="Filter chat history"
            >
              {(Object.keys(chatFilters) as (keyof typeof chatFilters)[]).map(
                (key) => (
                  <button
                    key={key}
                    aria-pressed={chatFilter === key}
                    onClick={() => {
                      setChatFilter(key);
                      setSelected(0);
                      input.current?.focus();
                    }}
                  >
                    {chatFilters[key]}
                  </button>
                ),
              )}
              {nativeSearch && (
                <button
                  className="native-search"
                  title="Open ChatGPT’s built-in search"
                  onClick={() => {
                    connection.current?.postMessage("chatgpt-search");
                  }}
                >
                  <Search aria-hidden="true" size={14} /> ChatGPT search
                </button>
              )}
            </div>
          )}
          {bookmarkScope && bookmarksEnabled && (
            <div className="bookmark-picker-controls">
              <button
                aria-pressed={bookmarkScope === "folders" && !playlistView}
                onClick={() => {
                  switchBookmarkScope("folders");
                }}
              >
                Save
              </button>
              <button
                aria-pressed={bookmarkScope === "bookmarks"}
                onClick={() => {
                  switchBookmarkScope("bookmarks");
                }}
              >
                Open
              </button>
              {playlistSource && (
                <button
                  aria-pressed={playlistView}
                  onClick={() => {
                    setShowPlaylists(true);
                    setQuery("");
                    input.current?.focus();
                  }}
                >
                  YouTube playlists
                </button>
              )}
              {!playlistView && !library && !bookmarkLoading && (
                <button onClick={() => void allowBookmarks().catch(fail)}>
                  Allow bookmarks access
                </button>
              )}
            </div>
          )}
          <main className="palette-layout">
            {playlistView ? (
              <Suspense fallback={<p role="status">Loading playlists…</p>}>
                <YouTubePicker
                  key={playlistSource.url}
                  source={playlistSource}
                  query={query}
                />
              </Suspense>
            ) : (
              <div className="action-pane">
                {groupScope && groupPicker.status && (
                  <p className="muted" role="status">
                    {groupPicker.status}
                  </p>
                )}
                <div id="results" role="listbox" aria-label="Available actions">
                  {results.map((r, index) => (
                    <div
                      key={r.id}
                      className="palette-row"
                      onContextMenu={(event) => {
                        if (!r.bookmark) return;
                        event.preventDefault();
                        document
                          .getElementById("more-" + String(index))
                          ?.click();
                      }}
                    >
                      <button
                        id={`result-${index}`}
                        role="option"
                        aria-selected={selected === index}
                        disabled={busy}
                        className={`shortcut-item result ${selected === index ? "selected" : ""}`}
                        onClick={(event) => {
                          void activate(
                            r,
                            event.ctrlKey || event.metaKey
                              ? event.shiftKey
                                ? "end"
                                : "near"
                              : undefined,
                            event.shiftKey,
                          );
                        }}
                      >
                        <span className="mod-label">
                          <ModIcon name={r.icon} lazy />
                          <span>
                            {r.label}
                            {r.detail && <small>{r.detail}</small>}
                          </span>
                        </span>
                        {r.key && <kbd>{r.key}</kbd>}
                      </button>
                      {r.bookmark && (
                        <button
                          className="workspace-icon-button bookmark-more"
                          id={"more-" + String(index)}
                          aria-label={"More actions for " + r.label}
                          aria-haspopup="menu"
                          aria-expanded={menu?.result.id === r.id}
                          disabled={busy}
                          onClick={(event) => {
                            setSelected(index);
                            setMenu({ anchor: event.currentTarget, result: r });
                          }}
                        >
                          <Ellipsis aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                {menu && (
                  <BookmarkMenu
                    target={menu}
                    dismiss={() => {
                      setMenu(undefined);
                      input.current?.focus({ preventScroll: true });
                    }}
                    choose={(placement) => {
                      const bookmark = menu.result.bookmark;
                      setMenu(undefined);
                      if (bookmark)
                        void activate({
                          ...menu.result,
                          run: () =>
                            port.bookmark({
                              source: source(),
                              bookmarkId: bookmark.id,
                              placement,
                            }),
                        });
                    }}
                  />
                )}
                {!results.length && (
                  <p className="muted" role="status">
                    {searchingChats
                      ? current.incognito
                        ? "AI Chat History is unavailable in incognito."
                        : !chatQuery ||
                            !chatHits ||
                            chatHits.q !== chatQuery ||
                            chatHits.group !== chatFilter
                          ? "Searching AI Chat History…"
                          : nativeSearch
                            ? "No matching saved chats. Try ChatGPT search to search conversations on the site."
                            : "No matches in AI Chat History."
                      : groupScope
                        ? groupsEnabled
                          ? groupPicker.empty
                          : "Enable Tabs & windows to use tab groups."
                        : bookmarkScope
                          ? !bookmarksEnabled
                            ? "Quick Bookmark is disabled."
                            : bookmarkLoading
                              ? "Loading bookmarks…"
                              : library
                                ? "No matches."
                                : "Allow bookmarks access to use this picker."
                          : scope === "tabs"
                            ? "No matching tabs."
                            : "No matches. Try a shorter search."}
                  </p>
                )}
                {bookmarkScope === "bookmarks" && results.length > 0 && (
                  <p className="muted bookmark-key-hint">
                    Enter opens{" "}
                    {destination() === "near"
                      ? "nearby"
                      : destination() === "end"
                        ? "at the end"
                        : "here"}{" "}
                    · Ctrl/⌘+Enter opens nearby · Ctrl/⌘+Shift+Enter opens at
                    the end
                  </p>
                )}
              </div>
            )}
          </main>
        </>
      )}
    </div>
  );
}

export function mountWorkspace({
  mode,
  Settings,
  initialScope = "",
  backToToolbar,
}: {
  mode: "popup" | "options" | "launcher";
  Settings?: ComponentType<OptionsProps>;
  initialScope?: "" | BookmarkScope | "chatgpt" | "history-search";
  backToToolbar?: () => void;
}) {
  const port = workspaceBrowser();
  const container = document.getElementById("app");
  if (!container) throw Error("Missing app container");
  document.body.classList.add(mode === "popup" ? "toolbar-palette" : mode);
  const root = createRoot(container);
  root.render(
    <App
      port={port}
      mode={mode}
      Settings={Settings}
      initialScope={initialScope}
      backToToolbar={backToToolbar}
    />,
  );
  const dispose = () => {
    window.removeEventListener("pagehide", dispose);
    root.unmount();
  };
  window.addEventListener("pagehide", dispose, { once: true });
  return dispose;
}
