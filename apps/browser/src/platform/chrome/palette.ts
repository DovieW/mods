import {
  isBookmarkScope,
  type BookmarkScope,
} from "../../contracts/quick-bookmark";

export async function consumePaletteRequest(extraKeys: string[]) {
  const keys = ["mods.palette.open", ...extraKeys];
  const value = await chrome.storage.session.get(keys);
  if (Object.keys(value).length) await chrome.storage.session.remove(keys);
  const request: unknown = value["mods.palette.open"];
  const palette: boolean | BookmarkScope | "history-search" =
    isBookmarkScope(request) || request === "history-search"
      ? request
      : request === true;
  return { palette, extra: value };
}

export async function checkLauncher(): Promise<boolean> {
  const r: unknown = await chrome.runtime.sendMessage({
    type: "mods.launcher.authorize",
  });
  return !!r && typeof r === "object" && "ok" in r && r.ok === true;
}
