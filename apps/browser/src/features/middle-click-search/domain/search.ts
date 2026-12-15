export const origins = ["http://*/*", "https://*/*"];
export const engines = {
  Google: "https://www.google.com/search?q=%s",
  DuckDuckGo: "https://duckduckgo.com/?q=%s",
  Bing: "https://www.bing.com/search?q=%s",
  Brave: "https://search.brave.com/search?q=%s",
} as const;
const siteRule = z.object({
  ...scopeFields,
  id: z.uuid(),
  mode: z.literal(["inherit", "foreground", "background", "native"]),
  template: z.string().check(z.maxLength(1000)),
});
export type SearchSiteRule = z.infer<typeof siteRule>;
export const maxSearchSiteRules = 48;
export const searchSiteModes = [
  ["inherit", "Use my default tab behavior"],
  ["foreground", "Switch to the result"],
  ["background", "Keep the current tab active"],
  ["native", "Use the site's middle-click behavior"],
] as const;

export const defaults = {
  enabled: false,
  template: engines.Google as string,
  foreground: true,
  alwaysSearch: false,
  clearSelection: true,
  rules: [] as SearchSiteRule[],
};

export function webUrl(value: string) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    return url;
  } catch {
    return;
  }
}

export function validTemplate(template: string) {
  const url = webUrl(template.replaceAll("%s", "browser-mods-query"));
  return (
    template.length <= 1000 &&
    /^https?:\/\/[^/?#]+[/?#]/i.test(template) &&
    template.includes("%s") &&
    !!url &&
    !url.hostname.includes("browser-mods-query")
  );
}

export function normalizeSearchSiteRule(value: unknown) {
  const parsed = siteRule.safeParse(value);
  if (!parsed.success || parsed.data.scope === "any") return;
  const rule = normalizeScope(parsed.data);
  if (rule && (!rule.template || validTemplate(rule.template))) return rule;
}

function readSiteRules(value: unknown) {
  const rules = new Map<string, SearchSiteRule>();
  if (Array.isArray(value)) {
    for (const item of value.slice(0, maxSearchSiteRules) as unknown[]) {
      const rule = normalizeSearchSiteRule(item);
      if (rule) rules.set(rule.id, rule);
    }
  }
  return [...rules.values()];
}

export function preferences(value: unknown): typeof defaults {
  if (!value || typeof value !== "object") return { ...defaults };
  const input = value as Partial<Record<keyof typeof defaults, unknown>>;
  return {
    enabled: input.enabled === true,
    template:
      typeof input.template === "string" && validTemplate(input.template)
        ? input.template
        : defaults.template,
    foreground: input.foreground !== false,
    alwaysSearch: input.alwaysSearch === true,
    clearSelection: input.clearSelection !== false,
    rules: readSiteRules(input.rules),
  };
}

export function settingsForPage(settings: typeof defaults, page: URL) {
  let match: SearchSiteRule | undefined;
  let rank = -1;
  for (const rule of settings.rules) {
    const specificity = scopeSpecificity(rule);
    if (specificity > rank && matchesScope(rule, page)) {
      rank = specificity;
      match = rule;
    }
  }
  if (!settings.enabled || !match) return settings;
  return {
    ...settings,
    enabled: match.mode !== "native",
    template: match.template || settings.template,
    foreground:
      match.mode === "inherit"
        ? settings.foreground
        : match.mode === "foreground",
  };
}

export function searchUrl(selection: string, settings: typeof defaults) {
  const text = selection.trim();
  if (!text || text.length > 8000) return;
  if (!settings.alwaysSearch && !/[\s\\]/.test(text)) {
    const explicit = /^https?:\/\//i.test(text);
    const url = webUrl(explicit ? text : `https://${text}`);
    if (
      url &&
      (explicit ||
        /^(?:localhost|(?:[\w-]+\.)+[a-z]{2,63}|(?:\d{1,3}\.){3}\d{1,3}|\[[a-f\d:]+\])$/i.test(
          url.hostname,
        ))
    )
      return url.href;
  }
  return webUrl(
    settings.template.replaceAll(
      "%s",
      encodeURIComponent(
        new TextDecoder().decode(new TextEncoder().encode(text)),
      ),
    ),
  )?.href;
}
import * as z from "zod/mini";
import {
  matchesScope,
  normalizeScope,
  scopeFields,
  scopeSpecificity,
} from "../../../core/rules/scope";
