import {
  defaults,
  fields,
  inRange,
  maxSiteRules,
  mergeRules,
  normalizePattern,
  validKey,
  validRate,
  type PlaybackSettings,
  type SiteRule,
} from "./settings";

const legacyActions = {
  slower: "slower",
  faster: "faster",
  rewind: "rewind",
  advance: "advance",
  reset: "reset",
  fast: "preferred",
} as const;

function legacyCode(binding: Record<string, unknown>) {
  if (validKey(binding.code) && binding.code) return binding.code;
  const code = binding.keyCode ?? binding.key;
  if (!inRange(code, 0, 255) || !Number.isInteger(code)) return;
  if (code >= 65 && code <= 90) return "Key" + String.fromCharCode(code);
  if (code >= 48 && code <= 57) return "Digit" + String.fromCharCode(code);
  return ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"][code - 37];
}

export function previewImport(raw: unknown) {
  const input = fields(raw);
  if (
    ![
      "siteRules",
      "blacklist",
      "keyBindings",
      "rememberSpeed",
      "lastSpeed",
    ].some((key) => Object.hasOwn(input, key))
  )
    throw Error("Choose a settings JSON exported from Video Speed Controller.");
  const skipped: string[] = [];
  const rules: SiteRule[] = [];
  const settings: Partial<PlaybackSettings> = {};
  const keys: Partial<PlaybackSettings["keys"]> = {};
  if (typeof input.rememberSpeed === "boolean")
    settings.remember = input.rememberSpeed;
  if (typeof input.audioBoolean === "boolean")
    settings.audio = input.audioBoolean;
  if (input.rememberSpeed === true && validRate(input.lastSpeed))
    settings.rate = input.lastSpeed;
  const inputRules: unknown[] = Array.isArray(input.siteRules)
    ? input.siteRules
    : typeof input.blacklist === "string"
      ? input.blacklist
          .split(/\r?\n/)
          .map((pattern) => ({ pattern, enabled: false }))
      : [];
  for (const [index, item] of inputRules.entries()) {
    const { pattern: value, enabled, speed } = fields(item);
    if (typeof value === "string" && !value.trim()) continue;
    const pattern = typeof value === "string" && normalizePattern(value);
    if (
      !pattern ||
      typeof enabled !== "boolean" ||
      (enabled && speed != null && !validRate(speed))
    ) {
      skipped.push(
        `Site rule ${index + 1}: ${typeof value === "string" ? value.slice(0, 80) : "invalid pattern"}`,
      );
      continue;
    }
    rules.push({
      pattern,
      subdomains: false,
      mode: enabled ? "allow" : "exclude",
      ...(enabled && validRate(speed) && { rate: speed }),
    });
  }
  if (rules.length > maxSiteRules)
    throw Error(`Import up to ${maxSiteRules} site rules at a time.`);

  if (Array.isArray(input.keyBindings)) {
    const speedSteps: number[] = [];
    const seekSteps: number[] = [];
    for (const item of input.keyBindings as unknown[]) {
      const binding = fields(item);
      const action =
        typeof binding.action === "string" &&
        Object.hasOwn(legacyActions, binding.action)
          ? legacyActions[binding.action as keyof typeof legacyActions]
          : undefined;
      if (!action) {
        skipped.push(
          `Shortcut: ${typeof binding.action === "string" ? binding.action.slice(0, 50) : "unknown action"}`,
        );
        continue;
      }
      const code = legacyCode(binding);
      if (code && !Object.values(keys).includes(code)) keys[action] = code;
      else if (binding.code || binding.key || binding.keyCode)
        skipped.push(`Unsupported or duplicate key for ${action}`);
      const value = binding.value;
      if (action === "preferred" && validRate(value))
        settings.preferred = value;
      if (
        (action === "slower" || action === "faster") &&
        inRange(value, 0.01, 16)
      )
        speedSteps.push(value);
      if (
        (action === "advance" || action === "rewind") &&
        inRange(value, 0.1, 600)
      )
        seekSteps.push(value);
      if (binding.force === true || binding.force === "true")
        skipped.push(`Site shortcut override for ${action}`);
      if (action === "reset" && validRate(value) && value !== 1)
        skipped.push("Custom reset rate");
    }
    if (
      speedSteps[0] !== undefined &&
      speedSteps.every((step) => step === speedSteps[0])
    )
      settings.rateStep = speedSteps[0];
    else if (speedSteps.length)
      skipped.push("Different increase and decrease steps");
    if (
      seekSteps[0] !== undefined &&
      seekSteps.every((step) => step === seekSteps[0])
    )
      settings.seekStep = seekSteps[0];
    else if (seekSteps.length)
      skipped.push("Different forward and backward steps");
  }
  if (input.customCSS || input.controllerCSS)
    skipped.push("Custom controller CSS");
  if (input.exclusiveKeys) skipped.push("Exclusive site shortcuts");
  if (
    input.startHidden ||
    input.controllerOpacity !== undefined ||
    input.controllerButtonSize !== undefined
  )
    skipped.push("Persistent controller appearance");
  if (input.forceLastSavedSpeed) skipped.push("Global rate locking");
  return { rules: mergeRules([], rules), settings, keys, skipped };
}

export function importedKeys(keys: Partial<PlaybackSettings["keys"]>) {
  const merged = { ...defaults.keys, ...keys };
  const provided = new Set(Object.values(keys).filter(Boolean));
  for (const action of Object.keys(defaults.keys) as (keyof typeof keys)[]) {
    if (!Object.hasOwn(keys, action) && provided.has(merged[action]))
      merged[action] = "";
  }
  return merged;
}
