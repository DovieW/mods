import type { ModIconName } from "../../../ui/mod-icon-names";

export const featureRoutes = {
  Routines: ["Routines", "Routines"],
  Tabs: ["Tabs & windows", "Tab switching"],
  Clipboard: ["Clipboard & capture", "Screenshots"],
  Bookmarks: ["Bookmarks & reading", "Quick Bookmark"],
  Media: ["Media", "Media controls"],
  RDP: ["Web tools", "RDP download helper"],
  Performance: ["Performance", "Performance"],
} as const;

const sections = [
  "Tabs & windows",
  "Audio & video",
  "Capture & share",
  "Reading & search",
  "Sites & pages",
  "AI & chat",
  "Browser tools",
  "Customize",
  "Maintenance",
] as const;
export type LibraryPage =
  | SettingsSection
  | "All mods"
  | "Favorites"
  | "Recently configured"
  | "Recently used";
type SettingsSection = (typeof sections)[number];

type SettingsPageDetails = {
  searchHint?: string;
  section: SettingsSection;
  icon: ModIconName;
  feature?: keyof typeof featureRoutes;
  heading?: string;
  source?: true | string;
  keywords: string;
  search: readonly (readonly [
    control: string,
    label: string,
    keywords: string,
  ])[];
};

// These keys are the stable names used by saved routes and existing links.
const settingsCatalog = {
  Routines: {
    icon: "routines",
    section: "Browser tools",
    feature: "Routines",
    heading: "routines",
    search: [
      [
        "routines",
        "Preview, run and manage routines",
        "actions library workflow local",
      ],
      ["routine-shortcuts", "Assign routine shortcuts", "keyboard slots"],
      [
        "routine-publisher",
        "Connect a routine publisher",
        "signed configuration desktop",
      ],
      ["routine-history", "Recent routine runs", "results errors"],
    ],
    keywords: "actions workflow local routines automations",
  },
  "Sort Tabs": {
    icon: "sort-tabs",
    section: "Tabs & windows",
    feature: "Tabs",
    heading: "mod-settings",
    search: [
      [
        "sort-tabs",
        "Organize tabs into categories and groups across windows",
        "ai sorting categories arrange group windows",
      ],
    ],
    keywords:
      "organize organise tidy cluster categorize group by topic AI sorting",
  },
  "Tab switching": {
    icon: "tab-switching",
    section: "Tabs & windows",
    feature: "Tabs",
    heading: "mod-settings",
    search: [
      [
        "tab-switching",
        "Tab-switching behavior",
        "last active previous tab cycle history",
      ],
      [
        "close-other-new-tabs",
        "Close other empty New Tabs in this window",
        "cleanup close extra blank new tabs",
      ],
      [
        "close-new-tabs-in-other-groups",
        "Also close empty New Tabs in other groups",
        "remove blank tabs across groups",
      ],
      [
        "mod-settings",
        "Enable or disable features",
        "turn mods on off disabled",
      ],
    ],
    keywords: "recent previous last tab switcher cycle alt tab mru",
  },
  Screenshots: {
    icon: "screenshots",
    section: "Capture & share",
    feature: "Clipboard",
    search: [
      [
        "full-page-capture-method",
        "Full-page capture shortcut",
        "scroll stitch fullpage fast entire page method",
      ],
      [
        "screenshotLabelCorner",
        "Screenshot URL label",
        "watermark position corner location",
      ],
      [
        "screenshotLabelTextColor",
        "Screenshot URL text color",
        "label foreground font colour",
      ],
      [
        "screenshotLabelBackgroundColor",
        "Screenshot URL background color",
        "label fill backdrop colour",
      ],
      [
        "screenshotLabelFontSize",
        "Screenshot URL font size",
        "watermark text size scale",
      ],
      [
        "screenshotLabelPadding",
        "Screenshot URL padding",
        "label spacing margin inset",
      ],
      [
        "screenshotLabelMaxLength",
        "Screenshot maximum URL length",
        "truncate address link characters limit",
      ],
      [
        "split-screenshots",
        "Allow split screenshots",
        "split view side by side capture",
      ],
      [
        "chatgpt-screenshot",
        "ChatGPT screenshot attachment, clipboard and activity window",
        "send attach image chat gpt clipboard paste",
      ],
    ],
    keywords: "screen capture screengrab snapshot print screen screenshot snip",
  },
  "Quick Bookmark": {
    icon: "quick-bookmark",
    section: "Reading & search",
    feature: "Bookmarks",
    heading: "quick-bookmark-settings",
    search: [
      [
        "quick-bookmark-settings",
        "Quick Bookmark search settings",
        "find bookmarks search suggestions folders",
      ],
      [
        "instant-bookmark-settings",
        "Instant Bookmark folder",
        "one click save default folder destination",
      ],
    ],
    keywords: "bookmarks favorites save page instant bookmark folder",
  },
  "Media controls": {
    icon: "media-controls",
    section: "Audio & video",
    feature: "Media",
    search: [
      [
        "youtube-background-autoplay",
        "YouTube autoplay and background grace period",
        "stop block pause on load auto play youtube grace seconds silence",
      ],
      ["mute-all-tabs", "Mute all tabs", "silence sound unmute all windows"],
    ],
    keywords: "sound volume mono mute silence pause player autoplay youtube",
  },
  "Playback Speed": {
    icon: "playback-speed",
    section: "Audio & video",
    search: [
      [
        "playback-shortcuts",
        "Playback speed and seek shortcuts, overrides and site exclusions",
        "hotkeys keybindings override suppress arrow keys conflicts",
      ],
      [
        "playback-overlay",
        "Playback overlay appearance, position and duration",
        "osd hud size theme opacity timeout",
      ],
      [
        "playback-site-rules",
        "Playback Speed site rules and exclusions",
        "speed controller whitelist blacklist allow exclude disable website exceptions",
      ],
      [
        "playback-import",
        "Import Video Speed Controller settings",
        "video speed controller vsc migration backup",
      ],
    ],
    keywords: "video speed controller vsc rate faster slower skip rewind",
  },
  "Video saving": {
    icon: "video-saving",
    section: "Audio & video",
    search: [
      [
        "video-saving",
        "Save direct videos and HLS streams",
        "download media mp4 m3u8 playlist",
      ],
    ],
    keywords: "download videos stream downloader save mp4 m3u8 hls",
  },
  "Voice note transcripts": {
    icon: "voice-notes",
    section: "Audio & video",
    search: [
      [
        "voice-notes",
        "Transcribe voice notes in WhatsApp and Google Messages",
        "voice memo whatsapp messages speech to text transcription",
      ],
    ],
    keywords: "voice messages audio to text speech transcription whatsapp",
  },
  Meetings: {
    icon: "meeting-notes",
    section: "Audio & video",
    heading: "meeting-notes-settings",
    search: [
      [
        "meeting-tab-capture",
        "Meeting transcription, summary and action items",
        "record tab audio minutes meeting summary tasks",
      ],
    ],
    keywords:
      "recorder minutes transcript calls meeting notes summary microphone screen capture history archive",
  },
  "RDP download helper": {
    icon: "rdp",
    section: "Browser tools",
    feature: "RDP",
    source: true,
    search: [
      [
        "rdp-settings",
        "Desktop helper and RDP settings",
        "native app remote desktop client setup",
      ],
      [
        "rdp-auto-download",
        "Automatically download the RDP file",
        "automatic rdp file save",
      ],
      [
        "rdp-after-flow",
        "Only download after reaching the desktop page through the F5 flow",
        "gateway login require f5 portal",
      ],
      [
        "rdp-pause-inactive",
        "Wait until the portal tab is active before downloading",
        "delay background inactive download",
      ],
    ],
    keywords: "remote desktop f5 portal connection file",
  },
  Performance: {
    icon: "performance",
    section: "Browser tools",
    feature: "Performance",
    search: [
      [
        "pause-restored-tabs",
        "Pause restored tabs at Chrome startup",
        "session restore startup lazy load",
      ],
      [
        "tab-load-protection",
        "Tab-load protection and loading limits",
        "concurrent throttling limit network load",
      ],
      [
        "page-performance-alerts",
        "In-page alerts for long tasks and slow tabs",
        "unresponsive hang freeze warnings javascript",
      ],
      [
        "performance-dashboard",
        "Performance dashboard, desktop alerts and tab profiler",
        "cpu memory profile diagnostics slow pages",
      ],
    ],
    keywords: "slow tabs startup cpu memory lag freeze hang diagnostics",
  },
  "Website time": {
    icon: "website-time",
    section: "Browser tools",
    search: [
      [
        "website-time",
        "Record website time and hostnames in local ActivityWatch",
        "time tracking activity watch usage domains",
      ],
    ],
    keywords: "activitywatch time tracker screen time usage analytics",
  },
  "Tab Discarder": {
    icon: "tab-discarder",
    section: "Tabs & windows",
    heading: "tab-discarder-settings",
    search: [
      [
        "tab-discarder-settings",
        "Tab Discarder",
        "manual unload tabs free ram",
      ],
      [
        "auto-discard",
        "Auto Tab Discarder · memory, RAM, unload, idle and protection rules",
        "auto suspend sleeping tabs inactivity exceptions idle timer inactive whitelist blacklist unload after minutes",
      ],
      [
        "tab-reload-actions",
        "Reload or activate tabs",
        "wake reload discarded tabs",
      ],
      [
        "tab-refresh-schedules",
        "Scheduled tab refresh",
        "automatic refresh timer interval",
      ],
      [
        "duplicate-tabs",
        "Review duplicate tabs",
        "dedupe identical repeated tabs cleanup",
      ],
    ],
    keywords: "suspend sleeping tabs unload memory saver refresh",
  },
  Rules: {
    searchHint: "Manage site rules and test a URL",
    icon: "rules",
    source: "this-site",
    section: "Sites & pages",
    search: [
      [
        "test-url",
        "Test a URL across link, navigation, pin and page rules",
        "simulate matching domain preview conflict",
      ],
    ],
    keywords:
      "manage all site rules search automatic manual simulator preview url checker debug conflicts",
  },
  "Link opening rules": {
    searchHint: "Choose where links open",
    icon: "link-opening",
    section: "Sites & pages",
    source: "new-link-rule",
    search: [
      ["create-rule-link", "Choose where links open", "new rule"],
      [
        "link-opening-rules",
        "Choose where links open by domain and source page",
        "new window same tab target destination",
      ],
      [
        "background-opening-settings",
        "Open new tabs in the background",
        "background tabs keep focus inactive",
      ],
    ],
    keywords: "new window target blank open links background foreground",
  },
  "URL rules": {
    searchHint: "Redirect, clean URLs or change tab details",
    icon: "url-rules",
    section: "Sites & pages",
    search: [
      ["create-rule-redirect", "Redirect a URL", "new rule"],
      ["create-rule-strip", "Remove query parameters", "new rule"],
      ["create-rule-title", "Change tab title", "new rule"],
      ["create-rule-favicon", "Change tab icon", "new rule"],
      ["create-rule-loadOnRestore", "Load immediately on restore", "new rule"],
      [
        "url-rules",
        "URL redirects, query cleanup, running rules on open tabs, load immediately on restore",
        "strip tracking utm rewrite redirect query string",
      ],
    ],
    keywords: "redirect rewrite clean links tracking parameters utm",
  },
  "Pin rules": {
    searchHint: "Pin matching tabs automatically",
    icon: "pin-rules",
    section: "Tabs & windows",
    search: [
      ["create-rule-pin", "Pin matching tabs", "new rule"],
      [
        "pin-rules",
        "Automatically pin tabs by domain or URL",
        "pin unpin automatically site rules",
      ],
    ],
    keywords: "auto pin unpin pinned tabs permanent",
  },
  "Extension manager": {
    icon: "extension-manager",
    section: "Browser tools",
    search: [
      [
        "extension-manager",
        "Search extensions, profiles, always-on and undo",
        "disable addons switch sets always enabled",
      ],
    ],
    keywords: "addons plugins enable disable manage extensions profiles",
  },
  "Extension ZIP export": {
    icon: "zip-export",
    section: "Browser tools",
    search: [
      [
        "extension-archive",
        "Export a versioned archive, CRX or Web Store listing",
        "package zip download store crx backup",
      ],
    ],
    keywords: "pack extension archive backup crx download web store",
  },
  "New Tab": {
    icon: "new-tab",
    section: "Tabs & windows",
    search: [
      [
        "new-tab-pages",
        "New Tab page, Chrome default, ChatGPT, blank, clock, illustrations, machine learning, custom background image, animation, quotes and author",
        "wallpaper clock quotes photo home page",
      ],
    ],
    keywords: "start page homepage dashboard NTP wallpaper background",
  },
  "Remote Send": {
    icon: "remote-send",
    section: "Capture & share",
    search: [
      [
        "home-dictation",
        "Home dictation, Auto Send, paste and site rules",
        "speech to text voice typing microphone paste automatically",
      ],
    ],
    keywords:
      "send to phone android cross device transfer clipboard share dictation",
  },
  "Page Markdown": {
    icon: "page-markdown",
    section: "Capture & share",
    search: [
      [
        "page-markdown-access",
        "Allow multi-tab Markdown copy",
        "clipboard multiple pages bulk permission",
      ],
    ],
    keywords: "copy page as text markdown reader article md clipboard",
  },
  "Page rules": {
    searchHint: "Block content or change page elements",
    icon: "page-rules",
    section: "Sites & pages",
    source: true,
    search: [
      ["create-rule-block-site", "Block a website", "new rule"],
      ["create-rule-block-images", "Block image requests", "new rule"],
      ["create-rule-hide-images", "Hide images", "new rule"],
      ["create-rule-allow-images", "Allow images", "new rule"],
      ["create-rule-block-script", "Block an external script", "new rule"],
      ["create-rule-remove-document-text", "Remove document text", "new rule"],
      ["create-rule-hide-element", "Hide a page element", "new rule"],
      ["create-rule-dark-element", "Darken a page element", "new rule"],
      [
        "create-rule-protect-shortcut",
        "Protect a keyboard shortcut",
        "new rule",
      ],
      [
        "page-rules",
        "Site blocker, block images, external scripts, element rules and shortcut protection",
        "block websites hide elements disable javascript images protect hotkeys",
      ],
      [
        "desktop-explanations",
        "Desktop AI provider for Page Scripts explanations",
        "explain scripts code summary native helper",
      ],
      [
        "dark-element-picker",
        "Pick an element to darken",
        "select element dim background picker",
      ],
    ],
    keywords:
      "site blocker content filter userscripts css hide elements images",
  },
  "Copy root domain": {
    icon: "root-domain",
    section: "Capture & share",
    search: [
      [
        "copy-root-domain",
        "Copy Root Domain from the link context menu",
        "copy hostname context menu base address clipboard",
      ],
    ],
    keywords: "base domain hostname link clipboard strip path",
  },
  "Dark mode": {
    icon: "dark-mode",
    section: "Reading & search",
    search: [
      [
        "native-dark-mode",
        "Native site dark themes",
        "built in website theme native colors",
      ],
      [
        "native-dark-assistance",
        "AI dark-mode discovery",
        "find theme switch automatically artificial intelligence",
      ],
      [
        "toggle-site-dark",
        "Toggle dark mode for this site with Alt+Shift+E",
        "hotkey shortcut invert site theme",
      ],
      [
        "dark-import",
        "Import from Dark Reader",
        "transfer json export settings disabled enabled lists",
      ],
      [
        "dark-appearance",
        "Dark mode appearance",
        "brightness contrast sepia grayscale font text stroke color dynamic css filter scrollbar selection flash protection white flashes first visit",
      ],
      [
        "dark-automatic",
        "Automatic dark mode rules",
        "learned sites hostnames forget first visit",
      ],
      [
        "dark-sites",
        "Dark mode site rules",
        "custom themes exclusions always never allowlist blacklist",
      ],
      [
        "dark-reader-menu",
        "Dark Reader and bright pages",
        "darkreader context menu flash white fallback",
      ],
    ],
    keywords: "dark reader darkreader night mode theme dim invert colors",
  },
  "B&H search": {
    icon: "bh-search",
    section: "Reading & search",
    search: [
      [
        "bh-search",
        "Right-click product names and model numbers to search B&H",
        "product lookup shopping model number",
      ],
    ],
    keywords: "bhphoto bandh camera shopping photo video store",
  },
  "WebMCP inspector": {
    icon: "webmcp",
    section: "AI & chat",
    search: [
      [
        "webmcp-settings",
        "WebMCP tool notices, descriptions and inputs",
        "tool discovery web mcp notifications schema",
      ],
    ],
    keywords: "web mcp model context protocol site tools discovery",
  },
  "Virtual desktops": {
    icon: "virtual-desktops",
    section: "Tabs & windows",
    search: [
      [
        "virtual-desktop-moves",
        "Move tabs to the left or right virtual desktop",
        "move window workspace left right linux",
      ],
    ],
    keywords: "linux kde plasma workspaces monitors move windows",
  },
  "Selection highlighting": {
    icon: "selection-highlighting",
    section: "Reading & search",
    search: [
      [
        "selection-highlight-settings",
        "Highlight selected text on websites",
        "selected words markers occurrences",
      ],
    ],
    keywords: "mark occurrences selected text highlight matches",
  },
  "AI Chat History": {
    icon: "chatgpt-history",
    section: "AI & chat",
    search: [
      [
        "chat-history",
        "Search AI Chat History",
        "ChatGPT history Claude Gemini Grok conversations projects collection health",
      ],
      [
        "history-search",
        "ChatGPT Ctrl+K and history navigation",
        "keyboard filtering restore scroll",
      ],
      [
        "history-shortcuts",
        "AI Chat History shortcuts",
        "assign three actions keys",
      ],
      [
        "history-sync",
        "Sync organization",
        "pins folders archive titles saved searches notes",
      ],
      [
        "history-backup",
        "Import and backup chat links",
        "Chrome history JSON restore",
      ],
    ],
    keywords:
      "chatgpt history claude gemini grok library titles project conversation pinned folder search",
  },
  "ChatGPT tabs": {
    icon: "chatgpt-tabs",
    section: "AI & chat",
    search: [
      [
        "chatgpt-activity-settings",
        "ChatGPT responding indicator",
        "busy spinner dots title finished status",
      ],
    ],
    keywords: "openai chat gpt title status indicator responses",
  },
  "Middle-click search": {
    icon: "middle-click-search",
    section: "Reading & search",
    heading: "middle-click-search",
    search: [
      [
        "middle-click-search",
        "Middle-click search and search engines",
        "wheel click selected text lookup",
      ],
      [
        "middle-click-site-rules",
        "Middle-click search site rules",
        "site exceptions allow block domains",
      ],
    ],
    keywords: "mouse wheel lookup selection search engine",
  },
  "Unicode domain warning": {
    icon: "unicode-warning",
    section: "Sites & pages",
    heading: "domain-warning-settings",
    search: [
      [
        "domain-warning-settings",
        "Unicode domain warning, allowed hostnames, and ignored characters",
        "spoofing trusted domains ignore characters",
      ],
    ],
    keywords: "homograph spoofing phishing punycode idn lookalike",
  },
  "Keyboard shortcuts": {
    icon: "keyboard-shortcuts",
    section: "Customize",
    heading: "shortcut-settings",
    search: [
      [
        "shortcut-settings",
        "Keyboard shortcuts",
        "assign edit hotkeys chrome keys",
      ],
    ],
    keywords: "hotkeys key bindings keybinds combos commands accelerator",
  },
  "Assignment history": {
    icon: "assignment-history",
    section: "Customize",
    heading: "shortcut-history",
    search: [
      [
        "shortcut-history",
        "Shortcut assignment history and recovery",
        "recover previous bindings changes",
      ],
    ],
    keywords: "hotkey backups previous shortcuts recover keybindings",
  },
  "Toolbar popup": {
    icon: "toolbar-popup",
    section: "Customize",
    search: [
      ["popup-width", "Popup width", "size narrow wide resize"],
      [
        "popup-items",
        "Choose and reorder toolbar popup items",
        "customize buttons layout show hide",
      ],
    ],
    keywords: "toolbar menu extension icon button favorites popup layout",
  },
  "Command palette": {
    icon: "command-palette",
    section: "Customize",
    search: [
      [
        "launch-palette",
        "Open command palette",
        "keyboard shortcut ctrl shift p launcher",
      ],
      [
        "placement",
        "Command palette location",
        "position center floating window",
      ],
      [
        "paletteDestination",
        "Open palette pages in current tab, nearby or at the end",
        "destination next tab last current",
      ],
      [
        "searchMode",
        "Palette search sources, history and ranking weights",
        "sources bookmarks browsing history results priority",
      ],
      [
        "paletteSort",
        "Sort palette results by last used, manual order or name",
        "ranking recent alphabetical sorting",
      ],
      [
        "includeDisabled",
        "Show disabled features in search",
        "hidden inactive disabled mods",
      ],
      [
        "action-order",
        "Command palette action visibility and ordering",
        "custom order rearrange show hide commands",
      ],
    ],
    keywords: "launcher quick actions search commands ctrl shift p",
  },
  Overlays: {
    icon: "overlays",
    section: "Customize",
    search: [
      [
        "overlay-markdown",
        "Page Markdown copy options duration",
        "clean plain text whole page timeout",
      ],
      [
        "overlay-capture",
        "Full-page screenshot actions duration",
        "capture timer progress cancel",
      ],
      [
        "overlay-captureError",
        "Capture errors and retry duration",
        "screenshot timeout",
      ],
      [
        "overlay-dark",
        "Dark mode notice duration",
        "night theme toast timeout",
      ],
      [
        "overlay-slow",
        "Slow tab warning duration",
        "performance alert timeout",
      ],
      [
        "overlay-tools",
        "WebMCP tools notice duration",
        "tool discovery banner timeout",
      ],
      [
        "overlay-duration",
        "Playback speed overlay duration",
        "rate hud timeout",
      ],
      [
        "overlay-seekDuration",
        "Seek overlay duration",
        "skip rewind duration timeout",
      ],
    ],
    keywords: "onscreen notifications toast hud osd duration banners",
  },
  "Chrome theme": {
    icon: "chrome-theme",
    section: "Customize",
    heading: "chrome-theme",
    search: [
      [
        "chrome-theme",
        "Dovie’s Theme — GitHub Dark Default Chrome theme",
        "browser skin install colors",
      ],
    ],
    keywords: "github dark skin browser appearance colors",
  },
  "Desktop Mods": {
    icon: "desktop-mods",
    section: "Maintenance",
    search: [
      [
        "desktop-connection",
        "Devices, trust, native messaging and connection status",
        "pair devices native host disconnected troubleshooting",
      ],
      [
        "desktop-preferences",
        "Review shared preferences, favorites and models",
        "shared defaults favorites models sync",
      ],
    ],
    keywords: "companion native host helper pairing linux connection",
  },
  "AI Assistant": {
    icon: "ai-assistant",
    section: "AI & chat",
    search: [
      [
        "assistant-tools",
        "Assistant tools, permissions and history search",
        "agent access permissions allow sites history",
      ],
      [
        "assistant-prompt",
        "Assistant system prompt",
        "instructions behavior personality system message",
      ],
      [
        "assistant-defaults",
        "Assistant defaults",
        "codex startup auto connect model defaults",
      ],
    ],
    keywords: "codex chatbot chatgpt side panel sidebar agent browser tools",
  },
  "AI provider": {
    icon: "ai-provider",
    section: "Maintenance",
    search: [
      [
        "ai-provider",
        "AI provider setup for OpenAI and compatible providers",
        "api endpoint base url compatible server",
      ],
      [
        "ai-provider-conversations",
        "Conversations base URL for AI Assistant",
        "chat endpoint address conversations server",
      ],
      [
        "ai-provider-key",
        "AI provider API key and encrypted key sync",
        "secret token credentials encryption sync",
      ],
      [
        "ai-provider-model",
        "AI task model and model list",
        "choose gpt model list refresh",
      ],
      ["ai-provider-tier", "AI service tier", "fast priority standard latency"],
      [
        "ai-provider-effort",
        "AI reasoning effort",
        "thinking level high medium low",
      ],
    ],
    keywords: "openai api credentials models reasoning effort service tier",
  },
  "Browser Sync": {
    icon: "browser-sync",
    section: "Maintenance",
    search: [
      [
        "browser-sync",
        "Chrome Sync storage and quotas",
        "capacity usage breakdown largest items bytes space troubleshooting",
      ],
    ],
    keywords: "sync storage limits quota profiles space",
  },
  Profiles: {
    icon: "profiles",
    section: "Maintenance",
    search: [
      [
        "settings-profiles",
        "Settings profiles, sharing, active profiles and override priority",
        "active account sync overrides share",
      ],
    ],
    keywords: "switch settings profiles personal work sync override",
  },
  Backups: {
    icon: "backups",
    section: "Maintenance",
    search: [
      [
        "backup-settings",
        "Sync, import and export",
        "save restore configuration transfer json",
      ],
      [
        "shortcut-backup",
        "Shortcut backup and recovery",
        "recover key bindings hotkeys",
      ],
    ],
    keywords: "backup restore data migration import export sync",
  },
  Permissions: {
    icon: "site-access",
    section: "Maintenance",
    heading: "site-settings",
    search: [
      [
        "site-settings",
        "Permissions · Approve all optional permissions and site access",
        "site access grant revoke permissions all urls capture screenshots history bookmarks downloads native messaging idle identity management context menus tab capture sessions",
      ],
    ],
    keywords: "permissions all urls grant revoke hosts screenshot access",
  },
  Logs: {
    icon: "logs",
    section: "Maintenance",
    heading: "action-logs",
    search: [
      [
        "action-logs",
        "Logs and errors",
        "recent actions history failures debug",
      ],
    ],
    keywords: "activity history troubleshooting debug failures errors",
  },
} as const satisfies Record<string, SettingsPageDetails>;

export type SettingsPage = keyof typeof settingsCatalog;
export const settingsPages = Object.keys(settingsCatalog) as SettingsPage[];
export const defaultOptionsPage = "All mods";

export function currentSettingsName(page: string) {
  return page === "ChatGPT History" ? "AI Chat History" : page;
}
export function isSettingsPage(page: string): page is SettingsPage {
  return Object.hasOwn(settingsCatalog, page);
}

export function settingsPage(page: SettingsPage): SettingsPageDetails {
  return settingsCatalog[page];
}

export const optionsSections = sections.map(
  (section) =>
    [
      section,
      settingsPages.filter(
        (page) => page !== "Rules" && settingsPage(page).section === section,
      ),
    ] as const,
);

export const settings = settingsPages.flatMap((page) => {
  const entries = settingsPage(page).search.map(
    ([control, label, keywords]) => ({
      keywords,
      page,
      control,
      label,
    }),
  );
  if (!entries.some(({ label }) => label === page))
    entries.unshift({ page, control: "", label: page, keywords: "" });
  return entries;
});

function normalizeSearch(value: string) {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Index only catalog text. A page alias by itself should find the page once,
// while "speed controller whitelist" should take you straight to site rules.
function indexSetting(entry: (typeof settings)[number]) {
  const owner = settingsPage(entry.page);
  const page = normalizeSearch(entry.page);
  const label = normalizeSearch(entry.label);
  const aliases = normalizeSearch(owner.keywords);
  const own = normalizeSearch(entry.label + " " + entry.keywords);
  const context = normalizeSearch(
    entry.page + " " + owner.section + " " + owner.keywords,
  );
  return { entry, page, label, aliases, own, context };
}
let searchIndex: ReturnType<typeof indexSetting>[] | undefined;

export function searchSettings(query: string) {
  const phrase = normalizeSearch(query);
  if (!phrase) return [];
  const terms = phrase.split(" ");
  searchIndex ??= settings.map(indexSetting);
  const exact: typeof settings = [];
  const prefix: typeof settings = [];
  const visible: typeof settings = [];
  const keyword: typeof settings = [];
  const related: typeof settings = [];
  for (const { entry, page, label, aliases, own, context } of searchIndex) {
    const root = label === page;
    if (
      label === phrase ||
      (root && phrase.includes(" ") && aliases.includes(phrase))
    )
      exact.push(entry);
    else if (label.startsWith(phrase) || (root && label.includes(phrase)))
      prefix.push(entry);
    else if (terms.every((t) => label.includes(t))) visible.push(entry);
    else if (
      (root && aliases.includes(phrase)) ||
      terms.every((t) => own.includes(t))
    )
      keyword.push(entry);
    else if (
      (root || terms.some((t) => own.includes(t) && !context.includes(t))) &&
      terms.every((t) => own.includes(t) || context.includes(t))
    )
      related.push(entry);
  }
  return [...exact, ...prefix, ...visible, ...keyword, ...related];
}

export function optionsHash(page: string, control = "") {
  return "#" + encodeURIComponent(page + (control ? "|" + control : ""));
}

export function optionsRoute(hash: string): {
  page: SettingsPage | LibraryPage;
  control: string;
} {
  let target = "";
  let control = "";
  try {
    [target = "", control = ""] = decodeURIComponent(hash.slice(1)).split("|");
  } catch {
    return { page: defaultOptionsPage, control };
  }
  target = currentSettingsName(target);
  if (target === "Sites & rules") target = "Sites & pages";
  if (target === "Desktop Mods" && control === "home-dictation")
    target = "Remote Send";
  if (target === "Desktop Mods" && control === "desktop-explanations")
    target = "Page rules";
  if (target === "Meeting notes") target = "Meetings";
  if (target === "Site access") target = "Permissions";
  if (target === "Permissions" && control === "page-markdown-access")
    target = "Page Markdown";
  if (target === "Mods")
    target = control.startsWith("screenshot") ? "Screenshots" : "Features";
  if (target === "Appearance & navigation") target = "Appearance & controls";
  if (target === "Appearance & controls" && control === "layout")
    control = "action-order";
  if (target === "Appearance & controls")
    target = control === "popup-items" ? "Toolbar popup" : "Command palette";
  if (target === "Shortcuts")
    target =
      control === "shortcut-history"
        ? "Assignment history"
        : "Keyboard shortcuts";
  if (target === "Shortcut backup") {
    target = "Backups";
    control ||= "shortcut-backup";
  }
  if (target === "Interface backup" || target === "Sync & backup") {
    target = "Backups";
    control ||= "backup-settings";
  }
  if (target === "Page rules" && control === "script-explanations")
    return { page: "AI provider", control: "ai-provider" };
  if (target === "Features") target = defaultOptionsPage;
  const section = sections.find((name) => name === target);
  if (section) return { page: section, control: "" };
  if (
    target === "Favorites" ||
    target === "Recently configured" ||
    target === "Recently used"
  )
    return { page: target, control: "" };
  return isSettingsPage(target)
    ? { page: target, control }
    : { page: defaultOptionsPage, control: "" };
}

export const settingsHelp = {
  Routines:
    "Run a sequence on this browser. Saved addresses, groups and shortcuts stay on this device.",
  "Sort Tabs":
    "Preview AI categories, arrange tabs and optionally create Chrome groups.",
  "Tab switching":
    "Controls how last-tab and recent-tab shortcuts traverse tabs and windows. Empty New Tabs can be cleaned up within the window or group.",
  Screenshots:
    "Capture the visible tab or an entire page. Fast capture uses the browser; scroll and stitch visits the page in sections. Choose URL labeling, output, and ChatGPT attachment behavior here.",
  "Quick Bookmark":
    "Save and find bookmarks through the palette. Instant Bookmark uses a preselected folder. Chrome bookmark access is required.",
  "Media controls":
    "Mute tabs without pausing them, pause media, and control whether YouTube starts playing in any tab.",
  "Playback Speed":
    "Set a default and preferred speed, change speed or seek with shortcuts, and override or disable the controller by site.",
  "Video saving":
    "Save eligible direct video files or HLS streams from the page's video menu. Availability depends on the source and stream format.",
  "Voice note transcripts":
    "Transcribes voice notes in the open WhatsApp Web or Google Messages conversation. Each site has separate settings. New incoming notes can be transcribed automatically when enabled; saved transcripts stay on this device.",
  Meetings:
    "Follow live transcripts, save screenshots and clips, search past calls and ask Assistant about a Meeting.",
  "RDP download helper":
    "Can download an RDP file after the configured portal flow reaches its desktop page. Automatic downloads and foreground-only behavior are configurable.",
  Performance:
    "The dashboard shows browser events, tab inventory, recording status, and the tab profiler. Tab-load protection queues loads when the configured limit is reached. Page alerts can flag slow tabs.",
  "Website time":
    "Opt in per Chrome profile on Kubuntu to record hostname-only time in local ActivityWatch. Test the connection and disable the ActivityWatch Web Watcher before enabling. See the Browser view in ActivityWatch.",
  "Tab Discarder":
    "Discard a tab's contents while keeping its tab open. Filter the inventory and review selected targets. Active, pinned, and audible tabs are protected by default.",
  Rules:
    "Test a URL to see how current link-opening, navigation, pin, and Page rules would apply. The preview uses current grants and does not navigate.",
  "Link opening rules":
    "Choose how links open by destination and source, including the current tab, foreground, or background. More specific source rules win within a profile.",
  "URL rules":
    "Redirect navigation, remove query parameters, set tab titles, and replace favicons. A rule can also run on open tabs or when a matching tab becomes active.",
  "Pin rules":
    "Pin matching tabs by hostname or URL. Rules can apply on navigation, on activation, or manually to open tabs.",
  "Page rules":
    "Block sites, images, or exact external script URLs, style selected elements, and protect key combinations. Page Scripts inspects the source tab and can prefill an exact script block.",
  "Copy root domain":
    "Use the link context menu to copy the registrable domain. Handles public and private suffixes.",
  "Dark mode":
    "Uses a site's own theme when available, with optional AI discovery and Dark Reader for bright sites. Site access and feature settings control what runs.",
  "B&H search":
    "Find a product on B&H from selected product text or a model number through Chrome's context menu.",
  "WebMCP inspector":
    "Inspect WebMCP tools declared by the current website. The site supplies tool descriptions and input schemas; inspect them in the WebMCP panel.",
  "Virtual desktops":
    "Move the active tab to a browser window on an adjacent virtual desktop. Requires the desktop helper and a matching destination window.",
  "Selection highlighting":
    "Highlight occurrences of selected text on allowed websites. The feature can be turned off or scoped by site.",
  "AI Chat History":
    "Find ChatGPT, Claude, Gemini and Grok conversations by title, project, folder or note.",
  "ChatGPT tabs":
    "Shows a responding indicator for ChatGPT conversations and clears it when generation ends or the observer is disabled.",
  "Middle-click search":
    "Search selected text with middle-click using a configured search engine. Site rules can preserve the site's normal behavior.",
  "Unicode domain warning":
    "Warns about potentially confusing Unicode hostnames. There are session exceptions and exact-host exceptions.",
  "Keyboard shortcuts":
    "View assigned keys and open Chrome's shortcut editor. Chrome owns assignment; Browser Mods can track desired keys.",
  "Assignment history":
    "Review previous shortcut assignments and recover a desired assignment from device history.",
  "Toolbar popup":
    "Choose the popup width, add or reorder commands and mini views, and control whether a view starts expanded.",
  "Command palette":
    "Choose whether it opens centered on the page or in the toolbar. Configure its search and command visibility.",
  Overlays:
    "Set how long each page notice and playback indicator stays visible.",
  "Chrome theme":
    "Install the companion Chrome theme through its settings page.",
  "New Tab": "Choose what opens in a new tab on this browser profile.",
  "Remote Send": "Choose how dictation from your phone works on each site.",
  "Page Markdown": "Copy one page or selected tabs as Markdown.",
  "Desktop Mods":
    "Connect this browser profile to the installed Desktop Mods helper. Check trust and review encrypted suggestions.",
  "AI Assistant":
    "Manage the sidebar’s browser tools and instructions on this device.",
  "AI provider":
    "Add model IDs for the provider and choose the task model for Page Scripts. The AI Assistant sidebar can remember a separate model. Set the task model’s default service tier and reasoning effort here. The sidebar also has separate controls for these defaults. Compatible gateways can use a separate Conversations base URL for the sidebar on this device. The sidebar uses Responses, Conversations, and Programmatic Tool Calling.",
  "Extension manager":
    "Search installed extensions and manage presets and profiles. The manager provides undo for supported operations.",
  "Extension ZIP export":
    "Export an installed extension as an archive or from a supported store source. Use the export screen to review available formats.",
  "Browser Sync":
    "Inspect Chrome Sync storage use, largest entries and remaining space for Browser Mods.",
  Profiles:
    "Rules and eligible preferences are profile-scoped. This browser chooses enabled profiles and an optional override. Profiles are device-only until shared.",
  Backups:
    "Export or restore settings and shortcut backups from the maintenance screen. Profile recovery snapshots are separate from assignment history.",
  Permissions:
    "Approve all optional permissions at once or manage them individually. Review the permissions required by Browser Mods.",
  Logs: "Review recent Browser Mods command outcomes and errors. The device log keeps up to 200 events for seven days.",
} satisfies Record<SettingsPage, string>;
