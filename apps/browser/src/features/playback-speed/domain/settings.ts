import { defaultOverlaySeconds } from "../../../contracts/overlay";
import {
  playbackActions,
  type PlaybackPlayer,
} from "../../../contracts/playback-speed";

export const webOrigins = ["http://*/*", "https://*/*"];
const minimumRate = 0.07;
const maximumRate = 16;
const bindingActions = playbackActions;
type BindingAction = (typeof bindingActions)[number];

export type SiteRule = {
  disabled?: boolean;
  pattern: string;
  subdomains: boolean;
  mode: "exclude" | "allow" | "speed";
  rate?: number;
  lock?: boolean;
  profilePriority?: number;
};

export type KeyMode = "override" | "both" | "page";
type Bindings = Record<BindingAction, string>;
export type ShortcutRule = {
  pattern: string;
  subdomains: boolean;
  mode: KeyMode;
  keys?: Bindings | undefined;
};
export type Overlay = {
  enabled: boolean;
  position: "top" | "center" | "bottom";
  theme: "dark" | "light" | "black";
  size: number;
  padding: number;
  opacity: number;
  duration: number;
  seekDuration: number;
  icon: boolean;
};
export type PlaybackSettings = {
  overlay: Overlay;
  shortcutMode: KeyMode;
  shortcutRules: ShortcutRule[];
  enabled: boolean;
  mode: "blacklist" | "whitelist";
  rate: number;
  preferred: number;
  rateStep: number;
  seekStep: number;
  remember: boolean;
  audio: boolean;
  presets: number[];
  keys: Record<BindingAction, string>;
};

export const defaults: PlaybackSettings = {
  overlay: {
    enabled: true,
    position: "bottom",
    theme: "dark",
    size: 19,
    padding: 12,
    opacity: 94,
    duration: defaultOverlaySeconds * 1000,
    seekDuration: defaultOverlaySeconds * 1000,
    icon: true,
  },
  shortcutMode: "override",
  shortcutRules: [],
  enabled: false,
  mode: "blacklist",
  rate: 1,
  preferred: 1.5,
  rateStep: 0.5,
  seekStep: 5,
  remember: false,
  audio: true,
  presets: [1, 1.5, 2],
  keys: {
    slower: "ArrowDown",
    faster: "ArrowUp",
    rewind: "ArrowLeft",
    advance: "ArrowRight",
    reset: "",
    preferred: "",
  },
};

export const actionLabels: Record<BindingAction, string> = {
  slower: "Decrease speed",
  faster: "Increase speed",
  rewind: "Seek backward",
  advance: "Seek forward",
  reset: "Reset to 1×",
  preferred: "Toggle preferred speed",
};

export function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function inRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

export function validRate(value: unknown): value is number {
  return inRange(value, minimumRate, maximumRate);
}

export function validKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:|Arrow(?:Up|Down|Left|Right)|Key[A-Z]|Digit\d|Numpad\d|Bracket(?:Left|Right)|Minus|Equal|Comma|Period|Slash|Semicolon|Quote|Backquote|Backslash)$/.test(
      value,
    )
  );
}

function readKeys(value: unknown) {
  const keys = { ...defaults.keys };
  const savedKeys = fields(value);
  for (const action of bindingActions) {
    const key = savedKeys[action];
    if (validKey(key)) keys[action] = key;
  }
  return keys;
}
function keyMode(value: unknown): KeyMode {
  return value === "both" || value === "page" ? value : "override";
}
export function settingsFrom(value: unknown): PlaybackSettings {
  const input = fields(value);
  const keys = readKeys(input.keys);
  const overlay = fields(input.overlay);
  const base = defaults.overlay;
  return {
    overlay: {
      enabled: overlay.enabled !== false,
      icon: overlay.icon !== false,
      position:
        overlay.position === "top" || overlay.position === "center"
          ? overlay.position
          : "bottom",
      theme:
        overlay.theme === "light" || overlay.theme === "black"
          ? overlay.theme
          : "dark",
      size: inRange(overlay.size, 12, 42) ? overlay.size : base.size,
      padding: inRange(overlay.padding, 6, 30) ? overlay.padding : base.padding,
      opacity: inRange(overlay.opacity, 20, 100)
        ? overlay.opacity
        : base.opacity,
      seekDuration: inRange(overlay.seekDuration, 0, 120000)
        ? overlay.seekDuration
        : inRange(overlay.duration, 0, 120000)
          ? overlay.duration
          : base.seekDuration,
      duration: inRange(overlay.duration, 0, 120000)
        ? overlay.duration
        : base.duration,
    },
    shortcutMode: keyMode(input.shortcutMode),
    shortcutRules: Array.isArray(input.shortcutRules)
      ? input.shortcutRules.slice(0, maxSiteRules).flatMap((item: unknown) => {
          const rule = fields(item);
          const pattern =
            typeof rule.pattern === "string" && normalizePattern(rule.pattern);
          return pattern
            ? [
                {
                  pattern,
                  subdomains: rule.subdomains === true,
                  mode: keyMode(rule.mode),
                  ...(rule.keys ? { keys: readKeys(rule.keys) } : {}),
                },
              ]
            : [];
        })
      : [],
    enabled: input.enabled === true,
    mode: input.mode === "whitelist" ? "whitelist" : "blacklist",
    rate: validRate(input.rate) ? input.rate : defaults.rate,
    preferred: validRate(input.preferred)
      ? input.preferred
      : defaults.preferred,
    rateStep: inRange(input.rateStep, 0.01, maximumRate)
      ? input.rateStep
      : defaults.rateStep,
    seekStep: inRange(input.seekStep, 0.1, 600)
      ? input.seekStep
      : defaults.seekStep,
    remember: input.remember === true,
    audio: input.audio !== false,
    presets: Array.isArray(input.presets)
      ? [...new Set(input.presets.filter(validRate))].slice(0, 8)
      : defaults.presets,
    keys,
  };
}

export function webUrl(address: string) {
  const url = URL.parse(address);
  return url &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username &&
    !url.password
    ? url
    : undefined;
}

export function normalizePattern(raw: string) {
  const pattern = raw.trim();
  if (!pattern || pattern.length > 500) return;
  if (/^https?:\/\//i.test(pattern)) {
    const url = webUrl(pattern);
    if (url && !url.search && !url.hash)
      return url.origin + url.pathname.replace(/\/+$/, "");
    return;
  }
  if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(pattern)) return;
  const host = URL.parse(`https://${pattern}`)?.hostname.replace(/\.$/, "");
  if (
    host &&
    /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(
      host,
    )
  )
    return host;
}

export const maxSiteRules = 128;
export function rulesFrom(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, maxSiteRules * 4)
    .flatMap((item: unknown): SiteRule[] => {
      const rule = fields(item);
      const pattern =
        typeof rule.pattern === "string" && normalizePattern(rule.pattern);
      if (
        !pattern ||
        (rule.mode !== "exclude" &&
          rule.mode !== "allow" &&
          rule.mode !== "speed")
      )
        return [];
      if (rule.mode === "speed" && !validRate(rule.rate)) return [];
      return [
        {
          pattern,
          ...(rule.disabled === true && { disabled: true }),
          mode: rule.mode,
          subdomains: rule.subdomains === true,
          ...(validRate(rule.rate) &&
            rule.mode !== "exclude" && { rate: rule.rate }),
          ...(rule.mode !== "exclude" && rule.lock === true && { lock: true }),
          ...(inRange(rule.profilePriority, 1, 100) && {
            profilePriority: rule.profilePriority,
          }),
        },
      ];
    });
}

function hostnameMatches(host: string, pattern: string, subdomains: boolean) {
  return host === pattern || (subdomains && host.endsWith("." + pattern));
}

export function matches(
  rule: Pick<SiteRule, "pattern" | "subdomains" | "disabled">,
  url: URL,
) {
  if (rule.disabled) return false;
  const urlPrefix = webUrl(rule.pattern);
  const host = url.hostname.replace(/\.$/, "");
  if (!urlPrefix) return hostnameMatches(host, rule.pattern, rule.subdomains);
  const path = urlPrefix.pathname;
  return (
    hostnameMatches(
      host,
      urlPrefix.hostname.replace(/\.$/, ""),
      rule.subdomains,
    ) &&
    url.protocol === urlPrefix.protocol &&
    url.port === urlPrefix.port &&
    (path === "/" ||
      url.pathname === path ||
      url.pathname.startsWith(path + "/"))
  );
}

export function pagePolicy(
  settings: PlaybackSettings,
  rules: SiteRule[],
  address: string,
) {
  const url = webUrl(address);
  if (!settings.enabled || !url) return;
  const matching = rules.filter((rule) => matches(rule, url));
  if (
    matching.some((rule) => rule.mode === "exclude") ||
    (settings.mode === "whitelist" &&
      !matching.some((rule) => rule.mode === "allow"))
  )
    return;
  const preferredRule = matching
    .filter((rule) => rule.rate !== undefined || rule.lock)
    .sort(
      (left, right) =>
        (right.profilePriority ?? 0) - (left.profilePriority ?? 0) ||
        Number(Boolean(webUrl(right.pattern))) -
          Number(Boolean(webUrl(left.pattern))) ||
        right.pattern.length - left.pattern.length ||
        Number(left.subdomains) - Number(right.subdomains),
    )[0];
  return { rate: preferredRule?.rate, lock: preferredRule?.lock === true };
}

export function isExcluded(rules: SiteRule[], address: string) {
  const url = webUrl(address);
  return (
    !!url && rules.some((rule) => rule.mode === "exclude" && matches(rule, url))
  );
}

export function ruleOrigins(rule: SiteRule): string[] {
  const url = webUrl(rule.pattern);
  const host = url?.hostname ?? rule.pattern;
  const pattern = `${rule.subdomains ? "*." : ""}${host}/*`;
  return url
    ? [`${url.protocol}//${pattern}`]
    : webOrigins.map((origin) => origin.replace("*/*", pattern));
}

export function grantedAt(origins: string[], address: string) {
  const url = webUrl(address);
  if (!url) return false;
  return origins.some((origin) => {
    if (origin === "<all_urls>") return true;
    const pattern = /^(https?|\*):\/\/([^/]+)\/\*$/.exec(origin);
    if (
      !pattern?.[1] ||
      (pattern[1] !== "*" && pattern[1] + ":" !== url.protocol)
    )
      return false;
    const host = pattern[2];
    if (!host) return false;
    return (
      host === "*" ||
      hostnameMatches(
        url.hostname,
        host.replace(/^\*\./, ""),
        host.startsWith("*."),
      )
    );
  });
}

export function stepRate(current: number, change: number) {
  return Math.max(
    minimumRate,
    Math.min(maximumRate, Math.round((current + change) * 100) / 100),
  );
}

export function comparePlayers(left: PlaybackPlayer, right: PlaybackPlayer) {
  const rank = (player: PlaybackPlayer) =>
    player.kind === "Video" && player.area && player.playing
      ? 4
      : player.kind === "Audio" && player.playing
        ? 3
        : player.kind === "Video" && player.area
          ? 2
          : player.playing
            ? 1
            : 0;
  return (
    rank(right) - rank(left) ||
    right.usedAt - left.usedAt ||
    right.area - left.area
  );
}

export function seekPosition(
  current: number,
  step: number,
  ranges: readonly (readonly [number, number])[],
) {
  if (!Number.isFinite(current) || !ranges.length) return;
  const desired = current + step;
  const choices = ranges.flatMap(([start, end]) => {
    const point = Math.min(end, Math.max(start, desired));
    return (step > 0 ? point > current : point < current) ? [point] : [];
  });
  return choices.sort(
    (a, b) => Math.abs(desired - a) - Math.abs(desired - b),
  )[0];
}

export function ruleId(rule: SiteRule) {
  return JSON.stringify([rule.pattern, rule.subdomains, rule.mode]);
}

export function mergeRules(existing: SiteRule[], added: SiteRule[]) {
  return [
    ...new Map(
      [...existing, ...added].map((rule) => [ruleId(rule), rule]),
    ).values(),
  ];
}

export function shortcutPolicy(
  settings: PlaybackSettings,
  top: string,
  frame: string,
) {
  for (const address of new Set([top, frame])) {
    const url = webUrl(address);
    if (!url) continue;
    const rule = settings.shortcutRules
      .filter((entry) => matches(entry, url))
      .sort(
        (a, b) =>
          Number(!!webUrl(b.pattern)) - Number(!!webUrl(a.pattern)) ||
          b.pattern.length - a.pattern.length ||
          Number(a.subdomains) - Number(b.subdomains),
      )[0];
    if (rule) return { mode: rule.mode, keys: rule.keys ?? settings.keys };
  }
  return { mode: settings.shortcutMode, keys: settings.keys };
}
