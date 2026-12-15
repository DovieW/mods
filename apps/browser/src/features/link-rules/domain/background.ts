import { allWebsites, webUrl } from "./rules";

export type BackgroundOpening = {
  enabled: boolean;
  sites: BackgroundSite[];
};

type BackgroundSite = { host: string; background: boolean; returnFocus?: true };

export function backgroundHost(raw: string) {
  const value = raw.trim();
  if (!value || value.length > 253 || /[\s:/?#@\\%*]/.test(value)) return;
  const host = webUrl(`https://${value}`)?.hostname.replace(/\.$/, "");
  if (host && /^[a-z\d](?:[a-z\d.-]*[a-z\d])?$/i.test(host)) return host;
}

export function readBackground(value: unknown): BackgroundOpening {
  if (!value || typeof value !== "object") return { enabled: false, sites: [] };
  const enabled = "enabled" in value && value.enabled === true;
  const sites = new Map<string, BackgroundSite>();
  if ("sites" in value && Array.isArray(value.sites)) {
    for (const site of value.sites.slice(0, 100) as unknown[]) {
      if (
        !site ||
        typeof site !== "object" ||
        !("host" in site) ||
        typeof site.host !== "string" ||
        !("background" in site) ||
        typeof site.background !== "boolean"
      )
        continue;
      const host = backgroundHost(site.host);
      if (host)
        sites.set(host, {
          host,
          background: site.background,
          ...(site.background &&
          "returnFocus" in site &&
          site.returnFocus === true
            ? { returnFocus: true }
            : {}),
        });
    }
  }
  return {
    enabled,
    sites: [...sites.values()],
  };
}

export const backgroundSitePattern = (host: string) => `*://${host}/*`;

export function backgroundPatterns(settings: BackgroundOpening) {
  return [
    ...(settings.enabled ? [allWebsites] : []),
    ...settings.sites
      .filter((site) => site.background)
      .map(({ host }) => backgroundSitePattern(host)),
  ];
}

export function backgroundGrant(
  settings: BackgroundOpening,
  grants: ReadonlySet<string>,
  page: URL,
) {
  const host = page.hostname.replace(/\.$/, "");
  const site = settings.sites.find((rule) => rule.host === host);
  if (site?.background === false) return;
  const pattern = backgroundSitePattern(host);
  if (settings.enabled && grants.has(allWebsites)) return allWebsites;
  if (site?.background && grants.has(pattern)) return pattern;
}
