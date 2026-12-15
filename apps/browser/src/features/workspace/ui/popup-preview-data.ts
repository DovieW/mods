import type { PopupData } from "../adapters/popup-data";
import type { PopupTool } from "../domain/popup-tools";

export const popupExamples: Record<PopupTool, PopupData> = {
  "tab-switching": {
    summary: "All browser windows",
    details: ["Fresh switch after 1.5 seconds"],
  },
  "full-page-screenshots": { summary: "" },
  "screenshot-tools": { summary: "Copy the visible page" },
  "quick-bookmark": { summary: "Save this page or find a bookmark" },
  "media-controls": {
    summary: "2 playing audio",
    media: [
      { id: 1, title: "Design podcast", muted: false },
      { id: 2, title: "Studio playlist", muted: true },
    ],
  },
  "tab-discarder": { summary: "12 loaded · 3 discarded", host: "example.com" },
  "performance-monitor": {
    summary: "Recording · System CPU 24% · 8.1 GiB RAM available",
    details: ["Chrome CPU 9%", "Last sample 10:30 AM"],
    recorderAction: "pause",
  },
  "link-opening-rules": {
    summary: "2 matching rules",
    details: [
      "example.com · New tab in the background",
      "docs.example.com · Current tab",
    ],
  },
  "middle-click-search": {
    summary: "DuckDuckGo · Available on this page",
    middleClick: { enabled: true, granted: true },
  },
  "unicode-domain-warning": {
    summary: "日本語.jp",
    details: ["Warning on", "Punycode xn--wgv71a119e.jp"],
  },
  "rdp-tools": {
    summary: "Automatic download on",
    rdpEnabled: true,
    details: ["Desktop Workstation"],
  },
  "playlist-duration": {
    summary: "",
    playlist: { list: "example-playlist", page: "playlist" },
  },
};
