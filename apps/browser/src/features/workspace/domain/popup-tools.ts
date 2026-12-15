export const popupTools = {
  "tab-switching": {
    label: "Tab switching",
    page: "Tab switching",
    section: "Tabs",
  },
  "full-page-screenshots": {
    label: "Full-page screenshots",
    page: "Screenshots",
    section: "Clipboard",
  },
  "screenshot-tools": {
    label: "Screenshots",
    page: "Screenshots",
    section: "Clipboard",
  },
  "quick-bookmark": {
    label: "Quick Bookmark",
    page: "Quick Bookmark",
    section: "Bookmarks",
  },
  "media-controls": {
    label: "Media controls",
    page: "Media controls",
    section: "Media",
  },
  "tab-discarder": {
    label: "Tab Discarder",
    page: "Tab Discarder",
    section: "Tabs",
  },
  "performance-monitor": {
    label: "Performance",
    page: "Performance",
    section: "Performance",
  },
  "link-opening-rules": {
    label: "Link opening rules",
    page: "Link opening rules",
  },
  "middle-click-search": {
    label: "Middle-click search",
    page: "Middle-click search",
  },
  "unicode-domain-warning": {
    label: "Unicode domain warning",
    page: "Unicode domain warning",
  },
  "rdp-tools": { label: "RDP download helper", page: "RDP download helper" },
  "playlist-duration": {
    label: "YouTube playlist duration",
    page: "",
    section: "Media",
  },
} as const;

export type PopupTool = keyof typeof popupTools;
export type PopupPresentation = "compact" | "expanded";
export type PopupModes = Partial<Record<PopupTool, PopupPresentation>>;

export function isPopupTool(id: string): id is PopupTool {
  return Object.hasOwn(popupTools, id);
}

export function popupToolSection(id: PopupTool) {
  const tool = popupTools[id];
  return "section" in tool ? tool.section : undefined;
}

export function isContextualTool(id: PopupTool) {
  return (
    id === "playlist-duration" ||
    id === "rdp-tools" ||
    id === "link-opening-rules" ||
    id === "middle-click-search" ||
    id === "unicode-domain-warning"
  );
}

export function popupPresentation(id: PopupTool, modes: PopupModes) {
  return modes[id] ?? (id === "playlist-duration" ? "expanded" : "compact");
}

export function hasPopupPresentation(id: PopupTool) {
  return id !== "full-page-screenshots" && id !== "quick-bookmark";
}
