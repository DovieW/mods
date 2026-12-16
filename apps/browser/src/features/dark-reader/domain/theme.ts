export const defaults = {
  engine: "dynamicTheme",
  mode: 1 as 0 | 1,
  brightness: 100,
  contrast: 100,
  grayscale: 0,
  sepia: 0,
  useFont: false,
  fontFamily: "Open Sans",
  textStroke: 0,
  darkSchemeBackgroundColor: "#181a1b",
  darkSchemeTextColor: "#e8e6e3",
  lightSchemeBackgroundColor: "#dcdad7",
  lightSchemeTextColor: "#181a1b",
  scrollbarColor: "auto",
  selectionColor: "auto",
  styleSystemControls: true,
};
export type Theme = typeof defaults;
export type Rule = {
  site: string;
  source?: "manual" | "imported";
  action: "always" | "never" | "inherit";
  theme?: Theme | undefined;
};
export type Preferences = {
  theme: Theme;
  rules: Rule[];
  listedOnly: boolean;
  detect: boolean;
  notice: boolean;
  protectNew: boolean;
  learn: boolean;
};
export const limit = 512;
export function pattern(value: unknown) {
  if (typeof value !== "string") return;
  const site = value.trim().toLowerCase();
  const host = site.replace(/^\*\./, "");
  if (
    !host ||
    host.length > 253 ||
    !host.split(".").every((part) => /^[a-z0-9_-]{1,63}$/.test(part)) ||
    URL.parse("https://" + host)?.hostname !== host
  )
    return;
  return site;
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
export function theme(value: unknown, base = defaults): Theme {
  const obj = record(value);
  const result = { ...base };
  if (obj.engine === "cssFilter" || obj.engine === "dynamicTheme")
    result.engine = obj.engine;
  if (obj.mode === 0 || obj.mode === 1) result.mode = obj.mode;
  for (const key of [
    "brightness",
    "contrast",
    "grayscale",
    "sepia",
    "textStroke",
  ] as const) {
    const v = obj[key];
    if (
      typeof v === "number" &&
      Number.isFinite(v) &&
      v >= 0 &&
      v <=
        (key === "textStroke"
          ? 1
          : key === "brightness" || key === "contrast"
            ? 200
            : 100)
    )
      result[key] = v;
  }
  for (const key of ["useFont", "styleSystemControls"] as const)
    if (typeof obj[key] === "boolean") result[key] = obj[key];
  if (
    typeof obj.fontFamily === "string" &&
    /^[\p{L}\p{N} _-]{1,90}$/u.test(obj.fontFamily)
  )
    result.fontFamily = obj.fontFamily;
  for (const key of [
    "darkSchemeBackgroundColor",
    "darkSchemeTextColor",
    "lightSchemeBackgroundColor",
    "lightSchemeTextColor",
    "scrollbarColor",
    "selectionColor",
  ] as const) {
    const v = obj[key];
    if (
      typeof v === "string" &&
      (/^#[0-9a-f]{6}$/i.test(v) ||
        ((key === "selectionColor" || key === "scrollbarColor") &&
          (v === "auto" || v === "")))
    )
      result[key] = v;
  }
  return result;
}
export function preferences(value: unknown): Preferences {
  const obj = record(value);
  const rules: Rule[] = [];
  if (Array.isArray(obj.rules))
    for (const raw of obj.rules.slice(0, limit)) {
      const item = record(raw),
        site = pattern(item.site),
        action = item.action;
      if (
        site &&
        (action === "always" || action === "never" || action === "inherit")
      )
        rules.push({
          site,
          action,
          ...(item.source === "imported" || item.source === "manual"
            ? { source: item.source }
            : {}),
          ...(item.theme ? { theme: theme(item.theme) } : {}),
        });
    }
  return {
    theme: theme(obj.theme),
    rules,
    listedOnly: obj.listedOnly === true,
    detect: obj.detect !== false,
    notice: obj.notice !== false,
    protectNew: obj.protectNew !== false,
    learn: obj.learn !== false,
  };
}
export function resolveTheme(
  p: Preferences,
  host: string,
  automatic: boolean,
  forced: boolean,
  excluded: boolean,
) {
  let matched = false;
  let action: Rule["action"] = "inherit",
    chosen = p.theme,
    priority = 0,
    colorPriority = 0;
  for (const rule of p.rules) {
    const name = rule.site.replace(/^\*\./, "");
    if (host !== name && !host.endsWith("." + name)) continue;
    matched = true;
    const rank = name.length * 2 + Number(rule.site === host);
    if (rank > priority && rule.action !== "inherit") {
      action = rule.action;
      priority = rank;
    }
    if (rank > colorPriority && rule.theme) {
      chosen = rule.theme;
      colorPriority = rank;
    }
  }
  const always = forced || action === "always";
  return {
    allowed:
      !excluded &&
      (forced ||
        (automatic && action !== "never" && (!p.listedOnly || always))),
    learn:
      automatic &&
      p.learn &&
      !forced &&
      !excluded &&
      !matched &&
      !p.listedOnly &&
      chosen.mode === 1,
    force: always || !p.detect,
    notice: p.notice && !always,
    theme: chosen,
  };
}
export function filterValue(t: Theme) {
  return [
    t.mode === 1 ? "invert(1) hue-rotate(180deg)" : "",
    "brightness(" + String(t.brightness) + "%)",
    "contrast(" + String(t.contrast) + "%)",
    "grayscale(" + String(t.grayscale) + "%)",
    "sepia(" + String(t.sepia) + "%)",
  ]
    .join(" ")
    .trim();
}
