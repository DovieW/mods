import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODELS, modelByAlias } from "../src/models";
import { buildRequest, infer, openOpenAIConversation } from "../src/provider";
import { resultSchema, SYSTEM_PROMPT } from "../src/schema";
import { getConfiguredModel, readConfig, setConfiguredModel, updateConfig } from "../src/config";
import { renderUsage, summarizeUsage } from "../src/usage";
import { captureRegionCommand, notificationCommand } from "../src/desktop";
import { appendHistory, clearHistory, formatHistory, readHistory } from "../src/history";

let directory = "";
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "luna-ocr-test-")); process.env.XDG_CONFIG_HOME = directory; process.env.OPENAI_API_KEY = "test"; process.env.GROQ_API_KEY = "test"; });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); delete process.env.XDG_CONFIG_HOME; delete process.env.XDG_STATE_HOME; delete process.env.OPENAI_API_KEY; delete process.env.GROQ_API_KEY; });

test("catalog contains exactly eight direct vision models", () => { expect(MODELS).toHaveLength(8); expect(new Set(MODELS.map((model) => model.alias)).size).toBe(8); });
test("region capture bypasses the screenshot editor", () => {
  expect(captureRegionCommand("/tmp/capture.png")).toEqual([
    "flameshot", "gui", "--path", "/tmp/capture.png", "--accept-on-select",
  ]);
});
test("clipboard notification is brief, transient, and replaceable", () => {
  const command = notificationCommand("Copied: hello");
  expect(command).toContain("--transient");
  expect(command).toContain("--expire-time=2000");
  expect(command).toContain("--hint=string:x-canonical-private-synchronous:luna-ocr");
});
test("unknown model is rejected", () => expect(() => modelByAlias("bogus")).toThrow("Unknown model"));
test("empty contract rejects content", () => expect(() => resultSchema.parse({ kind: "empty", content: "x" })).toThrow());
test("literal whitespace survives validation", () => expect(resultSchema.parse({ kind: "text", content: "A\n  B" }).content).toBe("A\n  B"));
test("prompt always returns readable text in English", () => {
  expect(SYSTEM_PROMPT).toContain("Return all text in English");
  expect(SYSTEM_PROMPT).toContain("translate any non-English or mixed-language text");
  expect(SYSTEM_PROMPT).toContain("Do not explain, summarize, include the source text");
});
test("prompt names confidently recognized subjects before describing them", () => {
  expect(SYSTEM_PROMPT).toContain("confidently recognizable conventional identity");
  expect(SYSTEM_PROMPT).toContain("return only its canonical name");
  expect(SYSTEM_PROMPT).toContain("without guessing its identity");
});
test("assistant history retains only five explicitly labeled responses", async () => {
  process.env.XDG_STATE_HOME = directory;
  for (let index = 1; index <= 6; index += 1) await appendHistory(`answer ${index}`);
  const entries = await readHistory();
  expect(entries.map((entry) => entry.content)).toEqual(["answer 2", "answer 3", "answer 4", "answer 5", "answer 6"]);
  expect(formatHistory(entries)).toContain("Prior response 1");
  await clearHistory();
  expect(await readHistory()).toEqual([]);
});
test("configuration defaults to luna and persists atomically", async () => { expect(await getConfiguredModel()).toBe("luna"); await setConfiguredModel("groq-qwen"); expect(await getConfiguredModel()).toBe("groq-qwen"); });

test("model settings survive CLI model changes and concurrent updates", async () => {
  await Promise.all([
    updateConfig({ models: { luna: { reasoning: "high" } } }),
    updateConfig({ models: { luna: { serviceTier: "default" } } }),
    setConfiguredModel("groq-qwen"),
    updateConfig({ askWebSearch: true }),
    updateConfig({ askCopyResponse: false }),
  ]);
  expect(await readConfig()).toEqual({
    model: "groq-qwen",
    models: { luna: { reasoning: "high", serviceTier: "default" } },
    askWebSearch: true,
    askCopyResponse: false,
  });
  await expect(updateConfig({ models: { "groq-qwen": { serviceTier: "fast" } } })).rejects.toThrow("does not support");
  await updateConfig({ models: { luna: { reasoning: "none", serviceTier: "fast" } } });
  expect(await readConfig()).toEqual({ model: "groq-qwen", models: {}, askWebSearch: true, askCopyResponse: false });
});

describe("request adapters", () => {
  test("only supported OpenAI models use web search and Ask follows the conversation", () => {
    const image = "data:image/png;base64,eA==";
    const turns = [{ question: "What is this?", answer: "A status dialog." }];
    const luna = buildRequest(modelByAlias("luna"), image, { turns, webSearch: true });
    expect(luna.tools).toEqual([{ type: "web_search" }]);
    expect(luna.store).toBe(false);
    expect((luna.input as unknown[]).slice(1, 3)).toEqual([
      { role: "user", content: turns[0].question },
      { role: "assistant", content: turns[0].answer },
    ]);
    expect(buildRequest(modelByAlias("luna"), image).tools).toBeUndefined();
    expect(buildRequest(modelByAlias("gpt-5-nano"), image, { webSearch: true }).tools).toBeUndefined();
    expect(buildRequest(modelByAlias("groq-qwen"), image, { turns, webSearch: true }).tools).toBeUndefined();
  });
  test("Luna uses fast Responses and strict schema", () => { const request: any = buildRequest(modelByAlias("luna"), "data:image/png;base64,eA=="); expect(request.model).toBe("gpt-6-luna"); expect(request.service_tier).toBe("fast"); expect(request.reasoning).toEqual({ effort: "none" }); expect(request.text.format.strict).toBe(true); });
  test("custom assistant requests keep system instructions separate", () => {
    const request: any = buildRequest(modelByAlias("luna"), "data:image/png;base64,eA==", { systemPrompt: "system", userText: "question" });
    expect(request.input[0]).toEqual({ role: "system", content: "system" });
    expect(request.input[1].content[0].text).toBe("question");
  });
  test("Groq uses JSON mode", () => { const request: any = buildRequest(modelByAlias("groq-qwen"), "data:image/png;base64,eA=="); expect(request.response_format.type).toBe("json_object"); });
  test("saved choices are translated to model-specific request parameters", () => {
    const image = "data:image/png;base64,eA==";
    expect(buildRequest(modelByAlias("luna"), image, { settings: { reasoning: "high", serviceTier: "default" } }))
      .toMatchObject({ service_tier: "default", reasoning: { effort: "high" } });
    expect(buildRequest(modelByAlias("gpt-5-nano"), image)).toMatchObject({ reasoning: { effort: "minimal" } });
    expect(buildRequest(modelByAlias("groq-qwen"), image, { settings: { reasoning: "default" } }))
      .toMatchObject({ reasoning_effort: "default" });
    expect(buildRequest(modelByAlias("cerebras-gemma"), image, { settings: { reasoning: "low" } }))
      .toMatchObject({ reasoning_effort: "low" });
    expect(buildRequest(modelByAlias("baseten-inkling-small"), image, { settings: { reasoning: "medium" } }))
      .toMatchObject({ reasoning_effort: "medium" });
    expect(buildRequest(modelByAlias("together-qwen"), image, { settings: { reasoning: "default" } }))
      .toMatchObject({ chat_template_kwargs: { enable_thinking: true } });
  });
});

test("inference validates and computes cost", async () => {
  const fetcher = (async (url: URL, request: RequestInit) => {
    expect(String(url)).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(String(request.body)).text.format.schema.required).toEqual(["kind", "content"]);
    return Response.json({
      status: "completed",
      output: [{
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: JSON.stringify({ kind: "text", content: "hello" }) }],
      }],
      usage: { input_tokens: 1000, output_tokens: 10 },
    });
  }) as unknown as typeof fetch;
  const output = await infer(modelByAlias("gpt-5-nano"), new Uint8Array([1]), "image/png", fetcher);
  expect(output.result.content).toBe("hello");
  expect(output.cost).toBeCloseTo(0.000054);
});

test("OpenAI follow-ups use the conversation ID and account for cached input", async () => {
  const requests: string[] = [];
  const fetcher = (async (url: URL, request: RequestInit) => {
    const path = new URL(url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path === "/v1/conversations") return Response.json({ id: "conv_test" });
    if (request.method === "DELETE") return Response.json({ deleted: true });
    if (path === "/v1/conversations/conv_test/items") {
      return Response.json({ data: [{ id: "msg_test" }], has_more: false });
    }
    expect(path).toBe("/v1/responses");
    expect(JSON.parse(String(request.body))).toMatchObject({
      conversation: "conv_test",
      input: [{ role: "user", content: [{ type: "input_text", text: "And then?" }] }],
    });
    return Response.json({
      id: "resp_test",
      status: "completed",
      output: [{ type: "message", role: "assistant", content: [
        { type: "output_text", text: JSON.stringify({ kind: "description", content: "It continued." }) },
      ] }],
      usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 800 }, output_tokens: 10 },
    });
  }) as unknown as typeof fetch;

  const model = modelByAlias("luna");
  const conversation = await openOpenAIConversation(model, fetcher, false, new AbortController().signal);
  try {
    const answer = await infer(model, null, "image/png", fetcher, { conversation, userText: "And then?" });
    expect(answer.result.content).toBe("It continued.");
    expect(answer.cost).toBeCloseTo(0.000066, 9);
  } finally {
    await conversation.close();
  }
  expect(requests).toEqual([
    "POST /v1/conversations",
    "POST /v1/responses",
    "GET /v1/conversations/conv_test/items",
    "DELETE /v1/conversations/conv_test/items/msg_test",
    "DELETE /v1/conversations/conv_test",
    "DELETE /v1/responses/resp_test",
  ]);
});

test("usage summary aggregates models and marks unknown costs", () => {
  const entries = [
    { timestamp: "2026-01-01T00:00:00Z", alias: "luna", provider: "openai", inputTokens: 100, outputTokens: 5, cost: 0.001, elapsedMs: 200 },
    { timestamp: "2026-01-01T00:00:01Z", alias: "luna", provider: "openai", elapsedMs: 400 },
  ];
  const row = summarizeUsage(entries).get("luna")!;
  expect(row.calls).toBe(2);
  expect(row.unknownCostCalls).toBe(1);
  expect(renderUsage(entries)).toContain("Total estimated cost: $0.001000");
});
