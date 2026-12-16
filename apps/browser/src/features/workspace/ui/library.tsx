import { commandIcons } from "./mod-icons";
import type { ActionLogEntry } from "../../../core/actions/logs";

import {
  ListChecks,
  History,
  Settings2,
  ArrowLeft,
  Star,
  LayoutGrid,
  PanelsTopLeft,
  Play,
  Scan,
  BookOpen,
  Globe,
  Bot,
  Wrench,
  SlidersHorizontal,
  Settings,
  ChevronRight,
} from "lucide-react";
import { ModIcon } from "../../../ui/mod-icon";
import {
  optionsHash,
  optionsSections,
  settingsPage,
  settingsHelp,
  type SettingsPage,
  type LibraryPage,
} from "../domain/settings-catalog";

const rail = {
  "All mods": [LayoutGrid, "#9bceff"],
  Favorites: [Star, "#f7ca61"],
  "Recently configured": [Settings2, "#a0c5fa"],
  "Recently used": [History, "#88dacf"],
  "Tabs & windows": [PanelsTopLeft, "#87bbff"],
  "Audio & video": [Play, "#53e6c5"],
  "Capture & share": [Scan, "#ffb37a"],
  "Reading & search": [BookOpen, "#f7ca61"],
  "Sites & pages": [Globe, "#7cdbf0"],
  "AI & chat": [Bot, "#c6a2ff"],
  "Browser tools": [Wrench, "#ff92ad"],
  Customize: [SlidersHorizontal, "#abc0d3"],
  Maintenance: [Settings, "#abc0d3"],
} as const;
const categories = optionsSections.filter(
  ([name]) => name !== "Customize" && name !== "Maintenance",
);
const other = optionsSections.filter(
  (section) => !categories.includes(section),
);
const mods = categories.flatMap(([, pages]) => pages);
const alphabetical = [...mods].sort((a, b) => a.localeCompare(b));
type Recents = Record<"Recently configured" | "Recently used", SettingsPage[]>;
export function recentlyUsed(entries: ActionLogEntry[]) {
  const pages = new Set<SettingsPage>();
  const extra: Record<string, string> = {
    bookmark: "quick-bookmark",
    "focus-tab": "tab-switching",
    "mute-tab": "media-controls",
    "pause-tab": "media-controls",
    "meeting-notes": "meeting-notes",
    "voice-notes": "voice-notes",
  };
  for (const e of [...entries].sort((a, b) => b.at - a.at)) {
    if (e.level !== "info" || e.source) continue;
    const icon = Object.hasOwn(commandIcons, e.action)
      ? commandIcons[e.action as keyof typeof commandIcons]
      : extra[e.action];
    const page =
      icon === "tab-groups" || icon === "incognito"
        ? "Tab switching"
        : mods.find((p) => settingsPage(p).icon === icon);
    if (page) pages.add(page);
    if (pages.size === 12) break;
  }
  return [...pages];
}
type Favorites = {
  favorites: SettingsPage[];
  toggleFavorite: (page: SettingsPage) => void;
};

export function LibraryNavigation({
  page,
  current,
  favorites,
  recents,
}: {
  page: LibraryPage | SettingsPage;
  current: LibraryPage | "Rules";
  recents: Recents;
  favorites: SettingsPage[];
}) {
  function link(name: LibraryPage, count: number) {
    const [Icon, color] = rail[name];
    return (
      <a
        key={name}
        href={optionsHash(name)}
        aria-current={current === name ? "page" : undefined}
      >
        <Icon size={16} color={color} aria-hidden="true" />
        {name}
        <small aria-hidden="true">{count}</small>
      </a>
    );
  }
  return (
    <>
      {link("All mods", mods.length)}
      {link("Favorites", favorites.length)}
      {favorites.length > 0 && (
        <ul aria-label="Favorite mods">
          {favorites.slice(0, 3).map((child) => (
            <li key={child}>
              <a
                href={optionsHash(child)}
                aria-current={page === child ? "page" : undefined}
              >
                <ModIcon name={settingsPage(child).icon} size={16} />
                {child}
              </a>
            </li>
          ))}
        </ul>
      )}
      {link("Recently configured", recents["Recently configured"].length)}
      {link("Recently used", recents["Recently used"].length)}
      <span className="library-caption">Browse by task</span>
      {categories.map(([name, pages]) => link(name, pages.length))}
      <hr />
      <a
        href={optionsHash("Rules")}
        aria-current={page === "Rules" ? "page" : undefined}
      >
        <ListChecks size={16} color={rail.Customize[1]} aria-hidden="true" />
        Rules
      </a>
      {other.map(([name, pages]) => link(name, pages.length))}
    </>
  );
}

export function FavoriteButton({
  page,
  favorites,
  toggleFavorite,
}: Favorites & { page: SettingsPage }) {
  const saved = favorites.includes(page);
  return (
    <button
      type="button"
      className="favorite-toggle"
      aria-label={`Favorite ${page}`}
      aria-pressed={saved}
      title={saved ? "Remove from favorites" : "Add to favorites"}
      onClick={() => {
        toggleFavorite(page);
      }}
    >
      <Star
        size={16}
        fill={saved ? "currentColor" : "none"}
        aria-hidden="true"
      />
    </button>
  );
}

export function Library({
  page,
  az,
  setAz,
  recents,
  ...favoriteProps
}: Favorites & {
  page: LibraryPage;
  recents: Recents;
  az: boolean;
  setAz: (az: boolean) => void;
}) {
  const [Icon, color] = rail[page];
  const all = page === "All mods";
  const items = all
    ? alphabetical
    : page === "Recently configured" || page === "Recently used"
      ? recents[page]
      : page === "Favorites"
        ? favoriteProps.favorites
        : (optionsSections.find(([name]) => name === page)?.[1] ?? []);
  const row = (child: SettingsPage) => (
    <li key={child} className="library-row">
      <a href={optionsHash(child)} aria-label={child}>
        <ModIcon name={settingsPage(child).icon} size={all ? 18 : 32} lazy />
        {all ? (
          child
        ) : (
          <span>
            {child}
            <small>{settingsHelp[child].split(/(?<=\.) /)[0]}</small>
          </span>
        )}
      </a>
      <FavoriteButton page={child} {...favoriteProps} />
    </li>
  );
  return (
    <div className="mod-library">
      <div className="library-title">
        <div className="library-heading">
          {!all && (
            <a
              href={optionsHash("All mods")}
              className="library-back"
              title="Back to all mods"
              aria-label="Back to all mods"
            >
              <ArrowLeft size={18} aria-hidden="true" />
            </a>
          )}
          <h2 tabIndex={-1}>
            <span className="mod-label">
              <Icon size={24} color={color} aria-hidden="true" />
              {page}
            </span>
          </h2>
        </div>
        {all && (
          <div role="group" aria-label="Group mods">
            <button
              aria-pressed={!az}
              onClick={() => {
                setAz(false);
              }}
            >
              By task
            </button>
            <button
              aria-pressed={az}
              onClick={() => {
                setAz(true);
              }}
            >
              A–Z
            </button>
          </div>
        )}
      </div>
      {all && !az ? (
        <div className="category-grid">
          {categories.map(([name, pages]) => (
            <section key={name}>
              <h3>
                <a href={optionsHash(name)}>
                  {name}
                  <ChevronRight size={14} aria-hidden="true" />
                </a>
              </h3>
              <ul>{pages.map(row)}</ul>
            </section>
          ))}
        </div>
      ) : (
        <ul className={all ? "alphabetical" : "library-cards"}>
          {items.map(row)}
        </ul>
      )}
      {!items.length && (
        <p>
          {page === "Recently configured"
            ? "Pages appear here when you save changes on this device."
            : page === "Recently used"
              ? "Mods you run appear here for up to seven days."
              : "Select the star beside a mod or settings page to add it here."}{" "}
          <a href={optionsHash("All mods")}>Browse all mods</a>
        </p>
      )}
    </div>
  );
}
