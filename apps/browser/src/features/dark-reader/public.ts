export { registerDarkReader } from "./adapters/menu";
export {
  toggleSiteDark,
  setSiteDark,
  automaticDarkMatches,
  registerDarkStart,
  automaticDarkSettingChanged,
  registerAutomaticDarkReader,
} from "./adapters/automatic-worker";
export {
  automaticDarkReaderEnabled,
  saveAutomaticDarkSetting,
} from "./adapters/automatic-settings";
export { loadRepairs, saveRepairs } from "./adapters/repairs";
export {
  properties as styleProperties,
  colors as styleColors,
  validateRepairs,
} from "./domain/repairs";
export { siteStyle } from "./domain/sites";
