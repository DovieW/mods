import * as z from "zod/mini";

const schema = z.object({
  enabled: z.boolean(),
  allSites: z.boolean(),
  caseSensitive: z.boolean(),
  wholeWord: z.boolean(),
  hosts: z.array(z.string().check(z.maxLength(253))).check(z.maxLength(32)),
  excluded: z.array(z.string().check(z.maxLength(253))).check(z.maxLength(32)),
});
export type HighlightSettings = z.infer<typeof schema>;

const defaults: HighlightSettings = {
  enabled: false,
  allSites: false,
  caseSensitive: false,
  wholeWord: false,
  hosts: [],
  excluded: [],
};
const allSites = "*://*/*";

function host(raw: string) {
  if (!raw || /[\s:/?#@\\%*]/.test(raw)) return;
  try {
    const value = new URL(`https://${raw}`).hostname;
    if (/^[a-z\d](?:[a-z\d.-]*[a-z\d])?$/i.test(value)) return value;
  } catch {
    /* Invalid names are rejected before saving. */
  }
}

export function parseHighlightSettings(
  value: unknown,
): HighlightSettings | undefined {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return;
  const hosts = parsed.data.hosts.map(host);
  const excluded = parsed.data.excluded.map(host);
  if (
    !hosts.every((name): name is string => !!name) ||
    !excluded.every((name): name is string => !!name)
  )
    return;
  if (parsed.data.enabled && !parsed.data.allSites && hosts.length === 0)
    return;
  return {
    ...parsed.data,
    hosts: [...new Set(hosts)],
    excluded: [...new Set(excluded)],
  };
}

export function readHighlightSettings(value: unknown): HighlightSettings {
  return parseHighlightSettings(value) ?? defaults;
}

export const hostPattern = (name: string) => `*://${name}/*`;
export function highlightPatterns(settings: HighlightSettings) {
  if (!settings.enabled) return [];
  return settings.allSites
    ? [allSites]
    : settings.hosts
        .filter((name) => !settings.excluded.includes(name))
        .map(hostPattern);
}

export function shouldHighlight(
  settings: HighlightSettings,
  grants: string[],
  hostname: string,
) {
  return (
    settings.enabled &&
    !settings.excluded.includes(hostname) &&
    ((settings.allSites && grants.includes(allSites)) ||
      (settings.hosts.includes(hostname) &&
        grants.includes(hostPattern(hostname))))
  );
}

export function selectedTextPattern(
  term: string,
  settings: Pick<HighlightSettings, "caseSensitive" | "wholeWord">,
) {
  const text = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const source = settings.wholeWord
    ? `(?<![\\p{L}\\p{N}_])${text}(?![\\p{L}\\p{N}_])`
    : text;
  return new RegExp(source, settings.caseSensitive ? "gu" : "giu");
}
