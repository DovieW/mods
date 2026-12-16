import {
  limit,
  pattern,
  record,
  theme,
  type Preferences,
  type Rule,
  type Theme,
} from "./theme";

export function importDarkReader(raw: unknown, current: Preferences) {
  const data = record(raw);
  if (
    !Object.keys(record(data.theme)).length ||
    typeof data.enabled !== "boolean" ||
    (!Array.isArray(data.disabledFor) && !Array.isArray(data.siteList))
  )
    throw Error("Choose a Dark Reader settings JSON export.");
  const warnings = new Set<string>();
  function appearance(rawTheme: unknown, base?: Theme) {
    const obj = record(rawTheme);
    if (obj.stylesheet) warnings.add("Custom CSS is skipped.");
    const parsed = theme(obj, base);
    for (const key of Object.keys(parsed) as (keyof Theme)[])
      if (key in obj && obj[key] !== parsed[key])
        warnings.add(
          "Unsupported theme values use defaults or the base theme (" +
            key +
            ").",
        );
    return parsed;
  }
  const global = appearance(data.theme);
  const rules = new Map<string, Rule>();
  let skipped = 0;
  function add(entries: unknown, action: Rule["action"], custom?: Theme) {
    if (entries === undefined) return;
    if (!Array.isArray(entries)) throw Error("Invalid site list.");
    for (const entry of entries) {
      const site = pattern(entry);
      if (!site) {
        skipped++;
        continue;
      }
      const previous = rules.get(site);
      rules.set(site, {
        ...previous,
        source: "imported",
        site,
        action: action === "inherit" && previous ? previous.action : action,
        ...(custom ? { theme: custom } : {}),
      });
    }
  }
  const listedOnly =
    data.enabledByDefault === false || data.applyToListedOnly === true;
  add(
    data.enabledFor ?? (listedOnly ? data.siteList : data.siteListEnabled),
    "always",
  );
  add(
    data.disabledFor ?? (listedOnly ? data.siteListEnabled : data.siteList),
    "never",
  );
  for (const group of ["presets", "customThemes"]) {
    const list = data[group];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw Error("Invalid custom themes.");
    for (const entry of list) {
      const item = record(entry);
      add(item.url ?? item.urls, "inherit", appearance(item.theme, global));
    }
  }
  if (record(data.automation).enabled)
    warnings.add("Scheduled activation is skipped.");
  if (skipped)
    warnings.add(
      String(skipped) +
        " unsupported site patterns skipped. Review the list before applying.",
    );
  const imported = [...rules.values()];
  let kept = 0;
  for (const rule of current.rules) {
    if (rules.has(rule.site)) kept++;
    rules.set(rule.site, rule);
  }
  if (rules.size > limit)
    throw Error("This import exceeds the 512 site limit. No settings changed.");
  const settings = {
    ...current,
    theme: global,
    listedOnly,
    detect: data.detectDarkTheme !== false,
    rules: [...rules.values()],
  };
  return {
    settings,
    enabled: data.enabled,
    kept,
    imported,
    warnings: [...warnings],
  };
}
