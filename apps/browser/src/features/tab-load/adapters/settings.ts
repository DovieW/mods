import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { loadSettingsKey, readLoadSettings } from "../domain/settings";

export async function getLoadSettings(edit = editorProfile()) {
  return readLoadSettings(
    (await readSettings("local", loadSettingsKey, edit))[loadSettingsKey],
  );
}

export async function saveLoadSettings(
  value: ReturnType<typeof readLoadSettings>,
  edit?: string,
) {
  await writeSettings(
    "local",
    {
      [loadSettingsKey]: readLoadSettings(value),
    },
    edit,
  );
}
