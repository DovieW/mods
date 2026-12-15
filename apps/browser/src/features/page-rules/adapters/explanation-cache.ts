import { readEditingProfile } from "../../../platform/storage/settings-profiles";
import { aiDataTransaction } from "../../../platform/storage/ai-data";
export type SavedExplanation = {
  id: string;
  profile: string;
  text: string;
  time: number;
};
export async function readExplanation(id: string) {
  return await aiDataTransaction(
    "results",
    "readonly",
    (table): IDBRequest<SavedExplanation | undefined> =>
      table.get(id) as IDBRequest<SavedExplanation | undefined>,
  );
}
export async function recordExplanation(entry: SavedExplanation) {
  await navigator.locks.request("mods-script-explanations", async () => {
    await aiDataTransaction("results", "readwrite", (table) =>
      table.put(entry),
    );
    const keys = await aiDataTransaction("results", "readonly", (table) =>
      table.index("time").getAllKeys(),
    );
    for (const key of keys.slice(0, Math.max(0, keys.length - 500))) {
      await aiDataTransaction("results", "readwrite", (table) =>
        table.delete(key),
      );
    }
  });
}
export async function clearExplanations() {
  const profile = (await readEditingProfile())?.id ?? "personal";
  await navigator.locks.request("mods-script-explanations", async () => {
    const rows = await aiDataTransaction(
      "results",
      "readonly",
      (table): IDBRequest<SavedExplanation[]> =>
        table.getAll() as IDBRequest<SavedExplanation[]>,
    );
    for (const { id } of rows.filter((row) => row.profile === profile)) {
      await aiDataTransaction("results", "readwrite", (table) =>
        table.delete(id),
      );
    }
  });
}
