import {
  compareProfileRank,
  profileRank,
  ruleListLimit,
  type ProfileRank,
} from "../../../core/settings-profiles/model";
import { httpUrl as webUrl, hostMatches } from "../../../core/rules/scope";
export const modes = {
  foreground: "New tab and switch to it",
  background: "New tab in the background",
  current: "Current tab",
} as const;

export const placements = {
  near: "Next to the source tab",
  before: "Before the source tab",
  start: "At the beginning",
  end: "At the end",
} as const;
export const pinModes = {
  unpinned: "Unpinned",
  pinned: "Pinned",
  source: "Match the source tab",
} as const;
export const groupModes = {
  chrome: "Follow Chrome",
  source: "Use the source tab’s group",
  outside: "Keep outside groups",
} as const;

export const defaultTabPlacement = {
  placement: "near",
  pin: "unpinned",
  group: "chrome",
} as const;

type LinkMode = keyof typeof modes;
export type LinkRuleDraft = {
  destination: string;
  subdomains: boolean;
  source: string;
  mode: LinkMode;
  placement: keyof typeof placements;
  pin: keyof typeof pinModes;
  group: keyof typeof groupModes;
};
export type LinkRule = LinkRuleDraft & { id: string } & ProfileRank;

export const maxRules = 100;
export const allWebsites = "*://*/*";

export { webUrl };

export function gmailProtectedDestination(source: URL, url: URL) {
  if (
    source.origin === "https://mail.google.com" &&
    url.origin === "https://www.google.com" &&
    url.pathname === "/url"
  ) {
    const [destination, ...extra] = url.searchParams.getAll("q");
    if (destination && !extra.length) return webUrl(destination);
  }
}

function hostName(value: string) {
  const url = webUrl("https://" + value);
  return url &&
    !url.port &&
    /^[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)*$/i.test(
      url.hostname,
    )
    ? url.hostname
    : undefined;
}

function sourceSite(value: string) {
  const scheme = /^(https?|\*):\/\//i.exec(value)?.[1]?.toLowerCase() ?? "*";
  const rest = value.replace(/^(https?|\*):\/\//i, "");
  if (!rest || /[\s#?\\]/.test(rest) || !/^[^/:]+(?::\d+)?(?:\/|$)/.test(rest))
    return;
  // Use the real scheme for explicit ports, and a neutral scheme otherwise.
  const url = webUrl((scheme === "*" ? "http" : scheme) + "://" + rest);
  if (!url || !hostName(url.hostname)) return;
  const port = /^([^/]+):(\d+)(?:\/|$)/.exec(rest)?.[2];
  const normalizedPort = port ? String(Number(port)) : "";
  return {
    scheme,
    host: url.hostname,
    port: normalizedPort,
    path: url.pathname,
  };
}

export function normalizeDraft(value: unknown): LinkRuleDraft | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    !("destination" in value) ||
    typeof value.destination !== "string" ||
    !("source" in value) ||
    typeof value.source !== "string" ||
    !("subdomains" in value) ||
    typeof value.subdomains !== "boolean" ||
    !("mode" in value) ||
    typeof value.mode !== "string" ||
    !Object.hasOwn(modes, value.mode)
  )
    return;
  const destination = value.destination.trim().toLowerCase();
  const source = value.source.trim();
  if (
    destination.length > 253 ||
    !destination ||
    /[\s/:?#@\\%]/.test(destination) ||
    source.length > 512
  )
    return;
  const host = hostName(destination);
  const site = source ? sourceSite(source) : undefined;
  if (!host || (source && !site)) return;
  const placement =
    "placement" in value ? value.placement : defaultTabPlacement.placement;
  const pin = "pin" in value ? value.pin : defaultTabPlacement.pin;
  const group = "group" in value ? value.group : defaultTabPlacement.group;
  if (
    typeof placement !== "string" ||
    !Object.hasOwn(placements, placement) ||
    typeof pin !== "string" ||
    !Object.hasOwn(pinModes, pin) ||
    typeof group !== "string" ||
    !Object.hasOwn(groupModes, group)
  )
    return;
  return {
    destination: host,
    subdomains: value.subdomains,
    source: site
      ? `${site.scheme}://${site.host}${site.port ? ":" + site.port : ""}${site.path}`
      : "",
    mode: value.mode as LinkMode,
    placement: placement as LinkRuleDraft["placement"],
    pin: pin as LinkRuleDraft["pin"],
    group: group as LinkRuleDraft["group"],
  };
}

export function rulesFrom(value: unknown): LinkRule[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  const rules: LinkRule[] = [];
  for (const raw of value.slice(
    0,
    ruleListLimit(value as unknown[], maxRules),
  ) as unknown[]) {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("id" in raw) ||
      typeof raw.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(raw.id) ||
      ids.has(raw.id)
    )
      continue;
    const rule = normalizeDraft(raw);
    if (rule) {
      ids.add(raw.id);
      rules.push({ ...rule, id: raw.id, ...profileRank(raw) });
    }
  }
  return rules;
}

export function sourcePattern(rule: LinkRuleDraft) {
  const site = sourceSite(rule.source);
  return site ? `${site.scheme}://${site.host}/*` : allWebsites;
}

function matchesSiteOrigin(
  site: NonNullable<ReturnType<typeof sourceSite>>,
  url: URL,
) {
  return (
    site.host === url.hostname &&
    (site.scheme === "*" || site.scheme + ":" === url.protocol)
  );
}

export function rulesForPage(
  rules: LinkRule[],
  grants: ReadonlySet<string>,
  page: URL,
) {
  return rules
    .filter((rule) => grants.has(sourcePattern(rule)))
    .map((rule) => ({ rule, site: sourceSite(rule.source) }))
    .filter(({ site }) => !site || matchesSiteOrigin(site, page))
    .sort((a, b) => {
      const priority = compareProfileRank(a.rule, b.rule);
      if (priority) return priority;
      if (Boolean(a.site) !== Boolean(b.site)) return a.site ? -1 : 1;
      return (
        (b.site?.path.length ?? 0) - (a.site?.path.length ?? 0) ||
        Number(Boolean(b.site?.port)) - Number(Boolean(a.site?.port)) ||
        Number(b.site?.scheme !== "*") - Number(a.site?.scheme !== "*") ||
        b.rule.destination.length - a.rule.destination.length ||
        Number(a.rule.subdomains) - Number(b.rule.subdomains)
      );
    });
}

export function matchesSourcePath(
  site: ReturnType<typeof sourceSite>,
  source: URL,
) {
  const defaultPort = source.protocol === "https:" ? "443" : "80";
  return (
    !site ||
    ((site.port === "" || site.port === (source.port || defaultPort)) &&
      source.pathname.startsWith(site.path))
  );
}

export function selectRule(
  choices: ReturnType<typeof rulesForPage>,
  source: URL,
  target: URL,
) {
  return choices.find(
    ({ rule, site }) =>
      matchesSourcePath(site, source) &&
      hostMatches(target.hostname, rule.destination, rule.subdomains),
  )?.rule;
}
