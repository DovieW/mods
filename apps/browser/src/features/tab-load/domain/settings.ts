export const loadSettingsKey = "mods.tabLoad.v1";
export const loadDefaults = { enabled: true, limit: 5, pause: 10 };

export function readLoadSettings(value: unknown) {
  if (!value || typeof value !== "object") return loadDefaults;
  const { enabled, limit, pause } = value as Partial<
    Record<keyof typeof loadDefaults, unknown>
  >;
  return {
    enabled: enabled !== false,
    limit:
      typeof limit === "number" &&
      Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= 20
        ? limit
        : loadDefaults.limit,
    pause:
      typeof pause === "number" &&
      Number.isInteger(pause) &&
      pause >= 0 &&
      pause <= 120
        ? pause
        : loadDefaults.pause,
  };
}
