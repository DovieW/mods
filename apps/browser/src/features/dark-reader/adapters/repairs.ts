import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  readRepairs,
  repairKey,
  validateRepairs,
  type Repair,
} from "../domain/repairs";
import { siteStyle } from "../domain/sites";

export async function loadRepairs(edit = editorProfile()) {
  return readRepairs((await readSettings("local", repairKey, edit))[repairKey]);
}
export async function saveRepairs(
  host: string,
  rules: Repair[],
  edit = editorProfile(),
) {
  if (!siteStyle(host)) throw Error("No built-in style for this site.");
  const all = await loadRepairs(edit);
  if (rules.length) all[host] = validateRepairs(rules);
  else Reflect.deleteProperty(all, host);
  await writeSettings("local", { [repairKey]: all }, edit);
}
