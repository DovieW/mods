const spacingChoices = [
  ["very-dense", "Very close"],
  ["dense", "Close"],
  ["balanced", "Balanced"],
  ["sparse", "Wide"],
  ["very-sparse", "Very wide"],
] as const;

export const backgroundChoices = {
  type: [
    ["logos", "Logos"],
    ["dots", "Dotted"],
    ["plain", "Plain"],
  ],
  mode: [
    ["wave", "Wave"],
    ["blink", "Blink"],
    ["still", "Still"],
  ],
  logoSize: [
    ["tiny", "Tiny"],
    ["small", "Small"],
    ["medium", "Medium"],
    ["large", "Large"],
    ["very-large", "Very large"],
  ],
  logoSpacing: spacingChoices,
  logoCadence: [
    ["daily", "Once a day"],
    ["each-tab", "Each new tab"],
  ],
  dotSpacing: spacingChoices,
  dotContrast: [
    ["very-soft", "Very soft"],
    ["soft", "Soft"],
    ["medium", "Medium"],
    ["strong", "Strong"],
    ["very-strong", "Very strong"],
  ],
  color: [
    ["near-black", "GitHub Sidebar"],
    ["midnight", "Midnight"],
    ["dark-slate", "Dark slate"],
    ["github-dark", "GitHub Editor"],
    ["charcoal", "Charcoal"],
  ],
} as const;

export const defaultBackground = {
  type: "logos",
  mode: "blink",
  speed: 50,
  repeat: true,
  restart: 0.35,
  width: 21,
  logoSize: "very-large",
  logoSpacing: "sparse",
  logoHoverColor: true,
  logoLinks: true,
  rotateLogos: true,
  logoCadence: "daily",
  expandedLogos: false,
  dotSpacing: "balanced",
  dotContrast: "soft",
  color: "near-black",
} as const;

const legacyPlainTones = [
  ["midnight", "github-dark"],
  ["ink", "midnight"],
  ["graphite", "charcoal"],
  ["navy", "charcoal"],
  ["slate", "charcoal"],
] as const;

const legacySpeedPositions = [
  ["very-slow", 59],
  ["slow", 67],
  ["normal", 74],
  ["fast", 81],
  ["very-fast", 87],
] as const;

export function animationInterval(mode: "wave" | "blink", speed: number) {
  // Reserve most of the slider for travel times slower than the old Normal.
  const multiplier = 12 * (0.2 / 12) ** ((speed / 100) ** 1.65);
  return (mode === "wave" ? 3600 : 780) * multiplier;
}

export function parseBackground(values: Record<string, unknown>) {
  function option<T extends string>(
    key: keyof typeof backgroundChoices,
    choices: readonly (readonly [T, string])[],
    fallback: T,
  ): T {
    return choices.find(([choice]) => choice === values[key])?.[0] ?? fallback;
  }

  function number(key: "width" | "restart", min: number, max: number) {
    const raw = values[key];
    const value = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
    return typeof value === "number" && Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : defaultBackground[key];
  }

  function flag(
    key:
      | "repeat"
      | "logoHoverColor"
      | "logoLinks"
      | "rotateLogos"
      | "expandedLogos",
  ) {
    const value = values[key];
    return typeof value === "boolean" ? value : defaultBackground[key];
  }

  const type = option("type", backgroundChoices.type, defaultBackground.type);
  const legacyColor =
    type === "plain"
      ? legacyPlainTones.find(([tone]) => tone === values.tone)?.[1]
      : undefined;
  const storedSpeed = values.speed;
  const speed =
    typeof storedSpeed === "number" && Number.isFinite(storedSpeed)
      ? Math.min(100, Math.max(0, Math.round(storedSpeed)))
      : (legacySpeedPositions.find(([name]) => name === storedSpeed)?.[1] ??
        defaultBackground.speed);

  return {
    type,
    mode: option("mode", backgroundChoices.mode, defaultBackground.mode),
    speed,
    repeat: flag("repeat"),
    restart: number("restart", 0, 20),
    width: number("width", 8, 50),
    logoSize: option(
      "logoSize",
      backgroundChoices.logoSize,
      defaultBackground.logoSize,
    ),
    logoSpacing: option(
      "logoSpacing",
      backgroundChoices.logoSpacing,
      defaultBackground.logoSpacing,
    ),
    logoHoverColor: flag("logoHoverColor"),
    logoLinks: flag("logoLinks"),
    rotateLogos: flag("rotateLogos"),
    logoCadence: option(
      "logoCadence",
      backgroundChoices.logoCadence,
      defaultBackground.logoCadence,
    ),
    expandedLogos: flag("expandedLogos"),
    dotSpacing: option(
      "dotSpacing",
      backgroundChoices.dotSpacing,
      defaultBackground.dotSpacing,
    ),
    dotContrast: option(
      "dotContrast",
      backgroundChoices.dotContrast,
      defaultBackground.dotContrast,
    ),
    color: option(
      "color",
      backgroundChoices.color,
      legacyColor ?? defaultBackground.color,
    ),
  };
}

export type BackgroundSettings = ReturnType<typeof parseBackground>;
