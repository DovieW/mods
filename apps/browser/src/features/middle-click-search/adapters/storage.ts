import {
  writeSettings,
  readEditingProfile,
  readSettings,
} from "../../../platform/storage/settings-profiles";
import {
  maxSearchSiteRules,
  normalizeSearchSiteRule,
  preferences,
} from "../domain/search";
export const settingsKey = "mods.middleClickSearch.v1";
export const scopeKey = "mods.middleClickSearch.active.v1";

export async function readSearchSettings(edit?: string) {
  return preferences(
    (await readSettings("local", settingsKey, edit))[settingsKey],
  );
}
export async function searchOnSite(host: string, mode: "native" | "inherit") {
  const edit = (await readEditingProfile())?.id;
  const settings = await readSearchSettings(edit);
  const existing = settings.rules.find(
    (r) =>
      r.scope === "domain" &&
      r.source === host &&
      !r.subdomains &&
      !r.exceptions.length,
  );
  const rule = normalizeSearchSiteRule(
    existing
      ? { ...existing, mode }
      : {
          id: crypto.randomUUID(),
          mode,
          scope: "domain",
          source: host,
          subdomains: false,
          exceptions: [],
          template: "",
        },
  );
  if (!rule) throw Error("Invalid search rule");
  const rules = [rule, ...settings.rules.filter((r) => r !== existing)];
  if (rules.length > maxSearchSiteRules) throw Error("Check search rule limit");
  await writeSettings("local", { [settingsKey]: { ...settings, rules } }, edit);
}
