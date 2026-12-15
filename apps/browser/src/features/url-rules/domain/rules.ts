import {
  compareProfileRank,
  profileRank,
  ruleListLimit,
  type ProfileRank,
} from "../../../core/settings-profiles/model";
import * as z from "zod/mini";
import {
  escapeRegex as re,
  httpUrl,
  matchesScope as matches,
  normalizeScope,
  scopeFields,
  scopeRegex,
  scopeSpecificity as specificity,
} from "../../../core/rules/scope";
export { originPattern } from "../../../core/rules/scope";

export const maxNavigationRules = 50;
export const scopes = {
  exact: "Exact URL",
  prefix: "URL prefix",
  domain: "Domain",
  any: "All websites",
} as const;
export type UrlScope = keyof typeof scopes;

const base = {
  enabled: z.boolean(),
  onActivate: z.optional(z.boolean()),
  linksOnly: z.optional(z.boolean()),
  ...scopeFields,
  scope: z.literal(["exact", "prefix", "domain", "any"]),
};
const draftSchema = z.discriminatedUnion("kind", [
  z.object({
    ...base,
    kind: z.literal("title"),
    title: z.string().check(z.maxLength(240)),
  }),
  z.object({
    ...base,
    kind: z.literal("favicon"),
    iconUrl: z.string().check(z.maxLength(2_048)),
  }),
  z.object({
    ...base,
    kind: z.literal("redirect"),
    destination: z.string().check(z.maxLength(2_048)),
  }),
  z.object({
    ...base,
    kind: z.literal("strip"),
    query: z.literal(["names", "prefixes", "all"]),
    names: z.array(z.string()).check(z.maxLength(24)),
    keep: z.array(z.string()).check(z.maxLength(24)),
  }),
  z.object({
    ...base,
    kind: z.literal("loadOnRestore"),
    scope: z.literal(["exact", "prefix", "domain"]),
    onActivate: z.optional(z.literal(false)),
    linksOnly: z.optional(z.literal(false)),
  }),
]);
export type NavigationRuleDraft = z.infer<typeof draftSchema>;
export type NavigationRule = NavigationRuleDraft & { id: string } & ProfileRank;
export type UrlRuleRun = { started: number; queued: number; skipped: number };
export type UrlRuleReply = { ok: true; run?: UrlRuleRun } | { error: string };

export function requiresSiteAccess<T extends NavigationRuleDraft>(
  rule: T,
): rule is Exclude<T, { kind: "loadOnRestore" }> {
  return rule.kind !== "loadOnRestore";
}

export function restoreExemptionMatcher(rules: NavigationRuleDraft[]) {
  const exemptions = rules.filter(
    (rule) => rule.enabled && rule.kind === "loadOnRestore",
  );
  return (url: URL) => exemptions.some((rule) => matches(rule, url));
}

export function putNavigationRule(
  rules: NavigationRule[],
  rule: NavigationRuleDraft,
  id: string,
) {
  const index = rules.findIndex((saved) => saved.id === id);
  const entry = { ...rule, id };
  return index >= 0 ? rules.with(index, entry) : [...rules, entry];
}

export function normaliseRule(value: unknown): NavigationRuleDraft | undefined {
  const parsed = draftSchema.safeParse(value);
  if (!parsed.success) return;
  const rule = normalizeScope(parsed.data);
  if (!rule) return;
  if (rule.kind === "loadOnRestore") return rule;
  if (rule.linksOnly) {
    if (
      rule.scope === "any" ||
      rule.kind === "title" ||
      rule.kind === "favicon"
    )
      return;
    rule.onActivate = false;
  }
  if (rule.kind === "title") {
    const title = rule.title.trim();
    if (!title || rule.scope === "any") return;
    return { ...rule, title, onActivate: false };
  }
  if (rule.kind === "favicon") {
    const icon = httpUrl(rule.iconUrl.trim());
    if (!icon || icon.username || icon.password || rule.scope === "any") return;
    return { ...rule, iconUrl: icon.href, onActivate: false };
  }
  if (rule.kind === "redirect") {
    const target = httpUrl(rule.destination.trim());
    if (!target || rule.scope === "any") return;
    rule.destination = target.href;
    return rule;
  }
  if (rule.query === "all") return { ...rule, names: [], keep: [] };
  const names = [
    ...new Set(rule.names.map((name) => name.trim()).filter(Boolean)),
  ];
  const keep = [
    ...new Set(rule.keep.map((name) => name.trim()).filter(Boolean)),
  ];
  if (
    ![...names, ...keep].every((name) => /^[\w.~-]{1,64}$/.test(name)) ||
    !names.some((name) => !keep.includes(name))
  )
    return;
  return { ...rule, names, keep: rule.query === "prefixes" ? [] : keep };
}

export function readNavigationRules(value: unknown): NavigationRule[] {
  if (!Array.isArray(value)) return [];
  const rules = new Map<string, NavigationRule>();
  for (const item of value.slice(
    0,
    ruleListLimit(value as unknown[], maxNavigationRules),
  ) as unknown[]) {
    if (
      !item ||
      typeof item !== "object" ||
      !("id" in item) ||
      typeof item.id !== "string" ||
      !/^[a-f\d-]{36}$/.test(item.id)
    )
      continue;
    const rule = normaliseRule(item);
    if (rule && !rules.has(item.id))
      rules.set(item.id, { ...rule, id: item.id, ...profileRank(item) });
  }
  return [...rules.values()];
}

export function orderedRules<T extends NavigationRuleDraft & ProfileRank>(
  rules: T[],
) {
  return rules
    .filter((rule) => rule.enabled)
    .sort(
      (left, right) =>
        Number(right.kind === "redirect") - Number(left.kind === "redirect") ||
        compareProfileRank(left, right) ||
        specificity(right) - specificity(left),
    );
}

function removedNames(rule: Extract<NavigationRuleDraft, { kind: "strip" }>) {
  return rule.names.filter((name) => !rule.keep.includes(name));
}

function clean(
  url: URL,
  rule: Extract<NavigationRuleDraft, { kind: "strip" }>,
) {
  if (!url.search) return url.href;
  const next = new URL(url.href);
  const remove = new Set(removedNames(rule));
  next.search =
    rule.query === "all"
      ? ""
      : url.search
          .slice(1)
          .split("&")
          .filter((param) => {
            const name = param.split("=", 1)[0] ?? "";
            return rule.query === "prefixes"
              ? !rule.names.some((prefix) => name.startsWith(prefix))
              : !remove.has(name);
          })
          .join("&");
  return next.href;
}

export function nextNavigationStep<T extends NavigationRuleDraft>(
  ordered: readonly T[],
  current: URL,
) {
  for (const rule of ordered) {
    if (
      (rule.kind !== "redirect" && rule.kind !== "strip") ||
      !matches(rule, current)
    )
      continue;
    const href =
      rule.kind === "redirect" ? rule.destination : clean(current, rule);
    if (href !== current.href) return { href, rule };
  }
}

export function matchingTitle(rules: NavigationRuleDraft[], url: URL) {
  return orderedRules(rules)
    .filter((rule) => rule.kind === "title")
    .find((rule) => matches(rule, url))?.title;
}

export function matchingFavicon(rules: NavigationRuleDraft[], url: URL) {
  return orderedRules(rules)
    .filter((rule) => rule.kind === "favicon")
    .find((rule) => matches(rule, url))?.iconUrl;
}

export const maxPreviewHops = 16;

export function previewNavigation(rules: NavigationRuleDraft[], raw: string) {
  const url = httpUrl(raw.trim());
  if (!url) return;
  const order = orderedRules(rules).filter((rule) => !rule.linksOnly);
  const seen = new Set<string>();
  let href = url.href;
  // Chrome bounds redirect chains. Refuse rules whose combined effect needs
  // an excessive number of redirects, including loops through stripped URLs.
  for (let hop = 0; hop < maxPreviewHops; hop++) {
    if (seen.has(href)) return { href, loop: true };
    seen.add(href);
    const step = nextNavigationStep(order, new URL(href));
    if (!step) return { href, loop: false };
    href = step.href;
  }
  return { href, loop: true };
}

export function cyclicRules(rules: NavigationRuleDraft[]) {
  const definiteLoop = rules.some(
    (rule) =>
      rule.enabled &&
      rule.kind === "redirect" &&
      !rule.linksOnly &&
      (previewNavigation(rules, rule.destination)?.loop ||
        (rule.scope === "exact" &&
          rule.source.split("#", 1)[0] === rule.destination.split("#", 1)[0])),
  );
  if (definiteLoop) return true;
  // A rule can be activated independently after a site grant is restored. A
  // standalone redirect must therefore also be safe on its own.
  return rules.some(
    (rule) =>
      rule.enabled &&
      rule.kind === "redirect" &&
      !rule.linksOnly &&
      matches(rule, new URL(rule.destination)),
  );
}

export function compatibleProfileRules(rules: NavigationRule[]) {
  if (!rules.some((rule) => rule.profilePriority) || !cyclicRules(rules))
    return rules;
  const compatible: NavigationRule[] = [];
  for (const rule of orderedRules(rules)) {
    compatible.push(rule);
    if (cyclicRules(compatible)) compatible.pop();
  }
  return compatible;
}

function networkRule(
  rule: Exclude<NavigationRuleDraft, { kind: "loadOnRestore" }>,
  id: number,
  priority: number,
): chrome.declarativeNetRequest.Rule | undefined {
  if (
    rule.kind === "title" ||
    rule.kind === "favicon" ||
    (rule.kind === "strip" && rule.query === "prefixes")
  )
    return;
  let regexFilter = scopeRegex(rule);
  let redirect: chrome.declarativeNetRequest.Redirect;
  if (rule.kind === "redirect") redirect = { url: rule.destination };
  else {
    if (
      rule.scope === "exact" &&
      clean(new URL(rule.source), rule) === rule.source
    )
      return;
    const parameters = removedNames(rule);
    redirect = {
      transform:
        rule.query === "all"
          ? { query: "" }
          : { queryTransform: { removeParams: parameters } },
    };
    if (rule.scope !== "exact")
      regexFilter +=
        rule.query === "all"
          ? "[^?#]*\\?[^#]+"
          : `[^?#]*\\?(?:[^&#]*&)*(?:${parameters.map(re).join("|")})(?:=|&|$)`;
  }
  if (rule.scope === "exact") regexFilter += "$";
  return {
    id,
    priority,
    action: { type: "redirect", redirect },
    condition: {
      regexFilter,
      isUrlFilterCaseSensitive: true,
      ...(rule.exceptions.length
        ? { excludedRequestDomains: rule.exceptions }
        : {}),
      resourceTypes: ["main_frame"],
      requestMethods: ["get"],
    },
  };
}

// Prefix cleanup removes a contiguous run of matching parameters on each
// redirect. Kept parameters retain their order and original encoding.
export function compileNavigationRule(
  rule: NavigationRuleDraft,
  id: number,
  priority: number,
) {
  if (rule.linksOnly || !requiresSiteAccess(rule)) return [];
  if (rule.kind !== "strip" || rule.query !== "prefixes") {
    const compiled = networkRule(rule, id, priority);
    return compiled ? [compiled] : [];
  }
  const condition = {
    isUrlFilterCaseSensitive: true,
    resourceTypes: ["main_frame" as const],
    requestMethods: ["get" as const],
    ...(rule.exceptions.length
      ? { excludedRequestDomains: rule.exceptions }
      : {}),
  };
  if (rule.scope === "exact") {
    const url = clean(new URL(rule.source), rule);
    return url === rule.source
      ? []
      : [
          {
            id,
            priority,
            condition: {
              ...condition,
              regexFilter: scopeRegex(rule) + "(?:#.*)?$",
            },
            action: { type: "redirect" as const, redirect: { url } },
          },
        ];
  }
  const stem = scopeRegex(rule) + "[^?#]*";
  const parameter = `(?:${rule.names.map(re).join("|")})[^&=#]*(?:=[^&#]*)?`;
  const variants = [
    [`(${stem})\\?(?:${parameter}&)*${parameter}(#.*)?$`, "\\1\\2"],
    [`(${stem}\\?)(?:${parameter}&)+([^#]+)(#.*)?$`, "\\1\\2\\3"],
    [
      `(${stem}\\?[^#]+)&${parameter}(?:&${parameter})*(&[^#]*)?(#.*)?$`,
      "\\1\\2\\3",
    ],
  ];
  return variants.map(([regexFilter = "", regexSubstitution = ""], offset) => ({
    id: id + offset,
    priority,
    condition: { ...condition, regexFilter },
    action: { type: "redirect" as const, redirect: { regexSubstitution } },
  }));
}
