import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import { resolveModelSettings, type ModelSettings, type ModelSpec, type ReasoningChoice } from "./models";
import { jsonSchema, resultSchema, SYSTEM_PROMPT, type OcrResult } from "./schema";
import { checkGrant, managed, managedFetch } from "./bridge";
import { readApiKey } from "./credentials";

export interface InferenceResult {
  result: OcrResult;
  elapsedMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cost?: number;
  citations?: WebCitation[];
  webSearchCalls?: number;
}

interface WebCitation {
  title: string;
  url: string;
}

export interface AssistantTurn {
  question: string;
  answer: string;
}

export interface InferenceOptions {
  systemPrompt?: string;
  userText?: string;
  settings?: ModelSettings;
  turns?: readonly AssistantTurn[];
  webSearch?: boolean;
  signal?: AbortSignal;
  conversation?: OpenAIConversation;
}

interface OpenAIConversation {
  id: string;
  client: OpenAI;
  responses: Set<string>;
  close(): Promise<void>;
}

async function openAIClient(model: ModelSpec, fetcher: typeof fetch, webSearch?: boolean) {
  return new OpenAI({
    apiKey: managed ? "local" : await readApiKey(model.provider),
    baseURL: new URL(".", model.endpoint).href,
    fetch: managed ? managedFetch(model.alias) : fetcher,
    fetchOptions: { redirect: "error" },
    logLevel: "off",
    timeout: webSearch && model.webSearch ? 90_000 : 30_000,
    maxRetries: 0,
  });
}

export async function openOpenAIConversation(
  model: ModelSpec, fetcher: typeof fetch, webSearch: boolean, signal: AbortSignal,
): Promise<OpenAIConversation> {
  await checkGrant(model.provider);
  const client = await openAIClient(model, fetcher, webSearch);
  // Allow a create already in flight to return its ID so it can still be cleaned up.
  signal.throwIfAborted();
  const { id } = await client.conversations.create({}, { timeout: 10_000 });
  const responses = new Set<string>();
  return {
    id,
    client,
    responses,
    async close() {
      const options = { signal: AbortSignal.timeout(15_000) };
      const items: string[] = [];
      for await (const item of client.conversations.items.list(id, { limit: 100 }, options)) {
        if (item.id) items.push(item.id);
      }
      // Deleting a conversation alone does not delete its items.
      for (const item of items) {
        await client.conversations.items.delete(item, { conversation_id: id }, options);
      }
      await client.conversations.delete(id, options);
      for (const response of responses) {
        await client.responses.delete(response, options);
      }
    },
  };
}

function dataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

function buildOpenAIRequest(model: ModelSpec, image: string | undefined, options: InferenceOptions): ResponseCreateParamsNonStreaming {
  const { reasoning, serviceTier } = resolveModelSettings(model, options.settings);
  return {
    model: model.model,
    service_tier: serviceTier,
    conversation: options.conversation?.id,
    store: options.turns && !options.conversation ? false : undefined,
    tools: options.webSearch && model.webSearch ? [{ type: "web_search" }] : undefined,
    reasoning: reasoning === "default" ? undefined : { effort: reasoning },
    input: [
      ...(image ? [{ role: "system" as const, content: options.systemPrompt ?? SYSTEM_PROMPT }] : []),
      ...conversationMessages(options.turns),
      { role: "user", content: [
        { type: "input_text", text: options.userText ?? "Process this image." },
        ...(image ? [{ type: "input_image" as const, image_url: image, detail: "original" as const }] : []),
      ] },
    ],
    text: { format: zodTextFormat(resultSchema, "ocr_result") },
  };
}

function conversationMessages(turns: readonly AssistantTurn[] = []) {
  return turns.flatMap(({ question, answer }) => [
    { role: "user" as const, content: question },
    { role: "assistant" as const, content: answer },
  ]);
}

function chatReasoning(model: ModelSpec, reasoning: ReasoningChoice): Record<string, unknown> {
  switch (model.provider) {
    case "cerebras":
    case "groq":
      return { reasoning_effort: reasoning };
    case "baseten":
      if (reasoning === "none") return { reasoning: { enabled: false } };
      return reasoning === "default" ? {} : { reasoning_effort: reasoning };
    case "together":
      return { chat_template_kwargs: { enable_thinking: reasoning !== "none" } };
    default:
      return {};
  }
}

export function buildRequest(model: ModelSpec, image: string, options: InferenceOptions = {}): Record<string, unknown> {
  if (model.responsesApi) return { ...buildOpenAIRequest(model, image, options) };
  const systemPrompt = options.systemPrompt ?? SYSTEM_PROMPT;
  const userText = options.userText ?? "Process this image.";
  return {
    model: model.model,
    messages: [
      { role: "system", content: systemPrompt },
      ...conversationMessages(options.turns),
      { role: "user", content: [{ type: "text", text: userText }, { type: "image_url", image_url: { url: image, detail: "auto" } }] },
    ],
    ...chatReasoning(model, resolveModelSettings(model, options.settings).reasoning),
    response_format: model.schemaMode === "strict"
      ? { type: "json_schema", json_schema: { name: "ocr_result", strict: true, schema: jsonSchema } }
      : { type: "json_object" },
  };
}

export async function infer(model: ModelSpec, bytes: Uint8Array | null, mime = "image/png", fetcher: typeof fetch = fetch, options: InferenceOptions = {}): Promise<InferenceResult> {
  await checkGrant(model.provider);
  if (managed && model.settings) {
    options = {...options, settings:{...options.settings,...model.settings}};
    if (model.settings.instructions) options.systemPrompt = (options.systemPrompt ?? SYSTEM_PROMPT) + "\n" + model.settings.instructions;
  }
  const started = performance.now();
  const image = bytes ? dataUrl(bytes, mime) : undefined;
  if (!image && !options.conversation) throw new Error("A screenshot is required to start a conversation.");
  if (model.responsesApi) {
    const client = options.conversation?.client ?? await openAIClient(model, fetcher, options.webSearch);
    const request = buildOpenAIRequest(model, image, options);
    const response = await client.responses.parse(request, { signal: options.signal }).catch((error: unknown) => {
      if (error instanceof OpenAI.APIError && error.status) {
        throw new Error(`${model.provider} returned HTTP ${error.status}`, { cause: error });
      }
      throw error;
    });
    if (response.id) options.conversation?.responses.add(response.id);
    if (response.output_parsed == null) {
      const reason = response.incomplete_details?.reason ?? response.status ?? "unknown";
      throw new Error(`OpenAI returned no structured OCR result (status or reason: ${reason})`);
    }
    const tier = response.service_tier ?? request.service_tier;
    // Luna's catalog prices are for Fast, which costs twice as much as Standard.
    const rate = model.alias === "luna" ? (tier === "flex" ? 0.25 : tier === "default" ? 0.5 : 1) : 1;
    const cachedTokens = response.usage?.input_tokens_details?.cached_tokens ?? 0;
    const result = summarize(resultSchema.parse(response.output_parsed), response.usage?.input_tokens, response.usage?.output_tokens, rate, cachedTokens);
    if (request.tools?.length) {
      result.webSearchCalls = response.output.filter(
        (item) => item.type === "web_search_call" && item.status === "completed",
      ).length;
      const citations = new Map<string, WebCitation>();
      for (const item of response.output) {
        if (item.type !== "message") continue;
        for (const part of item.content) {
          if (part.type !== "output_text") continue;
          for (const annotation of part.annotations ?? []) {
            if (annotation.type !== "url_citation") continue;
            const url = URL.parse(annotation.url);
            if (url?.protocol !== "https:" && url?.protocol !== "http:") continue;
            citations.set(url.href, { title: annotation.title || url.hostname, url: url.href });
          }
        }
      }
      result.citations = [...citations.values()];
    }
    return result;
  }
  if (!image) throw new Error("A screenshot is required for this provider.");
  if (managed) fetcher = managedFetch(model.alias);
  const key = managed ? "" : await readApiKey(model.provider);
  const response = await fetcher(model.endpoint, {
    method: "POST",
    redirect: "error",
    headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" },
    body: JSON.stringify(buildRequest(model, image, options)),
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${model.provider} returned HTTP ${response.status}`);
  const body: any = await response.json();
  const result = resultSchema.parse(JSON.parse(body.choices?.[0]?.message?.content ?? ""));
  return summarize(result, body.usage?.prompt_tokens ?? body.usage?.input_tokens, body.usage?.completion_tokens ?? body.usage?.output_tokens);

  function summarize(result: OcrResult, inputTokens?: number, outputTokens?: number, rate = 1, cachedTokens = 0): InferenceResult {
    // All three OpenAI models in the catalog charge a tenth of the input rate for cache hits.
    if (model.alias === "custom" || inputTokens == null || outputTokens == null) return { result, elapsedMs: performance.now() - started, inputTokens, outputTokens };
    const billableInput = inputTokens - 0.9 * Math.min(inputTokens, cachedTokens);
    const cost = rate * (billableInput * model.inputPerMillion + outputTokens * model.outputPerMillion) / 1_000_000;
    return { result, elapsedMs: performance.now() - started, inputTokens, outputTokens, cost };
  }
}
