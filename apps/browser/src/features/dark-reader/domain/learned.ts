import { pattern } from "./theme";
export const learnedKey = "mods.autoDark.learned";
export const notifiedKey = "mods.autoDark.notified";

export const historyLimit = 10_000;
export function historySites(value: unknown): Set<string> {
  const sites = new Set<string>();
  if (Array.isArray(value))
    for (const host of value.slice(-historyLimit) as unknown[])
      if (
        typeof host === "string" &&
        !host.includes("*") &&
        pattern(host) === host
      )
        sites.add(host);
  return sites;
}

// Manual domain rules include subdomains, shortcut choices are exact.
export function unruledSites(
  hosts: string[],
  exact: string[],
  rules: { site: string }[],
) {
  const choices = new Set(exact);
  const domains = new Set(rules.map((r) => r.site.replace(/^\*\./, "")));
  return hosts.filter((host) => {
    if (choices.has(host)) return false;
    let part = host;
    while (!domains.has(part)) {
      const dot = part.indexOf(".");
      if (dot < 0) return true;
      part = part.slice(dot + 1);
    }
    return false;
  });
}
