import { activityDetail, activityFailure } from "../domain/activity";
import { controls, allowed } from "./controls";
import type {
  ResponseInput,
  ResponseInputItem,
} from "openai/resources/responses/responses";
import type {
  AgentInputItem,
  AgentOutputType,
  RunState,
  StreamedRunResult,
} from "@openai/agents-core";
import { z } from "zod";
import {
  openConversationProvider,
  readAiProviderProfile,
  type AiProviderProfile,
} from "../../ai-provider/public";
import {
  fail,
  succeed,
  type PreparedChange,
  programReadable,
  toolText,
  type ToolResult,
} from "../domain/tools";
import { assistantInstructions } from "../domain/instructions";
import type { catalog } from "./catalog";
import {
  checkpointFingerprint,
  clearCheckpoint,
  saveCheckpoint,
  type Checkpoint,
} from "./checkpoint";

type Provider = Awaited<ReturnType<typeof openConversationProvider>>;
type CallOutput = ResponseInputItem.FunctionCallOutput;
type Trace = {
  id: string;
  name: string;
  status: "running" | "done" | "error" | "review";
  detail?: string;
};
export type Review = { changes: string[]; decide: (decision: boolean) => void };
type Events = {
  text: (delta: string) => void;
  activity: (event: Trace) => void;
  reasoning: (summary: string) => void;
  review: (request: Review | null) => void;
};
const callShape = z.object({
  type: z.literal("function_call"),
  name: z.string().max(96),
  arguments: z.string().max(15000),
  call_id: z.string().min(1).max(256),
  caller: z
    .union([
      z.object({ type: z.literal("direct") }),
      z.object({
        type: z.literal("program"),
        caller_id: z.string().min(1).max(256),
      }),
    ])
    .nullish(),
});

function textOf(value: unknown) {
  if (!Array.isArray(value)) return "";
  return value
    .map((part: unknown) => {
      if (!part || typeof part !== "object" || !("type" in part)) return "";
      if (
        (part.type === "input_text" || part.type === "output_text") &&
        "text" in part &&
        typeof part.text === "string"
      )
        return part.text;
      if (
        part.type === "refusal" &&
        "refusal" in part &&
        typeof part.refusal === "string"
      )
        return part.refusal;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export function historyMessages(
  items: unknown[],
): { role: "user" | "assistant"; text: string }[] {
  return items.flatMap((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      !("type" in item) ||
      item.type !== "message" ||
      !("role" in item) ||
      (item.role !== "user" && item.role !== "assistant") ||
      !("content" in item)
    )
      return [];
    const text = textOf(item.content);
    return text ? [{ role: item.role, text }] : [];
  });
}

function output(
  call: z.infer<typeof callShape>,
  result: ToolResult,
): CallOutput {
  const json = toolText(result);
  return {
    type: "function_call_output",
    call_id: call.call_id,
    output:
      json.length <= 32_000
        ? json
        : JSON.stringify(
            fail("Output is too large. Request a smaller result."),
          ),
    ...(call.caller ? { caller: call.caller } : {}),
  };
}

function review(
  changes: string[],
  signal: AbortSignal,
  show: Events["review"],
) {
  signal.throwIfAborted();
  return new Promise<boolean>((resolve) => {
    function decide(decision: boolean) {
      signal.removeEventListener("abort", stop);
      show(null);
      resolve(decision && !signal.aborted);
    }
    function stop() {
      decide(false);
    }
    signal.addEventListener("abort", stop, { once: true });
    show({ changes, decide });
  });
}

function failure(error: unknown) {
  return fail(
    error instanceof Error
      ? error.message.slice(0, 220)
      : "The operation failed.",
  );
}

export async function runTurn(
  provider: Provider,
  profile: AiProviderProfile,
  id: string,
  prompt: string,
  tools: ReturnType<typeof catalog>,
  events: Events,
  signal: AbortSignal,
  restored?: Checkpoint,
  generation: Pick<
    AiProviderProfile["settings"],
    "model" | "tier" | "effort"
  > = profile.settings,
  localHistory?: AgentInputItem[],
  useHostedTools = true,
) {
  const { model, tier, effort } = generation;
  const fingerprint = checkpointFingerprint(profile);
  async function checkProfile() {
    signal.throwIfAborted();
    const latest = await readAiProviderProfile();
    if (
      checkpointFingerprint(latest) !== fingerprint ||
      !latest.settings.models.includes(model)
    )
      throw Error(
        "The AI provider or Browser Mods profile changed. Start a new turn.",
      );
    signal.throwIfAborted();
  }
  if (
    restored &&
    (restored.fingerprint !==
      checkpointFingerprint(profile, restored.model === undefined) ||
      (restored.model ?? profile.settings.model) !== model ||
      restored.windowId !== tools.windowId ||
      restored.mode !== tools.mode ||
      restored.expires <= Date.now())
  )
    throw Error(
      "The previous review no longer matches this window, profile or access mode.",
    );
  if (!restored) {
    await clearCheckpoint(id);
    const history = localHistory ? { data: [] } : await provider.items(id, 100);
    // Close any unfinished calls from a stopped turn before sending new input.
    // Browser actions are never reconstructed from a provider transcript.
    const pending: ResponseInput = [];
    const resolved = new Set(
      history.data.flatMap((item) =>
        item.type === "function_call_output" ? [item.call_id] : [],
      ),
    );
    for (const item of [...history.data].reverse()) {
      const call = callShape.safeParse(item);
      if (call.success && !resolved.has(call.data.call_id))
        pending.push(
          output(
            call.data,
            fail("Previous turn was interrupted. No action was replayed."),
          ),
        );
    }
    if (pending.length) {
      await checkProfile();
      const recovered = await provider.respond(
        {
          conversation: id,
          input: pending,
          instructions:
            "The previous turn was stopped. Acknowledge interruption briefly and do not call any tools.",
          tools: [],
          max_output_tokens: 1000,
        },
        () => {},
      );
      if (recovered.status !== "completed")
        throw Error(
          "The previous turn could not be recovered. Start a new chat.",
        );
    }
  }
  const [
    { Agent, Runner, RunState: RestorableState, MaxTurnsExceededError, tool },
    { OpenAIProvider, programmaticToolCallingTool },
  ] = await Promise.all([
    import("@openai/agents-core"),
    import("@openai/agents-openai"),
  ]);
  const policy = await controls();
  const hostedTools = useHostedTools && policy.values.programmatic;
  const registered = tools
    .entries()
    .filter((t) => allowed(t.name, tools.mode, policy));
  const permissionKey = "mods.assistant.permissionMode." + profile.id;
  const permissionMode = restored
    ? "manual"
    : (await chrome.storage.local.get(permissionKey))[permissionKey];
  const approved = new Map<string, PreparedChange>();
  const seen = new Set<string>(restored?.seen);
  const attempted = new Set<string>(restored?.attempted);
  let toolCalls = restored?.calls ?? 0;
  let programCalls = restored?.programCalls ?? 0;
  let bytes = restored?.bytes ?? 0;
  const deadline = performance.now() + 300_000;
  let pendingMutation: Promise<unknown> = Promise.resolve();
  function serialize<T>(fn: () => Promise<T>) {
    const next = pendingMutation.then(() =>
      navigator.locks.request(
        "mods.assistant.browser-mutations",
        { signal },
        fn,
      ),
    );
    pendingMutation = next.catch(() => {});
    return next;
  }
  const agentTools = registered.map((entry) =>
    tool({
      name: entry.name,
      description: entry.description,
      parameters: entry.schema,
      ...(hostedTools
        ? {
            allowedCallers: programReadable(entry)
              ? ["direct", "programmatic"]
              : ["direct"],
          }
        : {}),
      needsApproval: entry.access === "review",
      async execute(args: unknown, _context, details) {
        const request = details?.toolCall;
        const callId = request?.callId;
        if (!callId || seen.has(callId))
          return JSON.stringify(fail("Missing or repeated tool call ID."));
        const id = callId;
        seen.add(id);
        if (
          ++toolCalls > 120 ||
          bytes >= 420_000 ||
          performance.now() >= deadline
        )
          return JSON.stringify(
            fail("Tool budget reached. Summarize with the available results."),
          );
        if (request.caller?.type === "program") {
          if (!programReadable(entry))
            return JSON.stringify(fail("Hosted programs can only read."));
          programCalls++;
        }
        events.activity({
          id: callId,
          name: entry.name,
          status: "running",
          detail: activityDetail(entry, args, tools.hostFor),
        });
        async function execute() {
          await checkProfile();
          if (entry.access === "review") {
            const change = approved.get(id);
            approved.delete(id);
            if (!change) return fail("This action requires explicit approval.");
            await change.check();
            await checkProfile();
            return succeed(await change.apply());
          }
          const value = await entry.run(args, { signal });
          return "preview" in value
            ? fail("Unexpected action proposal.")
            : value;
        }
        let result: ToolResult;
        try {
          result = await (entry.access === "read"
            ? execute()
            : serialize(execute));
        } catch (error) {
          signal.throwIfAborted();
          result = failure(error);
        }
        const json = toolText(result);
        if (json.length > 32_000 || bytes + json.length > 420_000) {
          result = fail("Output is too large. Request a smaller result.");
        } else {
          bytes += json.length;
        }
        events.activity({
          id: callId,
          name: entry.name,
          status: result.ok ? "done" : "error",
          detail: activityDetail(entry, args, tools.hostFor, result),
        });
        return result.ok && result.imageUrl
          ? [
              { type: "text" as const, text: json },
              {
                type: "image" as const,
                image: result.imageUrl,
                detail: "high" as const,
              },
            ]
          : toolText(result);
      },
    }),
  );
  const modelSettings = {
    store: !localHistory,
    maxTokens: 6500,
    reasoning: {
      summary: "auto" as const,
      ...(effort !== "provider" ? { effort } : {}),
    },
    ...(tier !== "provider" ? { providerData: { service_tier: tier } } : {}),
  };
  const modelProvider = new OpenAIProvider({
    openAIClient: provider.client,
    useResponses: true,
    useResponsesWebSocket: false,
  });
  const runner = new Runner({
    modelProvider,
    tracingDisabled: true,
    traceIncludeSensitiveData: false,
  });
  const agent = new Agent<unknown, AgentOutputType>({
    name: "Browser Mods",
    instructions:
      assistantInstructions(
        tools.mode,
        tools.hasCurrent,
        tools.currentIsWeb,
        tools.hasPrevious,
        policy.values.api,
      ) + tools.meetingInstructions,
    model,
    modelSettings,
    tools: hostedTools
      ? [programmaticToolCallingTool(), ...agentTools]
      : agentTools,
  });
  type State = RunState<unknown, typeof agent>;
  let next: string | State | AgentInputItem[] = restored
    ? await RestorableState.fromString<unknown, typeof agent>(
        agent,
        restored.state,
      )
    : localHistory
      ? [...localHistory, { role: "user", content: prompt }]
      : prompt;
  let restoring = restored;

  try {
    for (;;) {
      await checkProfile();
      let state: State;
      if (restoring && typeof next !== "string" && !Array.isArray(next)) {
        state = next;
      } else {
        const result: StreamedRunResult<unknown, typeof agent> =
          await runner.run(agent, next, {
            stream: true,
            ...(!localHistory ? { conversationId: id } : {}),
            signal,
            maxTurns: 32,
            toolExecution: { maxFunctionToolConcurrency: 4 },
          });
        for await (const event of result) {
          if (!localHistory && event.type === "raw_model_stream_event") {
            if (event.data.type === "response_done")
              provider.rememberResponse(event.data.response.id);
            if (event.data.type === "response_started") {
              const response: unknown = event.data.providerData?.response;
              if (response && typeof response === "object" && "id" in response)
                provider.rememberResponse(response.id);
            }
          }
          signal.throwIfAborted();
          if (
            event.type === "raw_model_stream_event" &&
            event.data.type === "output_text_delta"
          )
            events.text(event.data.delta);
          if (
            event.type === "run_item_stream_event" &&
            event.item.type === "reasoning_item"
          ) {
            const summary = event.item.rawItem.content
              .map((part) => part.text)
              .join("\n");
            if (summary) events.reasoning(summary);
          }
        }
        await result.completed;
        await provider.clearResponseCopies();
        signal.throwIfAborted();
        if (!result.interruptions.length) {
          const text: unknown = result.finalOutput;
          if (typeof text !== "string" || !text.trim())
            throw Error("The provider returned no answer.");
          return {
            text,
            calls: toolCalls,
            programCalls,
            tokens: result.state.usage.totalTokens,
          };
        }
        state = result.state;
      }
      const interruptions = state.getInterruptions();
      if (!interruptions.length)
        throw Error("The saved review is no longer available.");
      const proposals: {
        callId: string;
        change: PreparedChange;
        item: (typeof interruptions)[number];
      }[] = [];
      for (const item of interruptions) {
        await checkProfile();
        const call = item.rawItem;
        if (call.type !== "function_call") {
          state.reject(item, { message: "This action cannot be approved." });
          continue;
        }
        const registeredTool = registered.find((t) => t.name === call.name);
        try {
          if (
            !registeredTool ||
            registeredTool.access !== "review" ||
            call.caller?.type === "program"
          )
            throw Error("This action cannot be approved.");
          if (
            toolCalls >= 120 ||
            bytes >= 420_000 ||
            performance.now() >= deadline
          )
            throw Error(
              "Tool budget reached. Summarize with the available results.",
            );
          const args: unknown = JSON.parse(call.arguments);
          const key = call.name + ":" + JSON.stringify(args);
          if (!restoring && attempted.has(key))
            throw Error("This proposal already appeared in this turn.");
          attempted.add(key);
          const change = await registeredTool.run(args, { signal });
          if (!("preview" in change))
            throw Error(change.ok ? "Missing action preview." : change.error);
          const previous = restoring?.proposals.find(
            ([id]) => id === call.callId,
          );
          if (
            restoring &&
            (previous?.[1] !== change.preview ||
              previous[2] !== (change.version ?? null))
          )
            throw Error("This action changed while the review was closed.");
          proposals.push({ callId: call.callId, change, item });
          events.activity({
            id: call.callId,
            name: call.name,
            status:
              permissionMode === "full" && !change.requiresConfirmation
                ? "running"
                : "review",
            detail: activityDetail(
              registeredTool,
              args,
              tools.hostFor,
              permissionMode === "full" && !change.requiresConfirmation
                ? undefined
                : "review",
            ),
          });
        } catch (error) {
          signal.throwIfAborted();
          const message =
            error instanceof Error
              ? error.message
              : "Could not prepare this action.";
          state.reject(item, { message });
          events.activity({
            id: call.callId,
            name: call.name,
            status: "error",
            detail: activityFailure(message),
          });
        }
      }
      if (proposals.length) {
        await saveCheckpoint(id, {
          fingerprint,
          hostedTools,
          model,
          tier,
          effort,
          windowId: tools.windowId,
          mode: tools.mode,
          expires: Date.now() + 10 * 60 * 1000,
          state: JSON.stringify(state),
          targets: tools.targets(),
          proposals: proposals.map(({ callId, change }) => [
            callId,
            change.preview,
            change.version ?? null,
          ]),
          attempted: [...attempted],
          seen: [...seen],
          calls: toolCalls,
          programCalls,
          bytes,
        });
        signal.throwIfAborted();
      }
      restoring = undefined;
      const allow =
        proposals.length &&
        ((permissionMode === "full" &&
          !proposals.some(({ change }) => change.requiresConfirmation)) ||
          (await review(
            proposals.map(({ change }) => change.preview),
            signal,
            events.review,
          )));
      await checkProfile();
      await clearCheckpoint(id);
      await checkProfile();
      let checkFailure = "";
      if (allow) {
        try {
          for (const { change } of proposals) await change.check();
        } catch (error) {
          checkFailure =
            error instanceof Error ? error.message : "The proposal changed.";
        }
      }
      for (const { callId, change, item } of proposals) {
        if (allow && !checkFailure) {
          approved.set(callId, change);
          state.approve(item);
        } else {
          const message = checkFailure || "The user declined the proposal.";
          state.reject(item, { message });
          events.activity({
            id: callId,
            name:
              item.rawItem.type === "function_call"
                ? item.rawItem.name
                : "Unknown tool",
            status: "error",
            detail: activityFailure(message),
          });
        }
      }
      next = state;
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof MaxTurnsExceededError) {
      const summary =
        "The run reached its turn limit. Review the tool activity for actions already completed.";
      return {
        text: summary,
        calls: toolCalls,
        programCalls,
        tokens: error.state?.usage.totalTokens ?? 0,
      };
    }
    throw Error(
      "The provider could not finish this run. Review the tool activity for completed actions.",
    );
  } finally {
    await Promise.allSettled([
      modelProvider.close(),
      provider.clearResponseCopies(),
    ]);
  }
}
