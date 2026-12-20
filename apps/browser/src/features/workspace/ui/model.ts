import type { BookmarkPlacement } from "../../../contracts/quick-bookmark";
import type { ModIconName } from "../../../ui/mod-icon-names";

export type Result = {
  id: string;
  label: string;
  icon: ModIconName;
  bookmark?: { id: string; folder: boolean };
  description?: string;
  detail?: string;
  group: string;
  key?: string;
  setting?: string;
  searchEntry?: (typeof import("../domain/settings-catalog").settings)[number];
  run: (placement?: BookmarkPlacement) => Promise<unknown>;
  newWindow?: () => Promise<unknown>;
  stay?: boolean;
};

export const workflows = [
  "Routines",
  "Tabs & windows",
  "Bookmarks & reading",
  "Clipboard & capture",
  "Media",
  "Web tools",
  "Performance",
] as const;

export {
  defaultOptionsPage,
  featureRoutes,
  optionsHash,
  optionsRoute,
  isSettingsPage,
  currentSettingsName,
  settings,
  searchSettings,
  settingsPage,
  type SettingsPage,
} from "../domain/settings-catalog";

export function workflow(action: Result) {
  if (action.id === "go-home" || action.id === "page-scripts")
    return "Web tools";
  if (action.group === "Bookmarks") return "Bookmarks & reading";
  if (action.group === "Clipboard") return "Clipboard & capture";
  if (action.group === "Media") return "Media";
  if (action.group === "Tabs") return "Tabs & windows";
  return action.group;
}
