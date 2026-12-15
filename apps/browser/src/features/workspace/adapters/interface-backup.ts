import * as z from "zod/mini";
import { importPreferences } from "./preferences";

const interfaceBackup = z.object({
  version: z.literal(1),
  preferences: z.record(z.string(), z.unknown()),
});

export async function importInterfaceBackup(text: string): Promise<void> {
  const parsed = interfaceBackup.safeParse(JSON.parse(text));
  if (!parsed.success) throw Error("Invalid settings backup.");
  await importPreferences(parsed.data.preferences);
}
