import type { MeetingLink } from "../../../contracts/meeting";
import { liveQuestion } from "../adapters/meetings";
import { Checkbox } from "../../../ui/checkbox";
import { ScreenshotAccess, useScreenshotRetry } from "./screenshot-access";
import { activityDetail } from "../domain/activity";
import { toolText } from "../domain/tools";
import { codexPrompt, codexDefinition } from "../domain/instructions";
import { allowed, controls } from "../adapters/controls";
import { useControls } from "./use-controls";
import { DictationModel } from "./dictation-model";
import { Brain, Zap, History, Plus, Settings, X } from "lucide-react";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverPortal,
  PopoverTrigger,
} from "@radix-ui/react-popover";
import {
  readLocalCodex,
  saveLocalCodex,
  pairLocalCodex,
} from "../adapters/codex-local";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import {
  readCodexPreferences,
  saveCodexPreferences,
  hasCodexAccess,
  requestCodexAccess,
  requestCodexSite,
  codexModels,
  codexTools,
  openCodex,
} from "../adapters/codex";
import {
  activeTab,
  previousWebTab,
  siteGrant,
  type ScopeMode,
} from "../adapters/scope";
import type { Review } from "../adapters/turn";
import { catalog } from "../adapters/catalog";
import { fail, succeed } from "../domain/tools";
import {
  ChatMessage,
  Confirmation,
  MessageScroller,
  PromptInput,
  ToolActivity,
  updateActivity,
  type Activity,
  type Message,
} from "./chat-elements";
import type { Chat } from "../adapters/conversations";

const indexSchema = z.array(
  z.object({ id: z.uuid(), title: z.string(), updated: z.number() }),
);
const settingsSchema = z.object({
  autoConnect: z.boolean().default(true),
  program: z
    .enum(["standard", "daybreakBlue", "daybreakRed"])
    .default("standard"),
  execution: z
    .enum(["read-only", "workspace-write", "danger-full-access"])
    .default("read-only"),
  workspace: z.string().default(""),
  model: z.string(),
  effort: z.string(),
  tier: z.string(),
  mode: z.enum(["tab", "all"]),
  permission: z.enum(["manual", "full"]),
});
const defaults = {
  autoConnect: true,
  execution: "read-only",
  workspace: "",
  program: "standard",
  model: "",
  effort: "",
  tier: "",
  mode: "tab",
  permission: "manual",
} as const;
const accountSchema = z.object({
  account: z.object({ type: z.string() }).nullable(),
});
const turnPage = z.object({
  data: z.array(z.object({ items: z.array(z.unknown()) })),
  nextCursor: z.string().nullish(),
});
const item = z.object({
  type: z.string(),
  text: z.string().optional(),
  content: z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .optional(),
});
type Connection = Awaited<ReturnType<typeof openCodex>>;
type Model = z.infer<typeof codexModels>["data"][number];
type Notice = Parameters<Parameters<typeof openCodex>[2]>[0];

export function CodexPanel({
  visible,
  meeting,
  onJump,
  draft,
  setDraft,
  profile,
  windowId,
}: {
  meeting?: MeetingLink | undefined;
  onJump?: ((at: number) => void) | undefined;
  draft: string;
  setDraft: (value: string) => void;
  profile: string;
  windowId: number;
  visible: boolean;
}) {
  const baseKey = "mods.assistant.codex." + profile;
  const key = baseKey + (meeting ? "." + meeting.id : "");
  const [chats, setChats] = useState<Chat[]>([]);
  const [selected, setSelected] = useState<Chat>();
  const [messages, setMessages] = useState<Message[]>([]);

  const [stream, setStream] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [items, setItems] = useState<Activity[]>([]);
  const [review, setReview] = useState<Review>();
  const toolAccess = useControls();
  const [settings, setSettings] =
    useState<z.infer<typeof settingsSchema>>(defaults);
  const [models, setModels] = useState<Model[]>([]);
  const [environment, setEnvironment] = useState("");
  const [error, setError] = useState("");
  const [login, setLogin] = useState<{
    id: string;
    url: string;
    code: string;
  }>();
  const [local, setLocal] = useState(false);
  const [pairCode, setPairCode] = useState("");
  const [menuElement, setMenuElement] = useState<HTMLDivElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [accountStatus, setAccountStatus] = useState<
    "unchecked" | "signed-in" | "signed-out" | "unavailable"
  >("unchecked");
  const signedIn = accountStatus === "signed-in";
  const [busy, setBusy] = useState(false);
  const [chatReady, setChatReady] = useState(true);
  const screenshotRetry = useScreenshotRetry();
  const [running, setRunning] = useState(false);
  const [rename, setRename] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const [cursor, setCursor] = useState<string>();
  const life = useRef<AbortController | null>(null);
  const connection = useRef<Connection | undefined>(undefined);
  const [autoStart, setAutoStart] = useState(false);
  const operation = useRef(false);
  const notify = useRef<((message: Notice) => void) | undefined>(undefined);
  const cancelTurn = useRef<(() => void) | undefined>(undefined);
  const loginId = useRef<string | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    void readLocalCodex().then((value) => {
      if (!controller.signal.aborted) setLocal(value.enabled);
    });
    void readCodexPreferences([
      key,
      baseKey + ".settings",
      key + ".selected",
    ]).then((stored) => {
      if (controller.signal.aborted) return;
      const list = indexSchema.safeParse(stored[key]);
      if (list.success) {
        setChats(list.data);
        const saved = list.data.find(
          (chat) => chat.id === stored[key + ".selected"],
        );
        setSelected(saved);
        setChatReady(!saved);
      }
      const prefs = settingsSchema.safeParse(stored[baseKey + ".settings"]);
      if (prefs.success) setSettings(prefs.data);
      if (!prefs.success || prefs.data.autoConnect)
        void hasCodexAccess()
          .then((ok) => {
            if (ok && !controller.signal.aborted) setAutoStart(true);
          })
          .catch(reportError);
    });
    return () => {
      controller.abort();
      cancelTurn.current?.();
      connection.current = undefined;
      life.current = null;
    };
  }, [key]);

  function connect() {
    void perform(async (c) => {
      if ((await refresh(c)) && selected && !chatReady) await load(c, selected);
    });
  }
  useEffect(() => {
    if (!visible || !autoStart) return;
    setAutoStart(false);
    if (settings.autoConnect && !connection.current) connect();
  }, [autoStart, visible]);

  function change(patch: Partial<typeof settings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    void saveCodexPreferences({ [baseKey + ".settings"]: next });
  }

  async function perform(
    fn: (c: Connection, signal: AbortSignal) => Promise<void>,
  ) {
    const signal = life.current?.signal;
    if (!signal || signal.aborted || operation.current) return;
    operation.current = true;
    setError("");
    setBusy(true);
    try {
      const c =
        connection.current ??
        (await openCodex(profile, signal, (event) => {
          if (
            event.method === "account/login/completed" &&
            event.params?.loginId === loginId.current
          ) {
            loginId.current = undefined;
            setLogin(undefined);
            const active = connection.current;
            if (event.params?.success === true && active)
              void refresh(active).catch(reportError);
            else setError("Codex sign-in did not finish.");
          } else if (
            event.method === "account/updated" &&
            !event.params?.authMode
          ) {
            setAccountStatus("signed-out");
            setModels([]);
          } else notify.current?.(event);
        }));
      if (!connection.current) {
        c.signal.addEventListener(
          "abort",
          () => {
            if (connection.current !== c) return;
            connection.current = undefined;
            setAccountStatus("unchecked");
            setModels([]);
            setEnvironment("");
            loginId.current = undefined;
            setLogin(undefined);
          },
          { once: true },
        );
      }
      connection.current = c;
      setEnvironment(c.environment);
      await fn(c, signal);
    } catch (e) {
      reportError(e);
    } finally {
      operation.current = false;
      if (life.current) setBusy(false);
    }
  }

  function reportError(error: unknown) {
    if (life.current)
      setError(
        error instanceof Error
          ? error.message
          : "Codex could not finish the request.",
      );
  }

  async function refresh(c: Connection) {
    let account: z.infer<typeof accountSchema>["account"];
    try {
      ({ account } = accountSchema.parse(
        await c.request("account/read", { refreshToken: false }),
      ));
    } catch (error) {
      if (c.signal.aborted) throw error;
      setAccountStatus("unavailable");
      setModels([]);
      setError(
        "Could not check the Codex account. " +
          (error instanceof Error ? error.message : "Try again."),
      );
      return false;
    }
    setAccountStatus(account?.type === "chatgpt" ? "signed-in" : "signed-out");
    if (account?.type !== "chatgpt") {
      setModels([]);
      return false;
    }
    const list: Model[] = [];
    let next: string | null | undefined;
    do {
      const page = codexModels.parse(
        await c.request("model/list", {
          limit: 100,
          cursor: next,
          includeHidden: false,
        }),
      );
      list.push(...page.data);
      next = page.nextCursor;
    } while (next && list.length < 500);
    setModels(list);
    return true;
  }

  async function save(chat: Chat | undefined, list = chats) {
    setChats(list);
    setSelected(chat);
    await saveCodexPreferences({
      [key]: list,
      [key + ".selected"]: chat?.id ?? "",
    });
  }

  async function load(c: Connection, chat: Chat, older?: string) {
    const page = turnPage.parse(
      await c.request("thread/turns/list", {
        threadId: chat.id,
        cursor: older,
        limit: 8,
        sortDirection: "desc",
        itemsView: "full",
      }),
    );
    const transcript = [...page.data].reverse().flatMap(({ items: stored }) =>
      stored.flatMap((value): Message[] => {
        const decoded = item.safeParse(value);
        if (!decoded.success) return [];
        const data = decoded.data;
        if (data.type === "agentMessage" && data.text)
          return [{ role: "assistant", text: data.text }];
        if (data.type !== "userMessage") return [];
        const text = data.content
          ?.filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n");
        return text ? [{ role: "user", text }] : [];
      }),
    );
    setItems([]);
    setReasoning("");
    setCursor(page.nextCursor ?? undefined);
    setMessages((before) => (older ? [...transcript, ...before] : transcript));
    setChatReady(true);
    await save(chat);
  }

  const programs = ["daybreakBlue", "daybreakRed"].filter((program) =>
    models.some((model) =>
      model.availableAccessPrograms?.cyber.includes(program),
    ),
  );
  const eligibleModels = models.filter((model) =>
    settings.program === "standard"
      ? !model.availableAccessPrograms?.cyber.length ||
        model.availableAccessPrograms.cyber.includes("standard")
      : model.availableAccessPrograms?.cyber.includes(settings.program),
  );
  const chosen =
    eligibleModels.find((model) => model.id === settings.model) ??
    eligibleModels.find((model) => model.isDefault) ??
    eligibleModels[0];

  function send(message = draft) {
    const input = message.trim();
    if (!input || !signedIn || !chosen || !chatReady) return;
    void perform(async (c, signal) => {
      const abort = new AbortController();
      const tab = await activeTab(windowId);
      const previous =
        settings.mode === "all"
          ? await previousWebTab(windowId, tab?.id)
          : undefined;
      signal.throwIfAborted();
      const tools = catalog(
        windowId,
        settings.mode,
        tab,
        abort.signal,
        () => {},
        undefined,
        previous,
        screenshotRetry.ask,
        await liveQuestion(input, meeting),
      );
      const policy = await controls();
      const entries = codexTools(tools).filter((t) =>
        allowed(t.name, settings.mode, policy),
      );
      const registered = new Map(entries.map((entry) => [entry.name, entry]));
      const thread = z.object({ thread: z.object({ id: z.uuid() }) });
      const instructions = policy.values.codex || codexPrompt;
      const workspace = settings.workspace.trim();
      if (workspace && !workspace.startsWith("/"))
        throw Error("Enter an absolute Linux or WSL workspace path.");
      const parsed = thread.parse(
        await c.request(
          selected ? "thread/resume" : "thread/start",
          selected
            ? {
                threadId: selected.id,
                excludeTurns: true,
                developerInstructions: instructions,
                sandbox: settings.execution,
                ...(workspace ? { cwd: workspace } : {}),
              }
            : {
                model: chosen.id,
                sandbox: settings.execution,
                ...(workspace ? { cwd: workspace } : {}),
                approvalPolicy: "never",
                environments: [],
                developerInstructions: instructions,
                dynamicTools: entries.map(codexDefinition),
              },
        ),
      );
      const id = parsed.thread.id;
      let chat = {
        id,
        title: selected?.title ?? input.slice(0, 100),
        updated: Date.now(),
      };
      await save(chat, [chat, ...chats.filter((entry) => entry.id !== id)]);
      setRunning(true);
      setStream("");
      setItems([]);
      setReasoning("");
      let turn: string | undefined;
      let acceptTurn!: () => void;
      const turnAccepted = new Promise<void>((resolve) => {
        acceptTurn = resolve;
      });
      let final = "";
      let delta = "";
      let usedBytes = 0;
      const cancellation = { requested: false };
      const seen = new Set<string>();
      let complete!: (status: string) => void;
      let reject!: (reason: Error) => void;
      const done = new Promise<string>((yes, no) => {
        complete = yes;
        reject = no;
      });
      void done.catch(() => {});
      function stop() {
        if (cancellation.requested) return;
        cancellation.requested = true;
        abort.abort();
        if (turn)
          void c
            .request("turn/interrupt", { threadId: id, turnId: turn })
            .catch(() => {
              c.close();
            });
      }
      cancelTurn.current = stop;
      const disconnected = () => {
        reject(Error("Codex connection closed."));
      };
      c.signal.addEventListener("abort", disconnected, { once: true });
      let pending = Promise.resolve();
      function record(activity: Activity) {
        setItems((before) => updateActivity(before, activity));
      }
      notify.current = (event) => {
        const p = event.params;
        if (
          !p ||
          p.threadId !== id ||
          (turn && typeof p.turnId === "string" && p.turnId !== turn)
        )
          return;
        if (
          event.method === "item/agentMessage/delta" &&
          typeof p.delta === "string"
        ) {
          delta += p.delta;
          setStream(delta);
        } else if (
          event.method === "item/reasoning/summaryTextDelta" &&
          typeof p.delta === "string"
        ) {
          const text = p.delta;
          setReasoning((before) => (before + text).slice(0, 32_000));
        } else if (event.method === "item/completed") {
          const decoded = item.safeParse(p.item);
          if (
            decoded.success &&
            decoded.data.type === "agentMessage" &&
            decoded.data.text
          )
            final = decoded.data.text;
        } else if (event.method === "turn/completed") {
          const result = z
            .object({ id: z.string(), status: z.string() })
            .safeParse(p.turn);
          if (result.success && (!turn || turn === result.data.id))
            complete(result.data.status);
        } else if (event.id !== undefined && event.method) {
          const requestId = event.id;
          if (event.method !== "item/tool/call") {
            c.post({
              id: requestId,
              error: {
                code: -32601,
                message:
                  "This request is unavailable in the Browser Mods sidebar.",
              },
            });
            return;
          }
          const call = z
            .object({
              tool: z.string(),
              callId: z.string(),
              turnId: z.string(),
              arguments: z.unknown(),
            })
            .safeParse(p);
          pending = pending
            .then(async () => {
              await turnAccepted;
              if (
                !call.success ||
                !turn ||
                call.data.turnId !== turn ||
                cancellation.requested
              ) {
                c.post({
                  id: requestId,
                  result: {
                    success: false,
                    contentItems: [
                      {
                        type: "inputText",
                        text: "The browser turn is no longer available.",
                      },
                    ],
                  },
                });
                return;
              }
              const { tool, callId } = call.data;
              const entry = registered.get(tool);
              let result = fail("Unknown, repeated, or over-budget tool call.");
              if (
                entry &&
                !seen.has(callId) &&
                seen.size < 120 &&
                usedBytes < 420_000
              ) {
                seen.add(callId);
                record({
                  id: callId,
                  name: tool,
                  status: "running",
                  detail: activityDetail(
                    entry,
                    call.data.arguments,
                    tools.hostFor,
                  ),
                });
                try {
                  const run = async () => {
                    const prepared = await entry.run(call.data.arguments, {
                      signal: abort.signal,
                    });
                    if (!("preview" in prepared)) return prepared;
                    if (
                      settings.permission !== "full" ||
                      prepared.requiresConfirmation
                    ) {
                      record({
                        id: callId,
                        name: tool,
                        status: "review",
                        detail: activityDetail(
                          entry,
                          call.data.arguments,
                          tools.hostFor,
                          "review",
                        ),
                      });
                      const allowed = await new Promise<boolean>((resolve) => {
                        const decline = () => {
                          decide(false);
                        };
                        function decide(accept: boolean) {
                          abort.signal.removeEventListener("abort", decline);
                          setReview(undefined);
                          resolve(accept && !abort.signal.aborted);
                        }
                        if (abort.signal.aborted) {
                          decide(false);
                          return;
                        }
                        abort.signal.addEventListener("abort", decline, {
                          once: true,
                        });
                        setReview({ changes: [prepared.preview], decide });
                      });
                      if (!allowed)
                        return fail("The user declined the action.");
                    }
                    abort.signal.throwIfAborted();
                    await prepared.check();
                    abort.signal.throwIfAborted();
                    return succeed(await prepared.apply());
                  };
                  result =
                    entry.access === "read"
                      ? await run()
                      : await navigator.locks.request(
                          "mods.assistant.browser-mutations",
                          { signal: abort.signal },
                          run,
                        );
                } catch (e) {
                  result = fail(
                    e instanceof Error
                      ? e.message.slice(0, 220)
                      : "Browser tool failed.",
                  );
                }
              }
              let text = toolText(result);
              if (text.length > 32_000 || usedBytes + text.length > 420_000) {
                result = fail("Tool output too large.");
                text = JSON.stringify(result);
              }
              usedBytes += text.length;
              record({
                id: callId,
                name: tool,
                status: result.ok ? "done" : "error",
                detail: entry
                  ? activityDetail(
                      entry,
                      call.data.arguments,
                      tools.hostFor,
                      result,
                    )
                  : "Unavailable tool.",
              });
              c.post({
                id: requestId,
                result: {
                  success: result.ok,
                  contentItems: [
                    { type: "inputText", text },
                    ...(result.ok && result.imageUrl
                      ? [{ type: "inputImage", imageUrl: result.imageUrl }]
                      : []),
                  ],
                },
              });
            })
            .catch(() => {
              reject(Error("Browser tool delivery failed."));
            });
        }
      };
      const deadline = setTimeout(() => {
        stop();
        c.close(Error("The Codex turn timed out."));
        reject(Error("The Codex turn timed out."));
      }, 300_000);
      try {
        const response = z.object({ turn: z.object({ id: z.string() }) }).parse(
          await c.request("turn/start", {
            threadId: id,
            input: [
              {
                type: "text",
                text: input + tools.meetingInstructions,
                text_elements: [],
              },
            ],
            model: chosen.id,
            ...(chosen.supportedReasoningEfforts.some(
              ({ reasoningEffort }) => reasoningEffort === settings.effort,
            )
              ? { effort: settings.effort }
              : {}),
            ...(chosen.serviceTiers.some(({ id: t }) => t === settings.tier)
              ? { serviceTierForTurn: settings.tier }
              : {}),
            cyberAccessProgram: settings.program,
            ...(workspace ? { cwd: workspace } : {}),
            sandboxPolicy:
              settings.execution === "danger-full-access"
                ? { type: "dangerFullAccess" }
                : settings.execution === "workspace-write"
                  ? {
                      type: "workspaceWrite",
                      writableRoots: [],
                      networkAccess: policy.values.workspaceNetwork,
                      excludeTmpdirEnvVar: false,
                      excludeSlashTmp: false,
                    }
                  : { type: "readOnly", networkAccess: false },
            environments: [],
            additionalContext: {
              browser_scope: {
                kind: "application",
                value:
                  settings.mode === "all"
                    ? "All regular tabs. Use current for the attached page and previous for the previous web tab in this window."
                    : "This tab only. Use current for the attached page.",
              },
            },
          }),
        );
        turn = response.turn.id;
        acceptTurn();
        if (cancellation.requested)
          void c
            .request("turn/interrupt", { threadId: id, turnId: turn })
            .catch(() => {
              c.close();
            });
        setDraft("");
        setMessages((before) => [...before, { role: "user", text: input }]);
        const status = await done;
        if (final || delta)
          setMessages((before) => [
            ...before,
            { role: "assistant", text: final || delta },
          ]);
        if (status !== "completed" && status !== "interrupted")
          throw Error("Codex could not finish this turn.");
        chat = { ...chat, updated: Date.now() };
        await save(chat, [chat, ...chats.filter((entry) => entry.id !== id)]);
      } finally {
        acceptTurn();
        clearTimeout(deadline);
        c.signal.removeEventListener("abort", disconnected);
        abort.abort();
        notify.current = undefined;
        cancelTurn.current = undefined;
        setRunning(false);
        setStream("");
      }
    });
  }

  return (
    <main className="assistant codex-chat">
      <header className="assistant-bar">
        <div className="assistant-heading">
          <h1>Codex</h1>
          <span>
            {environment || "Desktop Mods"} ·{" "}
            {
              {
                unchecked: "Setup",
                "signed-in": "Signed in",
                "signed-out": "Sign-in required",
                unavailable: "Account status unavailable",
              }[accountStatus]
            }
          </span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void requestCodexAccess().then((allowed) => {
              if (allowed) connect();
              else
                setError("Desktop helper permission is required to connect.");
            })
          }
        >
          {accountStatus === "unavailable"
            ? "Retry account check"
            : signedIn
              ? "Reconnect"
              : "Connect"}
        </button>
        <button
          type="button"
          disabled={busy}
          className="assistant-icon"
          aria-label="New chat"
          title="New chat"
          onClick={() => {
            setMessages([]);
            setItems([]);
            setReasoning("");
            setChatReady(true);
            setCursor(undefined);
            void save(undefined);
          }}
        >
          <Plus size={16} />
        </button>
        <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
          <PopoverTrigger
            className="assistant-icon"
            aria-label="Codex history"
            title="Codex history"
          >
            <History size={16} />
          </PopoverTrigger>
          <PopoverPortal>
            <PopoverContent
              aria-label="Codex history"
              className="assistant-popover codex-menu"
              align="end"
              collisionPadding={8}
              sideOffset={6}
            >
              <header>
                <strong>Codex history</strong>
                <PopoverClose
                  aria-label="Close codex history"
                  className="assistant-icon"
                >
                  <X size={15} />
                </PopoverClose>
              </header>
              {!chats.length && <p>Your saved chats will appear here.</p>}
              {chats.map((chat) => (
                <button
                  key={chat.id}
                  type="button"
                  disabled={busy || !signedIn}
                  onClick={() => {
                    setHistoryOpen(false);
                    void perform((c) => load(c, chat));
                  }}
                >
                  {chat.title}
                </button>
              ))}
              {selected && signedIn && (
                <div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setHistoryOpen(false);
                      setRename(selected.title);
                    }}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setHistoryOpen(false);
                      setDeleting(true);
                    }}
                  >
                    Delete
                  </button>
                </div>
              )}
            </PopoverContent>
          </PopoverPortal>
        </Popover>
        <Popover open={settingsOpen} onOpenChange={setSettingsOpen}>
          <PopoverTrigger
            className="assistant-icon"
            aria-label="Codex settings"
            title="Codex settings"
          >
            <Settings size={16} />
          </PopoverTrigger>
          <PopoverPortal>
            <PopoverContent
              ref={setMenuElement}
              aria-label="Codex settings"
              className="assistant-popover codex-menu"
              align="end"
              collisionPadding={8}
              sideOffset={6}
            >
              <header>
                <strong>Codex settings</strong>
                <PopoverClose
                  aria-label="Close codex settings"
                  className="assistant-icon"
                >
                  <X size={15} />
                </PopoverClose>
              </header>
              <label className="check">
                <Checkbox
                  checked={settings.autoConnect}
                  onCheckedChange={(v) => {
                    change({ autoConnect: v === true });
                  }}
                />{" "}
                Connect automatically when Codex opens
              </label>
              <details className="assistant-access" open={!signedIn}>
                <summary>Desktop connection</summary>
                <Select
                  portalContainer={menuElement ?? undefined}
                  aria-label="Desktop connection method"
                  value={local ? "localhost" : "native"}
                  disabled={busy}
                  options={[
                    ["native", "Native Messaging"],
                    ["localhost", "Localhost (no registry)"],
                  ]}
                  onValueChange={(value) => {
                    setLocal(value === "localhost");
                    connection.current?.close();
                    connection.current = undefined;
                    setAccountStatus("unchecked");
                    void readLocalCodex().then((saved) =>
                      saveLocalCodex(value === "localhost", saved.token),
                    );
                  }}
                />
                {local && (
                  <>
                    <p>
                      Run <code>desktop-mods browser-codex localhost</code> on
                      the desktop. Paste its one-use pairing code below, then
                      select Connect. Keep the helper running. Restarting it
                      requires pairing again.
                    </p>
                    <label className="field">
                      Localhost pairing code
                      <Input
                        type="password"
                        value={pairCode}
                        onChange={(event) => {
                          setPairCode(event.currentTarget.value);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy || !pairCode.trim()}
                      onClick={() => {
                        void pairLocalCodex(pairCode).then(
                          () => {
                            setPairCode("");
                            setSettingsOpen(false);
                            setError("Paired. Select Connect.");
                          },
                          (failure: unknown) => {
                            setError(
                              failure instanceof Error
                                ? failure.message
                                : "Pairing failed.",
                            );
                          },
                        );
                      }}
                    >
                      Pair localhost helper
                    </button>
                  </>
                )}
              </details>
              <section>
                <h3>Model access</h3>
                <Select
                  portalContainer={menuElement ?? undefined}
                  aria-label="Daybreak access"
                  value={settings.program}
                  disabled={!signedIn}
                  options={[
                    ["standard", "Daybreak off"],
                    ...programs.map(
                      (program) =>
                        [
                          program,
                          program === "daybreakBlue"
                            ? "Daybreak Blue"
                            : "Daybreak Red",
                        ] as const,
                    ),
                    ...(settings.program !== "standard" &&
                    !programs.includes(settings.program)
                      ? [[settings.program, "Daybreak unavailable"] as const]
                      : []),
                  ]}
                  onValueChange={(value) => {
                    const program = settingsSchema.shape.program.parse(value);
                    change({ program });
                  }}
                />
              </section>
              <section>
                <DictationModel />
              </section>
              <section>
                <h3>Browser actions</h3>
                <Select
                  portalContainer={menuElement ?? undefined}
                  aria-label="Browser tool approvals"
                  value={settings.permission}
                  disabled={busy}
                  options={[
                    ["manual", "Ask for browser actions"],
                    ["full", "Auto-approve browser actions"],
                  ]}
                  onValueChange={(value) => {
                    change({
                      permission: value === "full" ? "full" : "manual",
                    });
                  }}
                />
                {settings.permission === "full" && (
                  <p className="assistant-access">
                    Searches and filters run automatically. You confirm sends,
                    orders and other external changes once per action. Handle
                    sign-in and security prompts in Chrome.
                  </p>
                )}
              </section>
              <section>
                <h3>Workspace access</h3>
                <Select
                  portalContainer={menuElement ?? undefined}
                  aria-label="Codex execution access"
                  value={settings.execution}
                  options={[
                    ["read-only", "Codex · Read-only"],
                    ["workspace-write", "Codex · Workspace write"],
                    ["danger-full-access", "Codex · Full system access (YOLO)"],
                  ]}
                  onValueChange={(value) => {
                    change({
                      execution: settingsSchema.shape.execution.parse(value),
                    });
                  }}
                />
                <label className="field">
                  Codex workspace folder (Linux or WSL)
                  <Input
                    value={settings.workspace}
                    placeholder="Use the current chat folder"
                    onChange={(event) => {
                      change({ workspace: event.currentTarget.value });
                    }}
                  />
                </label>
                <p className="assistant-access">
                  Execution changes apply to the next message. Workspace write
                  allows commands and edits in your workspace.{" "}
                  {toolAccess
                    ? toolAccess.values.workspaceNetwork
                      ? "Network access for workspace commands is on."
                      : "Network access for workspace commands is off."
                    : "Checking workspace network access…"}{" "}
                  Full system access allows commands and edits across the host
                  without approval.
                </p>
              </section>

              <details className="assistant-access">
                <summary>Tools and site access</summary>
                <p>
                  Command and file access follow the Codex execution setting.
                  Change workspace network access in AI Assistant settings.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void activeTab(windowId)
                      .then(async (tab) => {
                        const previous =
                          settings.mode === "all"
                            ? await previousWebTab(windowId, tab?.id)
                            : undefined;
                        const grant =
                          siteGrant(tab?.url) ?? siteGrant(previous?.url);
                        if (grant) {
                          const allowed = await requestCodexSite(grant);
                          setError(allowed ? "" : "Site access was declined.");
                        } else
                          setError("Open a web page to grant site access.");
                      })
                      .catch(() => {
                        setError("Could not request site access.");
                      })
                  }
                >
                  Grant site access
                </button>
                <ScreenshotAccess state={toolAccess} busy={busy} />
                <a
                  href="options.html#AI%20Assistant"
                  target="_blank"
                  rel="noreferrer"
                >
                  Manage tools
                </a>
                <ul
                  className="assistant-tool-scroll"
                  tabIndex={0}
                  aria-label="Available browser tools"
                >
                  {codexTools(
                    catalog(
                      windowId,
                      settings.mode,
                      undefined,
                      new AbortController().signal,
                      () => {},
                    ),
                  )
                    .filter(
                      (t) =>
                        toolAccess &&
                        allowed(t.name, settings.mode, toolAccess),
                    )
                    .map((tool) => (
                      <li key={tool.name}>
                        <strong>{tool.name}</strong> {tool.description}
                      </li>
                    ))}
                </ul>
              </details>
              {error && <p role="alert">{error}</p>}
            </PopoverContent>
          </PopoverPortal>
        </Popover>
      </header>
      {accountStatus === "signed-out" && !login && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void perform(async (c) => {
              const result = z
                .object({
                  loginId: z.string(),
                  verificationUrl: z.url({ protocol: /^https$/ }),
                  userCode: z.string(),
                })
                .parse(
                  await c.request("account/login/start", {
                    type: "chatgptDeviceCode",
                  }),
                );
              loginId.current = result.loginId;
              setLogin({
                id: result.loginId,
                url: result.verificationUrl,
                code: result.userCode,
              });
            })
          }
        >
          Sign in with ChatGPT
        </button>
      )}
      {login && (
        <div className="assistant-bar">
          <a href={login.url} target="_blank" rel="noreferrer">
            Open sign-in
          </a>
          <code>{login.code}</code>
          <button
            type="button"
            onClick={() =>
              void perform(async (c) => {
                await c.request("account/login/cancel", { loginId: login.id });
                loginId.current = undefined;
                setLogin(undefined);
              })
            }
          >
            Cancel
          </button>
        </div>
      )}
      {rename !== undefined && selected && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const name = rename.trim();
            if (!name) return;
            void perform(async (c) => {
              await c.request("thread/name/set", {
                threadId: selected.id,
                name,
              });
              const updated = { ...selected, title: name };
              await save(
                updated,
                chats.map((chat) => (chat.id === updated.id ? updated : chat)),
              );
              setRename(undefined);
            });
          }}
        >
          <input
            aria-label="Chat title"
            value={rename}
            maxLength={100}
            onChange={(event) => {
              setRename(event.currentTarget.value);
            }}
          />
          <button>Save</button>
          <button
            type="button"
            onClick={() => {
              setRename(undefined);
            }}
          >
            Cancel
          </button>
        </form>
      )}
      {deleting && selected && (
        <Confirmation
          review={{
            changes: [`Delete “${selected.title}” and its saved messages.`],
            decide: (yes) => {
              setDeleting(false);
              if (yes)
                void perform(async (c) => {
                  await c.request("thread/delete", { threadId: selected.id });
                  await save(
                    undefined,
                    chats.filter(({ id }) => id !== selected.id),
                  );
                  setMessages([]);
                  setChatReady(true);
                  setCursor(undefined);
                });
            },
          }}
        />
      )}
      <MessageScroller revision={stream || messages}>
        {!messages.length && !stream && !running && (
          <div className="codex-welcome">
            <h2>
              {signedIn
                ? "Start a conversation"
                : accountStatus === "unavailable"
                  ? "Codex account check failed"
                  : "Connect to Codex"}
            </h2>
            <p>
              {signedIn
                ? meeting
                  ? "Ask about the discussion or request a summary."
                  : "Ask about the page or give Codex a browser task."
                : accountStatus === "unavailable"
                  ? "Retry the account check using your current connection."
                  : "Select Connect to use Codex through Desktop Mods."}
            </p>
            {!signedIn && (
              <button
                type="button"
                onClick={() => {
                  setSettingsOpen(true);
                }}
              >
                Connection settings
              </button>
            )}
          </div>
        )}
        {cursor && selected && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void perform((c) => load(c, selected, cursor))}
          >
            Load earlier messages
          </button>
        )}
        {messages.map((message, index) => (
          <ChatMessage onJump={onJump} key={index} message={message} />
        ))}
        {stream && (
          <ChatMessage
            onJump={onJump}
            message={{ role: "assistant", text: stream }}
          />
        )}
        {reasoning && (
          <details>
            <summary>Reasoning summary</summary>
            {reasoning}
          </details>
        )}
        <ToolActivity items={items} hosts={[]} />
      </MessageScroller>
      {error && !settingsOpen && <p role="alert">{error}</p>}
      {review && <Confirmation review={review} />}
      {screenshotRetry.prompt}
      <PromptInput
        draft={draft}
        onDraft={setDraft}
        send={send}
        stop={() => cancelTurn.current?.()}
        running={running}
        disabled={!signedIn || !chosen || !chatReady || (busy && !running)}
      >
        {chosen && (
          <Select
            aria-label="Codex model"
            value={chosen.id}
            options={eligibleModels.map(
              ({ id, displayName }) => [id, displayName] as const,
            )}
            onValueChange={(model) => {
              change({ model, effort: "", tier: "" });
            }}
          />
        )}
        <Select
          aria-label="Browser scope"
          value={settings.mode}
          disabled={busy}
          options={[
            ["tab", "This tab"],
            ["all", "All tabs"],
          ]}
          onValueChange={(value) => {
            change({ mode: value as ScopeMode });
          }}
        />
        <Select
          disabled={busy || !chosen}
          aria-label="Codex reasoning effort"
          indicator={<Brain aria-hidden="true" />}
          value={
            chosen?.supportedReasoningEfforts.some(
              ({ reasoningEffort }) => reasoningEffort === settings.effort,
            )
              ? settings.effort
              : "default"
          }
          options={[
            ["default", "Default effort"],
            ...(chosen?.supportedReasoningEfforts.map(
              ({ reasoningEffort }) =>
                [
                  reasoningEffort,
                  reasoningEffort.charAt(0).toUpperCase() +
                    reasoningEffort.slice(1),
                ] as const,
            ) ?? []),
          ]}
          onValueChange={(effort) => {
            change({ effort: effort === "default" ? "" : effort });
          }}
        />
        <Select
          disabled={busy || !chosen}
          aria-label="Codex service tier"
          indicator={<Zap aria-hidden="true" />}
          value={
            chosen?.serviceTiers.some(({ id }) => id === settings.tier)
              ? settings.tier
              : "inherit"
          }
          options={[
            ["inherit", "Default tier"],
            ...(chosen?.serviceTiers.map(
              ({ id, name }) => [id, name] as const,
            ) ?? []),
          ]}
          onValueChange={(tier) => {
            change({ tier: tier === "inherit" ? "" : tier });
          }}
        />
      </PromptInput>
    </main>
  );
}
