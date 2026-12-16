import {
  hostMatches,
  httpUrl,
  matchesScope,
  type RuleScope,
} from "../../../core/rules/scope";
import { editorProfile } from "../../../platform/storage/settings-profiles";
import {
  urlRulesOptions,
  requiresSiteAccess,
  originPattern,
} from "../../url-rules/public-options";
import {
  linkRulesOptions,
  modes,
  sourcePattern,
} from "../../link-rules/public-options";
import { loadPinRules, sendPinRule } from "../../pin-rules/public-options";
import { pageRulesOptions, pageActions } from "../../page-rules/public-options";
import {
  readAppearance,
  automaticRules,
  forcedSites,
  automaticDarkExclusions,
  unruledSites,
  manageAutomaticRule,
  resetDarkSite,
} from "../../dark-reader/public-options";
import { readPolicy } from "../../tabs/public-options";
import {
  loadPlaybackOptions,
  matchesPlayback,
} from "../../playback-speed/public-options";
import type { SettingsPage } from "../domain/settings-catalog";

export type Entry = {
  owner: SettingsPage;
  action: string;
  target: string;
  detail: string;
  matches: (url: URL) => boolean;
  id?: string;
  control?: string;
  enabled?: boolean;
  toggle?: () => Promise<unknown>;
  remove?: () => Promise<unknown>;
  automatic?: boolean;
  up?: () => Promise<void>;
  down?: () => Promise<void>;
};
function scope(rule: RuleScope) {
  return {
    target: rule.source || "All websites",
    detail: [
      rule.scope === "domain"
        ? rule.subdomains
          ? "Domain and subdomains"
          : "Domain"
        : {
            exact: "Exact URL",
            prefix: "URL prefix",
            path: "Path",
            any: "Global",
          }[rule.scope],
      rule.exceptions.length ? "Except " + rule.exceptions.join(", ") : "",
    ]
      .filter(Boolean)
      .join(" · "),
    matches: (url: URL) => matchesScope(rule, url),
  };
}
function domain(host: string, subdomains = false) {
  return {
    target: host,
    detail: subdomains ? "Domain and subdomains" : "Exact host",
    matches: (url: URL) => hostMatches(url.hostname, host, subdomains),
  };
}
async function navigation(): Promise<Entry[]> {
  const { rules, grants } = await urlRulesOptions.read();
  return rules.map((rule) => ({
    owner: "URL rules",
    id: rule.id,
    ...scope(rule),
    enabled: rule.enabled,
    action:
      rule.kind === "redirect"
        ? "Redirect to " + rule.destination
        : rule.kind === "strip"
          ? "Clean query parameters"
          : rule.kind === "title"
            ? "Tab title · " + rule.title
            : rule.kind === "favicon"
              ? "Replace favicon"
              : "Load on restore",
    toggle: async () => {
      if (
        !rule.enabled &&
        requiresSiteAccess(rule) &&
        !grants.has(originPattern(rule)) &&
        !(await urlRulesOptions.allow(rule))
      )
        throw Error("Allow site access to enable this rule.");
      await urlRulesOptions.save(rule.id, { ...rule, enabled: !rule.enabled });
    },
    remove: () => urlRulesOptions.remove(rule.id),
  }));
}
async function pages(): Promise<Entry[]> {
  const { rules } = await pageRulesOptions.read();
  return rules.map((rule, i) => ({
    owner: "Page rules",
    ...(i > 0 && { up: () => pageRulesOptions.move(rule.id, -1) }),
    ...(i < rules.length - 1 && {
      down: () => pageRulesOptions.move(rule.id, 1),
    }),
    id: rule.id,
    ...scope(rule),
    enabled: rule.enabled,
    action: `#${i + 1} · ${pageActions[rule.action]} · ${rule.name}`,
    toggle: () =>
      pageRulesOptions.save(
        rule.id,
        { ...rule, enabled: !rule.enabled },
        !rule.enabled,
      ),
    remove: () => pageRulesOptions.remove(rule.id),
  }));
}
async function pins(): Promise<Entry[]> {
  return (await loadPinRules(editorProfile())).map((rule) => ({
    owner: "Pin rules",
    id: rule.id,
    ...scope(rule),
    action: [
      "Pin tab",
      rule.onLoad ? "on load" : "",
      rule.onActivate ? "on activation" : "",
    ]
      .filter(Boolean)
      .join(" · "),
    enabled: rule.enabled,
    toggle: () =>
      sendPinRule({
        type: "mods.pinRules.save",
        id: rule.id,
        rule: { ...rule, enabled: !rule.enabled },
      }),
    remove: () => sendPinRule({ type: "mods.pinRules.remove", id: rule.id }),
  }));
}
async function links(): Promise<Entry[]> {
  const { rules, background, grants } = await linkRulesOptions.read();
  const entries: Entry[] = rules.map((rule) => ({
    owner: "Link opening rules",
    id: rule.id,
    ...domain(rule.destination, rule.subdomains),
    action: modes[rule.mode],
    detail: [
      "From " + (rule.source || "any site"),
      rule.subdomains ? "Includes subdomains" : "",
      grants.has(sourcePattern(rule)) ? "" : "Needs access",
    ]
      .filter(Boolean)
      .join(" · "),
    remove: () => linkRulesOptions.remove(rule.id),
  }));
  for (const site of background.sites)
    entries.push({
      owner: "Link opening rules",
      ...domain(site.host),
      action: site.background ? "Open in background" : "Open in foreground",
      control: "background-opening-settings",
      remove: () =>
        linkRulesOptions.saveBackground({ host: site.host, mode: null }),
    });
  return entries;
}
async function dark(): Promise<Entry[]> {
  const [appearance, always, never, learned] = await Promise.all([
    readAppearance(),
    forcedSites(),
    automaticDarkExclusions(),
    automaticRules(),
  ]);
  const entries: Entry[] = appearance.rules.map((rule) => ({
    owner: "Dark mode",
    ...domain(rule.site.replace(/^\*\./, ""), true),
    action: "Dark mode · " + rule.action + " · " + (rule.source ?? "saved"),
    control: "dark-sites",
  }));
  for (const [list, action] of [
    [always, "Always"],
    [never, "Never"],
  ] as const)
    for (const host of list)
      entries.push({
        owner: "Dark mode",
        ...domain(host),
        action: action + " · Manual",
        remove: () => resetDarkSite(host),
      });
  for (const host of unruledSites(
    learned,
    [...always, ...never],
    appearance.rules,
  ))
    entries.push({
      owner: "Dark mode",
      ...domain(host),
      action: "Automatic · This device",
      automatic: true,
      remove: () => manageAutomaticRule(host, "forget"),
    });
  return entries;
}
async function playback(): Promise<Entry[]> {
  const { rules } = await loadPlaybackOptions();
  return rules.map((rule) => ({
    owner: "Playback Speed",
    action: rule.mode === "speed" ? String(rule.rate) + "×" : rule.mode,
    enabled: !rule.disabled,
    target: rule.pattern,
    detail: rule.subdomains ? "Includes subdomains" : "Site",
    matches: (url) => matchesPlayback({ ...rule, disabled: false }, url),
    control: "playback-site-rules",
  }));
}
async function discard(): Promise<Entry[]> {
  const policy = await readPolicy();
  const entries: Entry[] = policy.rules.map((rule) => ({
    owner: "Tab Discarder",
    ...scope(rule),
    action: [
      rule.name,
      rule.trigger,
      policy.mode === "off" ? "Policy off" : policy.mode,
    ].join(" · "),
    enabled: rule.enabled,
    control: "auto-discard",
  }));
  if (policy.timer)
    for (const list of ["only", "never"] as const)
      for (const host of policy.timer[list])
        entries.push({
          owner: "Tab Discarder",
          ...domain(host, true),
          action:
            list === "only"
              ? "Timer · Only listed sites"
              : "Timer · Never discard",
          control: "auto-discard",
        });
  return entries;
}
export const readers = {
  "URL rules": navigation,
  "Page rules": pages,
  "Pin rules": pins,
  "Link opening rules": links,
  "Playback Speed": playback,
  "Tab Discarder": discard,
  "Dark mode": dark,
};
export async function readIndex() {
  const loaded = await Promise.all(
    Object.entries(readers).map(async ([name, read]) => {
      try {
        return { rows: await read(), failed: "" };
      } catch {
        return { rows: [], failed: name };
      }
    }),
  );
  return {
    rows: loaded.flatMap((s) => s.rows),
    failed: loaded.map((s) => s.failed).filter(Boolean),
  };
}
export function filterRules(rows: Entry[], owner: string, query: string) {
  const value = query.trim().toLowerCase();
  const address = httpUrl(query.trim());
  return rows.filter(
    (row) =>
      (!owner || row.owner === owner) &&
      (!value ||
        (address
          ? row.matches(address)
          : [row.target, row.owner, row.action, row.detail].some((label) =>
              label.toLowerCase().includes(value),
            ))),
  );
}
