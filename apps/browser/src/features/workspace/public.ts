export { openPalette, tryCenteredPalette } from "./adapters/launcher";
export {
  readPreferences,
  readScreenshotLabelStyle,
  watchPreferences,
} from "./adapters/preferences";
export { actionSection } from "./domain/preferences";
export { authorizeLauncher } from "./adapters/authorization";
export { savePreference } from "./adapters/preferences";
export { testUrl } from "./adapters/rule-preview";
export {
  optionsHash,
  settings,
  searchSettings,
  settingsHelp,
  settingsPage,
  settingsPages,
  type SettingsPage,
} from "./domain/settings-catalog";
export { registerRulesMenu } from "./adapters/rule-menu";
