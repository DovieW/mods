import * as z from "zod/mini";

const extensionId = z.string().check(z.regex(/^[a-p]{32}$/));
const states = z.record(extensionId, z.boolean());
const profiles = z.object({
  name: z.string().check(z.minLength(1), z.maxLength(80)),
  states,
});
export type Profile = z.infer<typeof profiles>;
export type Installed = Pick<
  chrome.management.ExtensionInfo,
  "id" | "name" | "enabled" | "mayDisable" | "mayEnable" | "disabledReason"
>;
export type Change = {
  id: string;
  name: string;
  before: boolean;
  after: boolean;
};

export function parseStates(raw: unknown) {
  const value = states.safeParse(raw);
  return value.success && Object.keys(value.data).length <= 128
    ? value.data
    : undefined;
}

export function parseProfile(raw: unknown) {
  const value = profiles.safeParse(raw);
  return value.success && parseStates(value.data.states)
    ? value.data
    : undefined;
}

export function mayChange(
  item: Installed,
  after: boolean,
  protectedIds: Set<string>,
) {
  if (after) return item.mayEnable !== false;
  return item.mayDisable && !protectedIds.has(item.id);
}

export function planChanges(
  items: Installed[],
  desired: Record<string, boolean>,
  protectedIds: Set<string>,
  bulk: boolean,
) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const changes: Change[] = [];
  const skipped: string[] = [];
  for (const [id, after] of Object.entries(desired)) {
    const item = byId.get(id);
    if (!item) {
      skipped.push(`Missing extension (${id})`);
      continue;
    }
    if (item.enabled === after) continue;
    if (
      !mayChange(item, after, protectedIds) ||
      (bulk && after && item.disabledReason === "permissions_increase")
    ) {
      skipped.push(item.name);
      continue;
    }
    changes.push({ id, name: item.name, before: item.enabled, after });
  }
  return { changes, skipped };
}
