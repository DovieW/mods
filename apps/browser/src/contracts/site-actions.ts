export const siteActions = {
  "dark-never": [
    "Exclude this site from dark mode",
    "Dark mode",
    "dark reader light theme disable never blacklist",
  ],
  "dark-always": [
    "Include this site in dark mode",
    "Dark mode",
    "dark reader enable always force darken whitelist",
  ],
  "dark-auto": [
    "Use automatic dark mode on this site",
    "Dark mode",
    "dark reader reset remove exclusion inclusion default",
  ],
  "playback-exclude": [
    "Exclude this site from Playback Speed",
    "Playback Speed",
    "disable video shortcuts blacklist",
  ],
  "playback-allow": [
    "Include this site in Playback Speed",
    "Playback Speed",
    "enable video shortcuts allow whitelist",
  ],
  "highlight-exclude": [
    "Exclude this site from selection highlighting",
    "Selection highlighting",
    "disable selected text blacklist",
  ],
  "highlight-allow": [
    "Include this site in selection highlighting",
    "Selection highlighting",
    "enable selected text allow whitelist",
  ],
  "middle-native": [
    "Exclude this site from middle-click search",
    "Middle-click search",
    "disable native wheel lookup blacklist",
  ],
  "middle-inherit": [
    "Include this site in middle-click search",
    "Middle-click search",
    "enable wheel lookup allow whitelist",
  ],
  "discard-protect": [
    "Exclude this site from automatic tab discard",
    "Tab Discarder",
    "never unload idle timer protect keep awake",
  ],
  "discard-reset": [
    "Remove quick discard protection for this site",
    "Tab Discarder",
    "include allow unload idle timer reset",
  ],
} as const;
export type SiteAction = keyof typeof siteActions;
export function siteGroup(action: SiteAction) {
  return action.startsWith("playback-") ? "Media" : "Tabs";
}
