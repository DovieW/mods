import * as z from "zod/mini";

const scopes = ["exact", "prefix", "path", "domain", "any"] as const;
export const scopeFields = {
  scope: z.literal(scopes),
  source: z.string().check(z.maxLength(1_024)),
  subdomains: z.boolean(),
  exceptions: z
    .array(z.string().check(z.maxLength(253)))
    .check(z.maxLength(12)),
};
export type RuleScope = {
  scope: (typeof scopes)[number];
  source: string;
  subdomains: boolean;
  exceptions: string[];
};

export function httpUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    )
      return url;
  } catch {
    // URLs can come from saved settings or incomplete input.
  }
}

function hostname(raw: string) {
  const value = raw.trim();
  if (!value || /[\s:/?#@\\%*]/.test(value)) return;
  const host = httpUrl(`https://${value}`)?.hostname.replace(/\.$/, "");
  if (host && /^[a-z\d](?:[a-z\d.-]*[a-z\d])?$/i.test(host)) return host;
}

export function normalizeScope<T extends RuleScope>(rule: T): T | undefined {
  const exceptions = rule.exceptions.map(hostname);
  if (!exceptions.every((host): host is string => host !== undefined)) return;
  let source = rule.source.trim();
  if (rule.scope === "domain") {
    const host = hostname(source);
    if (!host) return;
    source = host;
  } else if (rule.scope === "any") {
    source = "";
  } else {
    const url = httpUrl(source);
    if (
      !url ||
      source.includes("#") ||
      (rule.scope !== "exact" && source.includes("?"))
    )
      return;
    source = url.href;
  }
  return {
    ...rule,
    source,
    subdomains: rule.scope === "domain" && rule.subdomains,
    exceptions: [...new Set(exceptions)],
  };
}

export function originPattern(rule: RuleScope) {
  if (rule.scope === "any") return "*://*/*";
  if (rule.scope === "domain")
    return `*://${rule.subdomains && !/^(?:\d+\.){3}\d+$/.test(rule.source) ? "*." : ""}${rule.source}/*`;
  const url = new URL(rule.source);
  return `${url.protocol}//${url.hostname}/*`;
}

export function hostMatches(host: string, domain: string, subdomains: boolean) {
  return host === domain || (subdomains && host.endsWith(`.${domain}`));
}

export function matchesScope(rule: RuleScope, url: URL) {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (rule.exceptions.some((except) => hostMatches(host, except, true)))
    return false;
  const address = url.href.split("#", 1)[0] ?? "";
  if (rule.scope === "exact") return address === rule.source;
  if (rule.scope === "prefix") return address.startsWith(rule.source);
  if (rule.scope === "path") {
    const path = address.split("?", 1)[0] ?? "";
    return (
      path === rule.source ||
      path.startsWith(
        rule.source.endsWith("/") ? rule.source : `${rule.source}/`,
      )
    );
  }
  return (
    rule.scope === "any" || hostMatches(host, rule.source, rule.subdomains)
  );
}

export function scopeSpecificity(rule: RuleScope) {
  if (rule.scope === "any") return 0;
  if (rule.scope === "domain")
    return 1_100 + rule.source.length * 2 + Number(!rule.subdomains);
  return (rule.scope === "exact" ? 4_000 : 2_000) + rule.source.length;
}

export const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function scopeRegex(rule: RuleScope) {
  if (rule.scope === "exact" || rule.scope === "prefix")
    return `^${escapeRegex(rule.source)}`;
  if (rule.scope === "path")
    return `^${escapeRegex(rule.source)}${rule.source.endsWith("/") ? "" : "(?:[/?]|$)"}`;
  if (rule.scope === "any") return "^https?://[^/?#]+/";
  return `^https?://${rule.subdomains ? "(?:[^/?#.:]+\\.)*" : ""}${escapeRegex(rule.source)}(?::[0-9]+)?/`;
}
