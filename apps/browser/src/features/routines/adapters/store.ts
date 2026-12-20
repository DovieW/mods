import { blank, browserLibrary, listed, type Saved } from "../domain/library";

const librarySlot = "mods.routines.v1";
const indexKey = "mods.routines.index.v1";

export async function readLibrary(): Promise<Saved> {
  if (chrome.extension.inIncognitoContext) throw Error("Use a regular window.");
  const saved = (await chrome.storage.local.get(librarySlot))[librarySlot] as
    Saved | undefined;
  const data = saved ?? blank();
  browserLibrary(data);
  return data;
}
export async function updateLibrary(
  change: (data: Saved) => void | Promise<void>,
) {
  return navigator.locks.request(librarySlot, async () => {
    const data = await readLibrary();
    await change(data);
    await chrome.storage.local.set({
      [librarySlot]: data,
      [indexKey]: listed(data),
    });
    return data;
  });
}
export async function paletteRoutines() {
  if (chrome.extension.inIncognitoContext) return [];
  const index = (await chrome.storage.local.get(indexKey))[indexKey] as
    ReturnType<typeof listed> | undefined;
  return index ?? listed(blank());
}
export function watchLibrary(refresh: () => void) {
  const changed = (changes: Record<string, unknown>) => {
    if (librarySlot in changes) refresh();
  };
  chrome.storage.local.onChanged.addListener(changed);
  return () => {
    chrome.storage.local.onChanged.removeListener(changed);
  };
}
