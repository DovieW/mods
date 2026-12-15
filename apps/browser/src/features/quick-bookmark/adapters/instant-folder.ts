import {
  editorProfile,
  hasProfiles,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { permission, readBookmarkLibrary } from "./library";

const key = "mods.instantBookmark.folder.v1";

export async function readInstantFolder(edit?: string) {
  const value: unknown = (await readSettings("local", key, edit))[key];
  return typeof value === "string" && value.length <= 100 ? value : "";
}

export const instantFolder = {
  async read() {
    const [library, id] = await Promise.all([
      readBookmarkLibrary(),
      readInstantFolder(editorProfile()),
    ]);
    return { folders: library?.items.filter((item) => !item.url), id };
  },
  allow: () => chrome.permissions.request(permission),
  async save(id: string) {
    if (id === "") {
      if (await hasProfiles()) await writeSettings("local", { [key]: "" });
      else await chrome.storage.local.remove(key);
      return;
    }
    if (!(await chrome.permissions.contains(permission)))
      throw Error("Allow bookmarks access to choose a folder.");
    const [folder] = await chrome.bookmarks.get(id).catch(() => []);
    if (
      !folder ||
      folder.url ||
      folder.unmodifiable ||
      folder.parentId === undefined
    )
      throw Error("This folder is unavailable. Choose another folder.");
    await writeSettings("local", { [key]: id });
  },
};
