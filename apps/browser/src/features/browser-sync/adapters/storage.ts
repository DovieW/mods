import { report } from "../domain/report";

export async function usage() {
  const sync = chrome.storage.sync;
  const keys =
    typeof sync.getKeys === "function"
      ? await sync.getKeys()
      : Object.keys(await sync.get(null));
  const units = [];
  for (let i = 0; i < keys.length; i += 16) {
    units.push(
      ...(await Promise.all(
        keys
          .slice(i, i + 16)
          .map(async (key) => ({ key, bytes: await sync.getBytesInUse(key) })),
      )),
    );
  }
  return report(
    units,
    await sync.getBytesInUse(null),
    {
      capacity: sync.QUOTA_BYTES,
      perItem: sync.QUOTA_BYTES_PER_ITEM,
      items: sync.MAX_ITEMS,
    },
    Date.now(),
  );
}
export function watch(change: () => void) {
  chrome.storage.sync.onChanged.addListener(change);
  return () => {
    chrome.storage.sync.onChanged.removeListener(change);
  };
}
export function download(data: Awaited<ReturnType<typeof usage>>) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  a.download = "browser-mods-sync-usage.json";
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
  }, 1000);
}
