import { OverlaySettings } from "./overlays";
import { SortTabs } from "../../sort-tabs/public-options";
import { ReorderList } from "./reorder-list";
import { PlaybackSpeedSettings } from "../../playback-speed/public-options";
import { watchConfigured } from "../adapters/recents";
import { ArrowLeft, ChevronDown, Search } from "lucide-react";
import {
  LibraryNavigation,
  Library,
  FavoriteButton,
  recentlyUsed,
} from "./library";
import { isAssignableCommand } from "../../../core/actions/catalog";
import { TabSettingsPanel } from "../../tabs/public-ui";
import { MiddleClickSearchSettings } from "../../middle-click-search/public-options";
import { DomainWarningSettings } from "../../domain-warning/public-options";
import {
  ProfileEditorNotice,
  ProfilesSettings,
  useEditingProfile,
} from "../../settings-profiles/public-options";
import { Logs } from "./logs";
import { PopupItems } from "./popup-items";
import { WorkspaceBrand } from "./workspace-brand";
import { PERFORMANCE_PAGE } from "../../../contracts/performance";
import type { OptionsSourceTab } from "../../../contracts/options-source";
import { Input } from "../../../ui/input";
import { ModIcon } from "../../../ui/mod-icon";
import { Checkbox } from "../../../ui/checkbox";
import { Select } from "../../../ui/select";
import { RdpSettings } from "../../rdp-download/public-ui";
import {
  FullPageSettings,
  ScreenshotLabelSettings,
} from "../../clipboard/public-ui";
import { ChatgptScreenshotOptions } from "../../chatgpt-screenshot/public-options";
export type OptionsProps = {
  port: WorkspacePort;
  prefs: Preferences;
  save: <K extends keyof Preferences>(
    key: K,
    value: Preferences[K],
  ) => Promise<void>;
  fail: (e: unknown) => void;
  notice: string;
  setNotice: (s: string) => void;
  actions: Result[];
};
import { useEffect, useRef, useState } from "react";
import { SettingsPanel } from "./settings-panels";
import {
  parsePopupWidth,
  parsePreferences,
  paletteSources,
  searchSources,
  popupWidths,
  type Preferences,
} from "../domain/preferences";
import type { WorkspacePort } from "../adapters/browser";
import {
  defaultOptionsPage,
  featureRoutes,
  optionsRoute,
  optionsHash,
  isSettingsPage,
  currentSettingsName,
  searchSettings,
  settingsPage,
  type SettingsPage,
  workflow,
  workflows,
  type Result,
} from "./model";
const popupWidthLabels = {
  400: "Narrow",
  520: "Standard (default)",
  640: "Wide",
  800: "Extra wide",
};
const popupWidthChoices = popupWidths.map(
  (width) =>
    [String(width), `${popupWidthLabels[width]} · ${width} px`] as const,
);

const devicePages = new Set<SettingsPage>([
  "AI Assistant",
  "Keyboard shortcuts",
  "Assignment history",
  "New Tab",
  "Remote Send",
  "Page Markdown",
  "Extension manager",
  "Extension ZIP export",
  "Chrome theme",
  "Permissions",
  "Logs",
  "Virtual desktops",
]);

function previousQuery() {
  const state: unknown = history.state;
  return state &&
    typeof state === "object" &&
    "libraryQuery" in state &&
    typeof state.libraryQuery === "string"
    ? state.libraryQuery
    : "";
}

export function Options({
  port,
  prefs,
  save,
  fail,
  notice,
  setNotice,
  actions: allActions,
}: OptionsProps) {
  const editing = useEditingProfile();
  const [route, setRoute] = useState(() =>
    optionsRoute(
      location.hash ||
        optionsHash(port.lastOptionsPage() ?? defaultOptionsPage),
    ),
  );
  const { page, control } = route;
  const details = isSettingsPage(page) ? settingsPage(page) : undefined;
  const [historyGranted, setHistoryGranted] = useState(false);
  useEffect(() => {
    if (page === "Command palette")
      void port.hasHistory().then(setHistoryGranted);
  }, [port, page]);
  const [shortcutQuery, setShortcutQuery] = useState("");
  const [actionQuery, setActionQuery] = useState("");
  const [actionOrderSaving, setActionOrderSaving] = useState(false);
  const actionOrderWriting = useRef(false);
  const [compactNavigationOpen, setCompactNavigationOpen] = useState(false);
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);
  const [configured, setConfigured] = useState<SettingsPage[]>([]);
  const [used, setUsed] = useState<SettingsPage[]>([]);
  const recents = { "Recently configured": configured, "Recently used": used };
  useEffect(() => watchConfigured(setConfigured), []);
  useEffect(
    () =>
      port.watchUsage((entries) => {
        setUsed(recentlyUsed(entries));
      }),
    [port],
  );
  useEffect(() => {
    const node = header.current;
    if (!node) return;
    const resize = new ResizeObserver(() => {
      node.parentElement?.style.setProperty(
        "--settings-header-height",
        String(node.getBoundingClientRect().height) + "px",
      );
    });
    resize.observe(node, { box: "border-box" });
    return () => {
      resize.disconnect();
    };
  }, []);
  const [az, setAz] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLElement>(null);
  const [muting, setMuting] = useState(false);
  const pageNames = [...new Set(prefs.favorites.map(currentSettingsName))];
  const favorites = pageNames.filter(isSettingsPage);
  function toggleFavorite(child: SettingsPage) {
    void save(
      "favorites",
      favorites.includes(child)
        ? pageNames.filter((v) => v !== child)
        : [...pageNames, child],
    ).catch(fail);
  }
  const [sourceTab, setSourceTab] = useState<OptionsSourceTab>();
  const paletteShortcut = allActions.find(
    ({ id }) => id === "open-palette",
  )?.key;
  const [query, setSearchText] = useState("");
  const [resultIndex, setResultIndex] = useState(0);
  function setQuery(value: string) {
    setSearchText(value);
    setResultIndex(0);
  }
  const [splitAccess, setSplitAccess] = useState(false);
  const enabled = allActions.filter(
    (r) => r.id !== "open-palette" && !prefs.disabled.includes(r.group),
  );
  const byOrder = (a: Result, b: Result) => {
    const rank = (id: string) => {
      const i = prefs.order.indexOf(id);
      return i < 0 ? 10000 : i;
    };
    return rank(a.id) - rank(b.id) || a.label.localeCompare(b.label);
  };
  useEffect(() => {
    const readRoute = (event?: HashChangeEvent) => {
      const next = optionsRoute(
        location.hash ||
          optionsHash(port.lastOptionsPage() ?? defaultOptionsPage),
      );
      if (!location.hash)
        history.replaceState(history.state, "", optionsHash(next.page));
      if (
        event &&
        isSettingsPage(next.page) &&
        !history.state &&
        !isSettingsPage(optionsRoute(new URL(event.oldURL).hash).page)
      ) {
        history.replaceState({ fromLibrary: true }, "");
      }
      port.rememberOptionsPage(next.page);
      setRoute(next);
      setCompactNavigationOpen(false);
      setQuery(previousQuery());
      setNotice("");
    };
    function focusSearch(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        searchInput.current?.select();
        searchInput.current?.focus();
      }
    }
    window.addEventListener("keydown", focusSearch);
    window.addEventListener("hashchange", readRoute);
    readRoute();
    return () => {
      window.removeEventListener("hashchange", readRoute);
      window.removeEventListener("keydown", focusSearch);
    };
  }, [port, setNotice]);
  useEffect(() => {
    const main = content.current;
    if (!main || !control || query) return;
    function focusControl() {
      const target = document.getElementById(control);
      if (
        !target ||
        !main?.contains(target) ||
        target.matches(":disabled, [aria-disabled=true]")
      )
        return false;
      target.focus({ preventScroll: true });
      if (
        document.activeElement !== target &&
        !target.hasAttribute("tabindex")
      ) {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      target.scrollIntoView({ block: "nearest" });
      return true;
    }
    if (focusControl()) return;
    const stop = () => {
      observer.disconnect();
      clearTimeout(timeout);
      interaction.abort();
    };
    const observer = new MutationObserver(() => {
      if (focusControl()) stop();
    });
    const timeout = window.setTimeout(stop, 5000);
    const interaction = new AbortController();
    window.addEventListener("pointerdown", stop, {
      signal: interaction.signal,
    });
    window.addEventListener("keydown", stop, { signal: interaction.signal });
    observer.observe(main, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "aria-disabled"],
    });
    return stop;
  }, [page, control, query]);
  const previousPage = useRef(page);
  useEffect(() => {
    const changed = previousPage.current !== page;
    previousPage.current = page;
    if (!changed) return;
    if (query) {
      searchInput.current?.focus();
      return;
    }
    if (!control) {
      content.current?.querySelector("h2")?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }, [page, control, query]);
  const needsSource =
    control.startsWith("site-create-rule-") ||
    details?.source === true ||
    details?.source === control;
  useEffect(() => {
    if (!needsSource) {
      setSourceTab(undefined);
      return;
    }
    const params = new URLSearchParams(location.search);
    const id = Number(params.get("sourceTab"));
    if (!Number.isSafeInteger(id) || id <= 0) return;
    let active = true;
    void port
      .sourceTab(id, params.get("pageSource") ?? undefined)
      .then((tab) => {
        if (active) setSourceTab(tab);
      })
      .catch(fail);
    return () => {
      active = false;
    };
  }, [needsSource, port]);
  function navigate(target: SettingsPage, id = "") {
    if (query && !isSettingsPage(page))
      history.replaceState({ ...history.state, libraryQuery: query }, "");
    setQuery("");
    location.hash = optionsHash(target, id);
  }
  useEffect(() => {
    if (page !== "Screenshots") return;
    let active = true;
    void port
      .hasSplitScreenshotAccess()
      .then((granted) => {
        if (active) setSplitAccess(granted);
      })
      .catch(fail);
    return () => {
      active = false;
    };
  }, [page, port]);
  function toggleVisibility(id: string) {
    const key = "hidden";
    void save(
      key,
      prefs[key].includes(id)
        ? prefs[key].filter((x) => x !== id)
        : [...prefs[key], id],
    );
  }
  const select = (
    label: string,
    key: "placement" | "paletteSort" | "paletteDestination",
    choices: readonly (readonly [string, string])[],
    descriptionId?: string,
  ) => (
    <label className="field">
      {label}
      <Select
        aria-label={label}
        aria-describedby={descriptionId}
        id={key}
        value={prefs[key]}
        options={choices}
        onValueChange={(value) => {
          const p = parsePreferences({ [key]: value });
          void save(key, p[key]);
        }}
      />
    </label>
  );
  const feature = details?.feature;
  const matchingSettings = searchSettings(query);
  const selectedResult = matchingSettings[resultIndex];
  const activeId = selectedResult ? `setting-result-${resultIndex}` : undefined;
  useEffect(() => {
    if (activeId)
      document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId, query]);
  const actionSearch = actionQuery.trim().toLowerCase();
  const matchingActions =
    page === "Command palette"
      ? enabled
          .filter((action) =>
            `${action.label} ${workflow(action)} ${action.description ?? ""}`
              .toLowerCase()
              .includes(actionSearch),
          )
          .sort(byOrder)
      : [];

  return (
    <>
      <header ref={header} className="settings-header">
        <WorkspaceBrand />
        <div className="library-search">
          <Search size={16} aria-hidden="true" />
          <Input
            ref={searchInput}
            className="settings-search"
            type="search"
            aria-label="Search settings"
            placeholder="Find mods and settings…"
            aria-keyshortcuts="Control+k Meta+k ArrowUp ArrowDown Enter"
            aria-controls={query.trim() ? "settings-results" : undefined}
            aria-activedescendant={activeId}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (
                selectedResult &&
                (event.key === "ArrowDown" || event.key === "ArrowUp") &&
                !event.altKey &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey
              ) {
                event.preventDefault();
                const delta = event.key === "ArrowDown" ? 1 : -1;
                const count = matchingSettings.length;
                setResultIndex((index) => (index + delta + count) % count);
              } else if (event.key === "Enter" && selectedResult) {
                event.preventDefault();
                navigate(selectedResult.page, selectedResult.control);
              } else if (event.key === "Escape") {
                event.preventDefault();
                setQuery("");
                if (previousQuery())
                  history.replaceState(
                    { ...history.state, libraryQuery: "" },
                    "",
                  );
              }
            }}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (event.target.value.trim()) setCompactNavigationOpen(false);
            }}
          />
          {!query && <kbd aria-hidden="true">Ctrl K</kbd>}
        </div>
      </header>
      <div className="settings-layout">
        <button
          type="button"
          className="settings-nav-toggle"
          ref={navigationToggle}
          aria-controls="options-navigation"
          aria-expanded={compactNavigationOpen}
          onClick={() => {
            setCompactNavigationOpen((open) => !open);
          }}
        >
          Browse settings
          <ChevronDown aria-hidden="true" size={14} />
        </button>
        <nav
          id="options-navigation"
          onClick={(event) => {
            if ((event.target as Element).closest("a")) {
              setCompactNavigationOpen(false);
              setQuery("");
            }
          }}
          aria-label="Options sections"
          className="navigation"
          data-compact-open={compactNavigationOpen}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !compactNavigationOpen) return;
            setCompactNavigationOpen(false);
            navigationToggle.current?.focus();
          }}
        >
          <LibraryNavigation
            recents={recents}
            page={page}
            current={
              page === "Rules"
                ? page
                : isSettingsPage(page)
                  ? settingsPage(page).section
                  : page
            }
            favorites={favorites}
          />
        </nav>
        <main key={editing?.id} ref={content}>
          {query.trim() ? (
            <section id="settings-results" aria-label="Settings results">
              {matchingSettings.map((entry, index) => (
                <button
                  id={`setting-result-${index}`}
                  aria-current={index === resultIndex ? "true" : undefined}
                  className="feature-link"
                  key={`${entry.page}-${entry.control}`}
                  onClick={() => {
                    navigate(entry.page, entry.control);
                  }}
                >
                  <span className="mod-label">
                    <ModIcon name={settingsPage(entry.page).icon} lazy />
                    {entry.label}
                  </span>
                  <small>
                    {entry.label === entry.page
                      ? (settingsPage(entry.page).searchHint ?? entry.page)
                      : entry.page}
                  </small>
                </button>
              ))}
              {!matchingSettings.length && (
                <p className="muted" role="status">
                  No matching settings.
                </p>
              )}
            </section>
          ) : !isSettingsPage(page) ? (
            <Library
              recents={recents}
              page={page}
              favorites={favorites}
              toggleFavorite={toggleFavorite}
              az={az}
              setAz={setAz}
            />
          ) : (
            <>
              <div className="settings-page-title">
                <button
                  type="button"
                  className="workspace-icon-button palette-nav"
                  aria-label="Back"
                  title="Back"
                  onClick={() => {
                    const state: unknown = history.state;
                    if (
                      state &&
                      typeof state === "object" &&
                      "fromLibrary" in state &&
                      state.fromLibrary === true &&
                      history.length > 1
                    )
                      history.back();
                    else
                      location.hash = optionsHash(
                        page === "Rules"
                          ? "All mods"
                          : settingsPage(page).section,
                      );
                  }}
                >
                  <ArrowLeft aria-hidden="true" />
                </button>
                <h2 id={settingsPage(page).heading} tabIndex={-1}>
                  <span className="mod-label">
                    <ModIcon name={settingsPage(page).icon} size={24} />
                    {page}
                  </span>
                </h2>
                <FavoriteButton
                  page={page}
                  favorites={favorites}
                  toggleFavorite={toggleFavorite}
                />
              </div>
              {[
                "URL rules",
                "Page rules",
                "Link opening rules",
                "Pin rules",
                "Dark mode",
                "Playback Speed",
                "Tab Discarder",
              ].includes(page) && (
                <p className="settings-actions">
                  <a href={optionsHash("Rules", "filter-" + page)}>
                    Manage rules for {page}
                  </a>
                  <a href={optionsHash("Rules")}>All site rules</a>
                </p>
              )}
              {["Performance", "Tab Discarder", "URL rules"].includes(page) && (
                <p>
                  <a
                    href={
                      control === "auto-discard"
                        ? optionsHash("Tab Discarder")
                        : optionsHash("Tab Discarder", "auto-discard")
                    }
                  >
                    {control === "auto-discard"
                      ? "Manual Tab Discarder"
                      : "Auto Tab Discarder"}
                  </a>
                  {control === "auto-discard" && (
                    <>
                      {" "}
                      · <a href={PERFORMANCE_PAGE}>
                        Performance dashboard
                      </a> ·{" "}
                      <a href={optionsHash("Permissions")}>Permissions</a>
                    </>
                  )}
                </p>
              )}
              {page === "Profiles" ? (
                <ProfilesSettings />
              ) : (
                !devicePages.has(page) && (
                  <ProfileEditorNotice profile={editing} />
                )
              )}
              {page === "Toolbar popup" && (
                <>
                  <label className="field">
                    Popup width
                    <Select
                      id="popup-width"
                      aria-label="Popup width"
                      value={String(prefs.popupWidth)}
                      options={popupWidthChoices}
                      onValueChange={(value) =>
                        void save("popupWidth", parsePopupWidth(Number(value)))
                      }
                    />
                  </label>
                  <PopupItems
                    actions={allActions}
                    prefs={prefs}
                    save={(items, modes) => port.savePopupLayout(items, modes)}
                    fail={fail}
                  />
                </>
              )}
              {page === "Overlays" && <OverlaySettings />}
              {page === "Chrome theme" && (
                <>
                  <h3>Dovie’s Theme</h3>
                  <p>
                    GitHub Dark Default colors, a subtle pattern behind vertical
                    tabs, and a choice of New Tab pages.
                  </p>
                  <p>
                    Download and extract the ZIP. In Chrome Extensions, turn on
                    Developer mode, choose Load unpacked, and select the folder
                    containing <code>manifest.json</code>.
                  </p>
                  <div className="settings-actions chrome-theme-actions">
                    <a href="themes/dovies-theme.zip" download>
                      Download theme ZIP
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        void port.open("chrome://extensions/").catch(fail)
                      }
                    >
                      Open Chrome Extensions
                    </button>
                  </div>
                  <p className="muted">
                    To remove the theme, use Reset to default in Chrome’s
                    Appearance settings.
                  </p>
                </>
              )}
              {page === "Command palette" && (
                <>
                  <div className="settings-actions">
                    <button
                      id="launch-palette"
                      onClick={() => void port.run("open-palette").catch(fail)}
                    >
                      Open command palette
                    </button>
                    <button onClick={() => void port.editKeys().catch(fail)}>
                      {paletteShortcut
                        ? "Change shortcut"
                        : "Set keyboard shortcut"}
                    </button>
                  </div>
                  {paletteShortcut && (
                    <p>
                      Keyboard shortcut <kbd>{paletteShortcut}</kbd>
                    </p>
                  )}
                  {select("Command palette location", "placement", [
                    ["toolbar", "Toolbar popup"],
                    ["centered", "Centered page launcher"],
                  ])}
                  {select(
                    "Open page results in",
                    "paletteDestination",
                    [
                      ["current", "Current tab"],
                      ["near", "Next tab in this group"],
                      ["end", "End of window"],
                      ["legacy", "Use each action’s original behavior"],
                    ],
                    "palette-destination-help",
                  )}
                  <p className="muted" id="palette-destination-help">
                    Ctrl/⌘ + Enter or click opens beside this tab. Add Shift for
                    the end of the window. Tab switching, group actions and
                    tools that inspect the source keep their own behavior.
                  </p>
                  <fieldset id="searchMode" tabIndex={-1}>
                    <legend>Palette search</legend>
                    {paletteSources.map((source) => {
                      const selected = searchSources(prefs.searchMode);
                      const checked = selected.includes(source);
                      return (
                        <div
                          key={source}
                          style={{
                            display: "grid",
                            gridTemplateColumns: "1fr minmax(7em, 30%)",
                            alignItems: "center",
                            gap: "1em",
                          }}
                        >
                          <label className="check">
                            <Checkbox
                              checked={checked}
                              disabled={checked && selected.length === 1}
                              onCheckedChange={(v) =>
                                void save(
                                  "searchMode",
                                  paletteSources.filter((s) =>
                                    s === source
                                      ? v === true
                                      : selected.includes(s),
                                  ),
                                )
                              }
                            />
                            {source}
                          </label>
                          <Select
                            aria-label={source + " weight"}
                            value={String(prefs.paletteWeights[source] ?? 5)}
                            options={Array.from(
                              { length: 10 },
                              (_, i) =>
                                [
                                  String(i + 1),
                                  "Weight " + String(i + 1),
                                ] as const,
                            )}
                            onValueChange={(v) =>
                              void save("paletteWeights", {
                                ...prefs.paletteWeights,
                                [source]: Number(v),
                              })
                            }
                          />
                        </div>
                      );
                    })}
                    <p className="muted">
                      Higher weights boost matches as you type. Equal weights
                      preserve relevance and sort order. Bookmarks and history
                      require access. Choose at least one source.
                    </p>
                    <button onClick={() => void save("paletteWeights", {})}>
                      Reset weights
                    </button>
                    {searchSources(prefs.searchMode).includes("History") && (
                      <p>
                        {historyGranted ? (
                          "History search is local. Assistant access is separate."
                        ) : (
                          <button
                            onClick={() =>
                              void port.requestHistory().then(setHistoryGranted)
                            }
                          >
                            Allow history search
                          </button>
                        )}
                      </p>
                    )}
                  </fieldset>
                  {select(
                    "Sort results",
                    "paletteSort",
                    [
                      ["recent", "Last used first"],
                      ["manual", "Manual order"],
                      ["ascending", "Name A–Z"],
                      ["descending", "Name Z–A"],
                    ],
                    "palette-sort-help",
                  )}
                  <p className="muted" id="palette-sort-help">
                    Search relevance comes first. Last used ranks successful
                    actions from this device’s seven-day log, then uses your
                    manual order.
                  </p>
                  <label className="check">
                    <Checkbox
                      id="includeDisabled"
                      checked={prefs.includeDisabled}
                      onCheckedChange={(checked) => {
                        void save("includeDisabled", checked === true);
                      }}
                    />
                    Include disabled features in search
                  </label>
                  <h3 id="action-order" tabIndex={-1}>
                    Actions
                  </h3>
                  <label className="field">
                    Find a palette action
                    <Input
                      type="search"
                      value={actionQuery}
                      onChange={(event) => {
                        setActionQuery(event.target.value);
                      }}
                    />
                  </label>
                  {matchingActions.length === 0 && (
                    <p className="muted" role="status">
                      No matching actions.
                    </p>
                  )}
                  <ReorderList
                    items={matchingActions}
                    label="Palette action order"
                    rowClass="palette-order-row"
                    disabled={actionOrderSaving}
                    move={async (id, position) => {
                      if (actionOrderWriting.current) return false;
                      const visible = matchingActions.map(
                        (action) => action.id,
                      );
                      const matched = new Set(visible);
                      visible.splice(visible.indexOf(id), 1);
                      visible.splice(position, 0, id);
                      const order = allActions
                        .filter((action) => action.id !== "open-palette")
                        .sort(byOrder)
                        .map((action) =>
                          matched.has(action.id)
                            ? (visible.shift() ?? action.id)
                            : action.id,
                        );
                      actionOrderWriting.current = true;
                      setActionOrderSaving(true);
                      try {
                        await port.savePreference("order", order);
                        return true;
                      } catch (cause) {
                        fail(cause);
                        return false;
                      } finally {
                        actionOrderWriting.current = false;
                        setActionOrderSaving(false);
                      }
                    }}
                    render={(action, { grip, arrows }) => (
                      <>
                        <div className="popup-editor-item">
                          {grip}
                          <span className="mod-label">
                            <ModIcon name={action.icon} lazy />
                            {action.label}
                          </span>
                        </div>
                        <div className="popup-editor-controls">
                          <button
                            type="button"
                            aria-label={`Hide ${action.label}`}
                            aria-pressed={prefs.hidden.includes(action.id)}
                            onClick={() => {
                              toggleVisibility(action.id);
                            }}
                          >
                            {prefs.hidden.includes(action.id)
                              ? "Hidden"
                              : "Hide"}
                          </button>
                          {arrows}
                        </div>
                      </>
                    )}
                  />
                </>
              )}
              {page === "Keyboard shortcuts" && (
                <>
                  <div className="settings-actions">
                    <button
                      onClick={() => {
                        void port.editKeys().catch(fail);
                      }}
                    >
                      Edit in Chrome
                    </button>
                  </div>
                  <label className="field">
                    Search shortcuts
                    <Input
                      type="search"
                      value={shortcutQuery}
                      onChange={(event) => {
                        setShortcutQuery(event.target.value);
                      }}
                    />
                  </label>
                  {[...workflows, "Shortcuts"].map((name) => {
                    const matches = allActions.filter(
                      (action) =>
                        isAssignableCommand(action.id) &&
                        (action.id === "open-palette"
                          ? "Shortcuts"
                          : workflow(action)) === name &&
                        `${action.label} ${action.description ?? ""} ${action.key ?? ""}`
                          .toLowerCase()
                          .includes(shortcutQuery.trim().toLowerCase()),
                    );
                    if (!matches.length) return null;
                    return (
                      <section key={name}>
                        <h3>{name}</h3>
                        {matches.map((action) => (
                          <div className="custom-row" key={action.id}>
                            <span className="mod-label">
                              <ModIcon name={action.icon} lazy />
                              {action.label}
                            </span>
                            {action.key ? (
                              <kbd>{action.key}</kbd>
                            ) : (
                              <small>Unassigned</small>
                            )}
                          </div>
                        ))}
                      </section>
                    );
                  })}
                </>
              )}
              {page === "Assignment history" && (
                <iframe
                  className="settings-frame"
                  title="Shortcut setup and history"
                  src="history.html?view=options"
                />
              )}
              {feature && feature !== "RDP" && feature !== "Performance" && (
                <label className="check">
                  <Checkbox
                    aria-describedby={
                      page === "Media controls" ? "media-tools-help" : undefined
                    }
                    checked={!prefs.disabled.includes(feature)}
                    onCheckedChange={(checked) => {
                      const key = feature;
                      void save(
                        "disabled",
                        checked === true
                          ? prefs.disabled.filter((value) => value !== key)
                          : [...prefs.disabled, key],
                      );
                    }}
                  />
                  Enable{" "}
                  {feature === "Media"
                    ? "media tools"
                    : featureRoutes[feature][0]}
                </label>
              )}
              {page === "Media controls" && (
                <>
                  <p className="muted" id="media-tools-help">
                    Mute tabs, pause playback, and check YouTube playlist
                    duration.
                  </p>
                  <button
                    type="button"
                    id="mute-all-tabs"
                    disabled={muting || prefs.disabled.includes("Media")}
                    onClick={() => {
                      setMuting(true);
                      setNotice("");
                      void port
                        .run("mute-all-tabs")
                        .then(() => {
                          setNotice("All tabs muted.");
                        })
                        .catch(fail)
                        .finally(() => {
                          setMuting(false);
                        });
                    }}
                  >
                    {muting ? "Muting tabs…" : "Mute all tabs"}
                  </button>
                  <p className="muted">
                    Open the toolbar’s media controls on a tab to play its audio
                    in mono.
                  </p>
                </>
              )}
              {page === "Quick Bookmark" && (
                <>
                  <label className="check">
                    <Checkbox
                      checked={prefs.bookmarkSearchUrls}
                      onCheckedChange={(checked) => {
                        void save("bookmarkSearchUrls", checked === true);
                      }}
                    />
                    Include URLs and domains in bookmark search
                  </label>
                  <p>
                    Use Save bookmark or Open bookmark from the command palette.
                    Assign their keys under{" "}
                    <a href={optionsHash("Keyboard shortcuts")}>
                      Keyboard shortcuts
                    </a>
                    .
                  </p>
                </>
              )}
              {page === "Screenshots" && (
                <>
                  <FullPageSettings
                    mode={prefs.fullPageMode}
                    output={prefs.fullPageOutput}
                    setMode={(mode) =>
                      void save("fullPageMode", mode).catch(fail)
                    }
                    setOutput={(output) =>
                      void save("fullPageOutput", output).catch(fail)
                    }
                    visibleShortcut={
                      allActions.find(({ id }) => id === "copy-screenshot")
                        ?.key ?? ""
                    }
                    shortcut={
                      allActions.find(
                        ({ id }) => id === "copy-full-page-screenshot",
                      )?.key ?? ""
                    }
                    editShortcut={() => {
                      void port.editKeys().catch(fail);
                    }}
                  />
                  <ScreenshotLabelSettings
                    style={prefs}
                    save={(key, value) =>
                      save(key, value as Preferences[typeof key])
                    }
                  />
                  {splitAccess ? (
                    <p id="split-screenshots" tabIndex={-1}>
                      Split screenshot access enabled.{" "}
                      <a href={optionsHash("Permissions")}>Manage access</a>
                    </p>
                  ) : (
                    <button
                      id="split-screenshots"
                      onClick={() => {
                        void port
                          .allowSplitScreenshots()
                          .then((granted) => {
                            if (granted) setSplitAccess(true);
                            else
                              fail(
                                Error("Split screenshot access was declined."),
                              );
                          })
                          .catch(fail);
                      }}
                    >
                      Allow split screenshots
                    </button>
                  )}
                  <ChatgptScreenshotOptions
                    settings={prefs}
                    save={(key, value) =>
                      save(key, value as Preferences[typeof key])
                    }
                    fail={fail}
                  />
                </>
              )}
              {page === "Tab switching" && <TabSettingsPanel />}
              {page === "Sort Tabs" && <SortTabs />}
              {page === "Performance" && (
                <>
                  <p>
                    View browser and system activity, configure desktop alerts,
                    and review tab profiles.
                  </p>
                  <a id="performance-dashboard" href={PERFORMANCE_PAGE}>
                    Open performance dashboard
                  </a>
                </>
              )}
              {page === "Playback Speed" && (
                <PlaybackSpeedSettings
                  mediaEnabled={!prefs.disabled.includes("Media")}
                />
              )}
              {page === "Middle-click search" && <MiddleClickSearchSettings />}
              <SettingsPanel
                key={page}
                page={page}
                control={control}
                source={sourceTab}
                disabled={prefs.disabled}
                popupItems={prefs.popupItems}
                addItems={async (items) => {
                  const latest = await port.readPreferences();
                  const updated = [
                    ...new Set([...latest.popupItems, ...items]),
                  ];
                  if (
                    parsePreferences({ popupItems: updated }).popupItems
                      .length !== updated.length
                  )
                    throw Error("Invalid toolbar choice.");
                  await port.savePreference("popupItems", updated);
                }}
                sourceId={
                  Number(
                    new URLSearchParams(location.search).get("sourceTab"),
                  ) || undefined
                }
                openInspector={() => {
                  navigate("Page rules", "page-scripts");
                }}
              />
              {page === "Unicode domain warning" && <DomainWarningSettings />}
              {page === "RDP download helper" && (
                <div id="rdp-settings" tabIndex={-1}>
                  <RdpSettings
                    url={sourceTab?.url ?? ""}
                    tabId={sourceTab?.id}
                  />
                </div>
              )}
              {page === "Logs" && <Logs port={port} />}
              {page === "Backups" && (
                <>
                  <h3 id="backup-settings" tabIndex={-1}>
                    Interface settings
                  </h3>
                  <p className="muted">
                    Export or import the interface preferences shown here.
                    Manage profile sync in Profiles.
                  </p>
                  <button
                    onClick={() => {
                      const blob = new Blob(
                        [
                          JSON.stringify(
                            { version: 1, preferences: prefs },
                            null,
                            2,
                          ),
                        ],
                        { type: "application/json" },
                      );
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = "browser-mods-settings-v1.json";
                      a.click();
                      setTimeout(() => {
                        URL.revokeObjectURL(url);
                      }, 1000);
                    }}
                  >
                    Export interface settings
                  </button>
                  <label className="field">
                    Import interface settings
                    <input
                      type="file"
                      accept="application/json"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        if (file.size > 65536) {
                          fail(Error("Settings file is too large."));
                          return;
                        }
                        void file
                          .text()
                          .then(async (text) => {
                            await port.importInterfaceBackup(text);
                            setNotice("Imported settings.");
                          })
                          .catch(fail);
                      }}
                    />
                  </label>
                  <button
                    onClick={() => {
                      void port
                        .restorePreferences()
                        .then(() => {
                          setNotice(
                            "Restored settings from before the last import.",
                          );
                        })
                        .catch(fail);
                    }}
                  >
                    Undo last settings import
                  </button>
                  <h3 id="shortcut-backup" tabIndex={-1}>
                    Keyboard shortcuts
                  </h3>
                  <iframe
                    className="settings-frame"
                    title="Shortcut backup and recovery"
                    src="legacy.html?view=shortcut-backup"
                  />
                </>
              )}
            </>
          )}
          {page !== "Overlays" && <OverlaySettings page={page} />}
          <p role="status" className="muted">
            {notice}
          </p>
        </main>
      </div>
    </>
  );
}
