import { z } from "zod";
import { zodResponseFormat, zodTextFormat } from "openai/helpers/zod";
import {
  AiProviderRequestError,
  openProvider,
  type AiProviderProfile,
} from "./text";

type Tool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};
type ToolAnswer = { output: unknown; sourceBytes?: number };
const call = z.object({
  name: z.string().max(96),
  arguments: z.string().max(4096),
});
const responseOutput = z.array(z.looseObject({ type: z.string() })).max(64);
const response = z.object({
  status: z.string().optional(),
  output: responseOutput,
  output_text: z.string().optional(),
  incomplete_details: z.object({ reason: z.string().optional() }).nullish(),
});
const chat = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.looseObject({
          role: z.literal("assistant"),
          content: z.string().nullish(),
          refusal: z.string().nullish(),
          tool_calls: z
            .array(
              z.object({
                id: z.string().min(1).max(256),
                type: z.literal("function"),
                function: call,
              }),
            )
            .max(32)
            .optional(),
        }),
      }),
    )
    .min(1),
});
const responseCall = call.extend({ call_id: z.string().min(1).max(256) });
const outputText = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});
type ToolBudget = {
  calls: number;
  rounds: number;
  sourceBytes: number;
  outputBytes: number;
  explorationMs: number;
};
const finalInstruction =
  "The investigation budget has ended. Answer now using the tool results already provided. State any limits in the evidence or coverage.";

export async function requestAiTools(
  profile: AiProviderProfile,
  task: {
    instructions: string;
    input: string;
    tools: Tool[];
    budget: ToolBudget;
    answerFormat: { name: string; schema: z.ZodType };
  },
  execute: (
    name: string,
    args: string,
    sourceBytes: number,
  ) => Promise<ToolAnswer>,
  signal: AbortSignal,
) {
  const provider = await openProvider(profile, signal);
  const { instructions, input, tools, budget, answerFormat } = task;
  const { schema, name } = answerFormat;
  const structured =
    provider.api === "responses"
      ? { text: { format: zodTextFormat(schema, name) } }
      : { response_format: zodResponseFormat(schema, name) };
  let useStructuredOutput = true;
  const history: Record<string, unknown>[] = [{ role: "user", content: input }];
  let calls = 0;
  let rounds = 0;
  let remainingSource = budget.sourceBytes;
  let remainingOutput = budget.outputBytes;
  const explorationEnd = performance.now() + budget.explorationMs;
  const callIds = new Set<string>();
  const completed = new Set<string>();
  const encoder = new TextEncoder();
  for (;;) {
    signal.throwIfAborted();
    const final =
      calls >= budget.calls ||
      rounds >= budget.rounds ||
      remainingOutput <= 0 ||
      performance.now() >= explorationEnd;
    const guidance = final
      ? instructions + "\n" + finalInstruction
      : instructions;
    const outcome = await provider
      .send(
        provider.api === "responses"
          ? {
              ...provider.responses,
              instructions: guidance,
              input: history,
              ...(useStructuredOutput && structured),
              max_output_tokens: final ? 4000 : 2800,
              store: false,
              ...(profile.settings.provider === "openai"
                ? { include: ["reasoning.encrypted_content"] }
                : {}),
              ...(!final && {
                tools: tools.map((tool) => ({
                  ...tool,
                  type: "function",
                  strict: true,
                })),
              }),
            }
          : {
              ...provider.chat,
              messages: [{ role: "system", content: guidance }, ...history],
              ...(useStructuredOutput && structured),
              ...(!final && {
                tools: tools.map((tool) => ({
                  type: "function",
                  function: tool,
                })),
              }),
            },
      )
      .then((raw) => ({ raw }) as const)
      .catch((error: unknown) => {
        signal.throwIfAborted();
        if (
          useStructuredOutput &&
          profile.settings.provider === "custom" &&
          error instanceof AiProviderRequestError &&
          (error.status === 400 || error.status === 422)
        ) {
          return { retryWithoutSchema: true } as const;
        }
        const endpoint = new URL(profile.settings.base).host;
        const format =
          provider.api === "responses" ? "Responses" : "Chat Completions";
        const stage = `AI Search request ${rounds + 1} to ${endpoint} (${format})`;
        if (error instanceof AiProviderRequestError) {
          const status = error.status
            ? ` returned HTTP ${error.status}`
            : " failed";
          const hint =
            error.status && [400, 404, 422].includes(error.status)
              ? " AI Search requires a model and endpoint with function calling."
              : "";
          throw Error(`${stage}${status}. ${error.message}${hint}`);
        }
        if (error instanceof SyntaxError)
          throw Error(
            `${stage} returned a response body that was not valid JSON.`,
          );
        if (error instanceof DOMException && error.name === "TimeoutError")
          throw Error(`${stage} timed out before the provider replied.`);
        throw Error(
          `${stage} failed before receiving a readable response. Check network access and the provider settings.`,
        );
      });
    signal.throwIfAborted();
    if ("retryWithoutSchema" in outcome) {
      useStructuredOutput = false;
      continue;
    }
    const { raw } = outcome;
    let text: string | undefined;
    let queued: { id: string; name: string; arguments: string }[];
    if (provider.api === "responses") {
      const parsed = response.safeParse(raw);
      if (!parsed.success)
        throw Error(
          "AI Search could not read the Responses payload. Expected an output array with response items.",
        );
      if (parsed.data.status && parsed.data.status !== "completed") {
        const reason = parsed.data.incomplete_details?.reason;
        throw Error(
          reason === "max_output_tokens"
            ? "The provider hit its output token limit before finishing the AI Search answer."
            : reason === "content_filter"
              ? "The provider stopped the AI Search answer because of its content filter."
              : "The Responses provider did not finish the AI Search request.",
        );
      }
      const { output } = parsed.data;
      queued = output
        .filter((item) => item.type === "function_call")
        .map((item) => {
          const value = responseCall.parse(item);
          return {
            id: value.call_id,
            name: value.name,
            arguments: value.arguments,
          };
        });
      const parts = output
        .filter((item) => item.type === "message")
        .flatMap((item) => outputText.parse(item).content);
      if (!queued.length && parts.some(({ type }) => type === "refusal"))
        throw Error(
          "The provider declined to answer the Page Scripts question.",
        );
      text =
        parsed.data.output_text ||
        parts
          .filter((part) => part.type === "output_text")
          .map((part) => part.text ?? "")
          .join("\n");
      history.push(...output);
    } else {
      const parsed = chat.safeParse(raw);
      const choice = parsed.success ? parsed.data.choices[0] : undefined;
      if (!choice)
        throw Error(
          "AI Search could not read the Chat Completions payload. Expected an assistant message in choices[0].",
        );
      if (
        choice.finish_reason &&
        !["stop", "tool_calls"].includes(choice.finish_reason)
      ) {
        throw Error(
          choice.finish_reason === "length"
            ? "The provider hit its output token limit before finishing the AI Search answer."
            : choice.finish_reason === "content_filter"
              ? "The provider stopped the AI Search answer because of its content filter."
              : "The Chat Completions provider did not finish the AI Search request.",
        );
      }
      if (choice.message.refusal)
        throw Error(
          "The provider declined to answer the Page Scripts question.",
        );
      text = choice.message.content ?? undefined;
      queued = (choice.message.tool_calls ?? []).map((item) => ({
        id: item.id,
        ...item.function,
      }));
      history.push(choice.message);
    }
    if (!queued.length) {
      if (!text?.trim() || text.length > 16000)
        throw Error("The provider did not return usable AI Search results.");
      return {
        text: text.trim(),
        limited: final,
        structured: useStructuredOutput,
      };
    }
    if (final)
      throw Error(
        "The provider requested tools after the final answer was requested.",
      );
    rounds++;
    for (const next of queued) {
      signal.throwIfAborted();
      if (callIds.has(next.id))
        throw Error("The provider repeated a tool call ID.");
      callIds.add(next.id);
      const key = JSON.stringify([next.name, next.arguments]);
      let content = JSON.stringify({
        error: "Investigation budget exhausted. Use prior tool results.",
      });
      if (
        calls < budget.calls &&
        remainingOutput > 0 &&
        performance.now() < explorationEnd
      ) {
        calls++;
        const answer = completed.has(key)
          ? {
              output: {
                error: "This tool request already ran. Use the earlier result.",
              },
            }
          : tools.some((tool) => tool.name === next.name)
            ? await execute(
                next.name,
                next.arguments,
                Math.min(remainingSource, remainingOutput),
              )
            : { output: { error: "Unknown tool" } };
        const encoded = JSON.stringify(answer.output);
        const outputBytes = encoder.encode(encoded).length;
        const sourceBytes = answer.sourceBytes ?? 0;
        if (outputBytes <= remainingOutput && sourceBytes <= remainingSource) {
          content = encoded;
          remainingOutput -= outputBytes;
          remainingSource -= sourceBytes;
          completed.add(key);
        } else remainingOutput = 0;
      }
      history.push(
        provider.api === "responses"
          ? { type: "function_call_output", call_id: next.id, output: content }
          : { role: "tool", tool_call_id: next.id, content },
      );
    }
  }
}
