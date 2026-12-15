export type Provider = "openai" | "cerebras" | "baseten" | "groq" | "together";
export type SchemaMode = "strict" | "json";
export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ReasoningChoice = ReasoningEffort | "default";
export type ServiceTier = "default" | "fast" | "flex";

export interface ModelSettings {
  reasoning?: ReasoningChoice;
  serviceTier?: ServiceTier;
}

export interface ModelSpec {
  settings?: ModelSettings & {instructions?: string};
  alias: string;
  provider: Provider;
  model: string;
  endpoint: string;
  schemaMode: SchemaMode;
  inputPerMillion: number;
  outputPerMillion: number;
  responsesApi?: boolean;
  webSearch?: boolean;
  reasoningChoices: readonly [ReasoningChoice, ...ReasoningChoice[]];
  serviceTiers?: readonly [ServiceTier, ...ServiceTier[]];
}

export const MODELS: readonly ModelSpec[] = [
  { alias: "luna", provider: "openai", model: "gpt-6-luna", endpoint: "https://api.openai.com/v1/responses", schemaMode: "strict", inputPerMillion: 0.2, outputPerMillion: 1, responsesApi: true, webSearch: true, reasoningChoices: ["none", "low", "medium", "high", "xhigh", "max"], serviceTiers: ["fast", "default", "flex"] },
  { alias: "gpt-5.4-nano", provider: "openai", model: "gpt-5.4-nano", endpoint: "https://api.openai.com/v1/responses", schemaMode: "strict", inputPerMillion: 0.2, outputPerMillion: 1.25, responsesApi: true, webSearch: true, reasoningChoices: ["none", "low", "medium", "high", "xhigh"] },
  { alias: "gpt-5-nano", provider: "openai", model: "gpt-5-nano", endpoint: "https://api.openai.com/v1/responses", schemaMode: "strict", inputPerMillion: 0.05, outputPerMillion: 0.4, responsesApi: true, reasoningChoices: ["minimal", "low", "medium", "high"] },
  { alias: "cerebras-gemma", provider: "cerebras", model: "gemma-4-31b", endpoint: "https://api.cerebras.ai/v1/chat/completions", schemaMode: "strict", inputPerMillion: 2.15, outputPerMillion: 2.7, reasoningChoices: ["none", "low"] },
  { alias: "baseten-glm-fast", provider: "baseten", model: "zai-org/GLM-5.2-Fast", endpoint: "https://inference.baseten.co/v1/chat/completions", schemaMode: "strict", inputPerMillion: 2.1, outputPerMillion: 6.6, reasoningChoices: ["none", "default"] },
  { alias: "baseten-inkling-small", provider: "baseten", model: "thinkingmachines/inkling-small", endpoint: "https://inference.baseten.co/v1/chat/completions", schemaMode: "strict", inputPerMillion: 0.5, outputPerMillion: 1.2, reasoningChoices: ["none", "medium"] },
  { alias: "groq-qwen", provider: "groq", model: "qwen/qwen3.6-27b", endpoint: "https://api.groq.com/openai/v1/chat/completions", schemaMode: "json", inputPerMillion: 0.6, outputPerMillion: 3, reasoningChoices: ["none", "default"] },
  { alias: "together-qwen", provider: "together", model: "Qwen/Qwen3.5-9B", endpoint: "https://api.together.xyz/v1/chat/completions", schemaMode: "strict", inputPerMillion: 0.1, outputPerMillion: 0.15, reasoningChoices: ["none", "default"] },
] as const;

// A configured compatible service can only use its own endpoint-bound key.
export function modelByAlias(alias: string): ModelSpec {
  if (process.env.MODS_SCREENSHOT_MODELS && process.env.MODS_SCREENSHOT_BRIDGE) {
    const row = JSON.parse(process.env.MODS_SCREENSHOT_MODELS)[alias];
    if (row?.alias === alias) return {inputPerMillion:0,outputPerMillion:0,...row};
  }
  if (alias === "custom" && process.env.MODS_CUSTOM_MODEL) {
    const row = JSON.parse(process.env.MODS_CUSTOM_MODEL);
    const url = new URL(row.endpoint);
    if (url.username || url.password || url.hash || url.search ||
        !(url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) ||
        !row.endpoint.endsWith("/chat/completions") || typeof row.model !== "string") throw new Error("Invalid compatible service.");
    const base = row.endpoint.slice(0, -"/chat/completions".length);
    const provider = "custom-" + new Bun.CryptoHasher("sha256").update(base).digest("hex").slice(0, 32);
    if (provider !== row.provider) throw new Error("The credential is for a different service.");
    return { alias, provider: provider as Provider, endpoint: row.endpoint, model: row.model,
      inputPerMillion: 0, outputPerMillion: 0, schemaMode: "json", reasoningChoices: ["default"] };
  }
  const model = MODELS.find((item) => item.alias === alias);
  if (!model) throw new Error(`Unknown model: ${alias}`);
  return model;
}

export const PROVIDERS = [...new Set(MODELS.map((model) => model.provider))] as Provider[];

// The first supported choice is Luna OCR's built-in default for that model.
export function resolveModelSettings(model: ModelSpec, settings?: ModelSettings): {
  reasoning: ReasoningChoice;
  serviceTier?: ServiceTier;
} {
  return {
    reasoning: settings?.reasoning && model.reasoningChoices.includes(settings.reasoning)
      ? settings.reasoning : model.reasoningChoices[0],
    serviceTier: settings?.serviceTier && model.serviceTiers?.includes(settings.serviceTier)
      ? settings.serviceTier : model.serviceTiers?.[0],
  };
}
