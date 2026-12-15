import {
  compareProfileRank,
  profileRank,
  ruleListLimit,
  type ProfileRank,
} from "../../../core/settings-profiles/model";
import * as z from "zod/mini";
import {
  httpUrl,
  matchesScope,
  normalizeScope,
  scopeFields,
  scopeSpecificity,
} from "../../../core/rules/scope";

export const pageActions = {
  "block-site": "Block site",
  "block-images": "Block image requests",
  "hide-images": "Hide images",
  "allow-images": "Allow images",
  "block-script": "Block an external script",
  "remove-document-text": "Remove text from the document",
  "hide-element": "Hide an element",
  "dark-element": "Darken an element",
  "protect-shortcut": "Protect a shortcut",
} as const;

const ruleSchema = z.object({
  ...scopeFields,
  scope: z.literal(["exact", "path", "domain", "any"]),
  action: z.literal([
    "block-site",
    "block-images",
    "hide-images",
    "allow-images",
    "block-script",
    "remove-document-text",
    "hide-element",
    "dark-element",
    "protect-shortcut",
  ]),
  name: z.string().check(z.maxLength(120)),
  detail: z.string().check(z.maxLength(262144)),
  enabled: z.boolean(),
  reloadOnly: z.optional(z.literal(true)),
});
export type PageDraft = z.infer<typeof ruleSchema>;
export type PageRule = PageDraft & { id: string } & ProfileRank;
export const maxPageRules = 64;

export function validatePageRule(value: unknown): PageDraft | undefined {
  const parsed = ruleSchema.safeParse(value);
  if (!parsed.success) return;
  const rule = normalizeScope(parsed.data);
  if (!rule) return;
  const name = rule.name.trim();
  let detail =
    rule.action === "remove-document-text" ? rule.detail : rule.detail.trim();
  if (!name) return;
  if (rule.action !== "remove-document-text" && detail.length > 1024) return;
  if (
    rule.action === "remove-document-text" &&
    (!detail || rule.scope === "any")
  )
    return;
  if (rule.action === "block-site" && rule.scope === "any") return;
  if (rule.action === "block-script") {
    if (rule.scope !== "domain" || !rule.subdomains) return;
    const script = httpUrl(detail);
    if (!script || detail.includes("#")) return;
    detail = script.href;
  } else if (rule.action === "protect-shortcut") {
    detail = detail.toLowerCase().replace(/\s+/g, "");
    if (
      !/^(?=.*(?:ctrl|alt|meta)\+)(?:ctrl\+)?(?:alt\+)?(?:shift\+)?(?:meta\+)?(?:[a-z0-9]|f(?:[1-9]|1[0-2]))$/.test(
        detail,
      ) ||
      rule.scope === "any"
    )
      return;
  } else if (rule.action === "hide-element" || rule.action === "dark-element") {
    if (!detail || /[{}@;\\<]|\/\*/.test(detail)) return;
  } else if (
    rule.action !== "block-site" &&
    rule.action !== "remove-document-text"
  ) {
    detail = "";
  }
  const { reloadOnly, ...fields } = rule;
  return {
    ...fields,
    name,
    detail,
    ...(rule.action === "remove-document-text" && reloadOnly
      ? { reloadOnly }
      : {}),
  };
}

export function readPageRules(raw: unknown) {
  const rules = new Map<string, PageRule>();
  if (Array.isArray(raw)) {
    for (const value of raw.slice(
      0,
      ruleListLimit(raw as unknown[], maxPageRules),
    ) as unknown[]) {
      if (
        !value ||
        typeof value !== "object" ||
        !("id" in value) ||
        typeof value.id !== "string" ||
        !/^[\da-f-]{36}$/.test(value.id)
      )
        continue;
      const rule = validatePageRule(value);
      if (rule && !rules.has(value.id))
        rules.set(value.id, { ...rule, id: value.id, ...profileRank(value) });
    }
  }
  return [...rules.values()];
}

export function imageRule(rule: PageDraft) {
  return (
    rule.action === "block-images" ||
    rule.action === "hide-images" ||
    rule.action === "allow-images"
  );
}

export function orderedPageRules(rules: PageRule[]) {
  return rules
    .filter((rule) => rule.enabled)
    .sort(
      (left, right) =>
        compareProfileRank(left, right) ||
        scopeSpecificity(right) - scopeSpecificity(left),
    );
}

export function matchingPageRules(rules: PageRule[], page: URL) {
  const matched = orderedPageRules(rules).filter((rule) =>
    matchesScope(rule, page),
  );
  const site = matched.find((rule) => rule.action === "block-site");
  if (site) return [site];
  const image = matched.find(imageRule);
  return matched.filter((rule) => rule === image || !imageRule(rule));
}

export function isStyleRelevant(rule: PageRule, page: URL) {
  if (!needsPageStyle(rule)) return false;
  if (rule.scope === "exact" || rule.scope === "path")
    return new URL(rule.source).origin === page.origin;
  return matchesScope(rule, page);
}

export function needsPageStyle(rule: PageRule) {
  return (
    rule.action === "hide-images" ||
    rule.action === "hide-element" ||
    rule.action === "dark-element" ||
    rule.action === "protect-shortcut"
  );
}
