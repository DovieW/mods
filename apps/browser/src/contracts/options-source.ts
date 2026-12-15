import type { Tab } from "./browser";

export type OptionsSourceTab = Pick<
  Tab,
  "id" | "url" | "windowId" | "incognito"
>;

export function pageScriptsHandoffKey(id: number) {
  return `mods.ui.pageScripts.${id}`;
}
