// Preserve the storage key used by 0.12.6, including shared profiles.
export const aiProviderSettingsKey = "mods.scriptExplanations.v1";
export const efforts = [
  "provider",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "none",
  "minimal",
] as const;
export const tiers = [
  "provider",
  "default",
  "auto",
  "flex",
  "priority",
  "ultrafast",
] as const;
export const defaults = {
  provider: "openai" as "openai" | "custom",
  base: "https://api.openai.com/v1",
  api: "responses" as "responses" | "chat",
  model: "gpt-6.2-sol",
  models: ["gpt-6.2-sol"] as readonly string[],
  effort: "low" as (typeof efforts)[number],
  tier: "default" as (typeof tiers)[number],
};
export type AiProviderSettings = typeof defaults & {
  conversationBase?: string;
  localChats?: boolean;
};

export function parseProviderBase(value: string, label: string) {
  const base = URL.parse(value.trim());
  if (
    !base ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !(
      base.protocol === "https:" ||
      (base.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))
    )
  ) {
    throw Error(`${label} must be an HTTPS URL or an HTTP loopback URL.`);
  }
  return base.href.replace(/\/+$/, "");
}

export function assistantBase(settings: AiProviderSettings) {
  return settings.conversationBase ?? settings.base;
}

export const maxProviderModels = 24;
const maxSavedProviders = 8;
type ProviderModels = Pick<AiProviderSettings, "model" | "models">;
export type ModelCatalog = Record<string, ProviderModels>;

export function validModelId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 180 &&
    value.trim() === value &&
    !/[\r\n\t]/.test(value)
  );
}

function modelList(raw: Partial<ProviderModels>): ProviderModels {
  const model =
    typeof raw.model === "string" ? raw.model.trim() : defaults.model;
  if (!validModelId(model)) throw Error("Enter a valid model ID.");
  const models = Array.isArray(raw.models)
    ? [...new Set(raw.models.filter(validModelId))].slice(0, maxProviderModels)
    : [];
  return {
    model,
    models: models.includes(model)
      ? models
      : [...models.slice(0, maxProviderModels - 1), model],
  };
}

export function modelCatalogKey(
  settings: Pick<AiProviderSettings, "provider" | "base">,
) {
  if (settings.provider === "openai") return "openai";
  try {
    return "custom " + parseProviderBase(settings.base, "API base URL");
  } catch {
    return "custom";
  }
}

export function readModelCatalog(value: unknown): ModelCatalog {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, maxSavedProviders)
      .flatMap(([key, item]: [string, unknown]) => {
        if (
          (key !== "openai" &&
            (!key.startsWith("custom ") || key.length > 2048)) ||
          !item ||
          typeof item !== "object"
        )
          return [];
        try {
          return [[key, modelList(item)]];
        } catch {
          return [];
        }
      }),
  );
}

export function rememberModelList(
  catalog: ModelCatalog,
  settings: AiProviderSettings,
): ModelCatalog {
  const key = modelCatalogKey(settings);
  return Object.fromEntries([
    [key, { model: settings.model, models: settings.models }],
    ...Object.entries(catalog)
      .filter(([id]) => id !== key)
      .slice(0, maxSavedProviders - 1),
  ]);
}

export function parseAiProviderSettings(value: unknown): AiProviderSettings {
  if (!value || typeof value !== "object") return defaults;
  const raw = value as Partial<AiProviderSettings>;
  const custom = raw.provider === "custom";
  return {
    provider: custom ? "custom" : "openai",
    base: custom
      ? parseProviderBase(
          typeof raw.base === "string" ? raw.base : "",
          "API base URL",
        )
      : defaults.base,
    api: custom && raw.api === "chat" ? "chat" : "responses",
    ...(raw.localChats === true ? { localChats: true } : {}),
    ...modelList(raw),
    effort: efforts.includes(raw.effort ?? "provider")
      ? (raw.effort ?? "provider")
      : "provider",
    tier: tiers.includes(raw.tier ?? "provider")
      ? (raw.tier ?? "provider")
      : "provider",
  };
}

export function aiProviderOrigin(base: string) {
  const endpoint = new URL(base);
  return `${endpoint.protocol}//${endpoint.hostname}/*`;
}
