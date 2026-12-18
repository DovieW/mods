import { lazy, Suspense } from "react";
import { watchMeetingRequest } from "../../meeting/public";
import type { MeetingLink } from "../../../contracts/meeting";
import { liveQuestion } from "../adapters/meetings";
const MeetingPage = lazy(async () => ({
  default: (await import("../../meeting/public-ui")).MeetingPage,
}));
import { ScreenshotAccess, useScreenshotRetry } from "./screenshot-access";
import { useControls } from "./use-controls";
import { allowed, controls } from "../adapters/controls";
import { DictationModel } from "./dictation-model";
import { catalog } from "../adapters/catalog";
import {
  checkpointFingerprint,
  clearCheckpoint,
  readCheckpoint,
} from "../adapters/checkpoint";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Bot,
  ChevronDown,
  History,
  ListFilter,
  Plus,
  Settings,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverPortal,
  PopoverTrigger,
} from "@radix-ui/react-popover";
import { Select } from "../../../ui/select";
import { commands } from "../../../core/actions/catalog";
import { commandErrorMessage } from "../../../core/actions/errors";
import type { ActionLogEntry } from "../../../core/actions/logs";
import { recentActionLog } from "../../../platform/chrome/read-action-log";
import {
  allowAccess,
  hasAccess,
  panelWindow,
  watchRepair,
  watchPanelToggle,
  watchPanel,
} from "../adapters/panel";
import {
  aiProviderOrigin,
  assistantBase,
  ConversationsUnavailable,
  efforts,
  openConversationProvider,
  testCompatibility,
  readAiProviderProfile,
  watchAiProviderProfile,
  type AiProviderProfile,
} from "../../ai-provider/public";
import {
  activeTab,
  previousWebTab,
  allSites,
  siteGrant,
  type ScopeMode,
} from "../adapters/scope";
import {
  chatStore,
  isLocalChat,
  withConversation,
  type AssistantServiceTier,
  type AssistantReasoningEffort,
  type Chat,
} from "../adapters/conversations";
import { historyMessages, runTurn, type Review } from "../adapters/turn";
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

import { readCodexPreferences, saveCodexPreferences } from "../adapters/codex";
import { CodexPanel } from "./codex-panel";

import { openAgentAccess } from "../adapters/agent-access";

const starters = [
  "Summarize this page",
  "What can Browser Mods do?",
  "Show recent Browser Mods errors",
];
type Store = Awaited<ReturnType<typeof chatStore>>;

function Assistant({
  visible,
  meeting,
  onJump,
  windowId,
  draft,
  setDraft,
}: {
  visible: boolean;
  meeting?: MeetingLink | undefined;
  onJump?: ((at: number) => void) | undefined;
  windowId: number;
  draft: string;
  setDraft: (value: string) => void;
}) {
  const showing = useRef(visible);
  showing.current = visible;
  useEffect(() => {
    if (!visible) return;
    let active = true;
    void activeTab(windowId).then(
      (tab) => {
        if (active) setTab(tab);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [visible, windowId]);
  const [profile, setProfile] = useState<AiProviderProfile>();
  const [store, setStore] = useState<Store>();
  const [mode, setMode] = useState<ScopeMode>("tab");
  const [model, setModel] = useState<string | null>(null);
  const [tier, setTier] = useState<AssistantServiceTier>("inherit");
  const [effort, setEffort] = useState<AssistantReasoningEffort>("inherit");
  const [permissionMode, setPermissionMode] = useState<"manual" | "full">(
    "manual",
  );
  const [tab, setTab] = useState<chrome.tabs.Tab>();
  const [chats, setChats] = useState<Chat[]>([]);
  const [selected, setSelected] = useState<Chat>();
  const [messages, setMessages] = useState<Message[]>([]);

  const [stream, setStream] = useState("");
  const [activities, setActivities] = useState<Activity[]>([]);
  const [hosts, setHosts] = useState<string[]>([]);
  const [pendingReview, setPendingReview] = useState(false);
  const [reasoning, setReasoning] = useState<string[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const screenshotRetry = useScreenshotRetry();
  const [running, setRunning] = useState(false);
  const [info, setInfo] = useState("");
  const [warning, setWarning] = useState("");
  const [error, setError] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolFilter, setToolFilter] = useState("");
  const [recent, setRecent] = useState<ActionLogEntry[]>();
  const [activityError, setActivityError] = useState(false);
  const [deleteChat, setDeleteChat] = useState<Chat>();
  const [priorTab, setPriorTab] = useState<chrome.tabs.Tab>();
  const [providerAccess, setProviderAccess] = useState(false);
  const current = useRef<AbortController | undefined>(undefined);
  const compatible = useRef("");
  const profileIdentity = useRef("");
  const providerSnapshot = useRef("");
  const accessState = useControls();
  const [allEntries] = useState(() =>
    catalog(
      windowId,
      "tab",
      undefined,
      new AbortController().signal,
      () => {},
    ).entries(),
  );
  const catalogEntries = allEntries.filter(
    (entry) => accessState && allowed(entry.name, mode, accessState),
  );

  useEffect(() => {
    let mounted = true;
    let generation = 0;
    async function refresh() {
      const pass = ++generation;
      try {
        const next = await readAiProviderProfile();
        const index = await chatStore(next, meeting?.id);
        const [preferences, history, allowed] = await Promise.all([
          index.preferences(),
          index.list(),
          hasAccess({
            origins: [aiProviderOrigin(assistantBase(next.settings))],
          }),
        ]);
        if (!mounted || pass !== generation) return;
        const identity = JSON.stringify([
          next.id,
          assistantBase(next.settings),
          next.settings.provider,
          next.settings.localChats,
        ]);
        const snapshot = JSON.stringify(next);
        if (providerSnapshot.current && providerSnapshot.current !== snapshot) {
          current.current?.abort();
          compatible.current = "";
        }
        if (profileIdentity.current !== identity) {
          setSelected(undefined);
          setWarning("");
          setMessages([]);
          setStream("");
          setActivities([]);
          setHosts([]);
        }
        profileIdentity.current = identity;
        providerSnapshot.current = snapshot;
        setProfile(next);
        setStore(index);
        setMode(preferences.mode);
        setTier(preferences.tier);
        setEffort(preferences.effort);
        setPermissionMode(preferences.permissionMode);
        setModel(preferences.model);
        setChats(history);
        setProviderAccess(allowed);
      } catch (failure) {
        if (mounted && pass === generation) setError(problem(failure));
      }
    }
    async function updateTab() {
      if (!showing.current) return;
      const active = await activeTab(windowId);
      if (mounted) setTab(active);
    }
    function stop() {
      current.current?.abort();
    }
    const off = watchAiProviderProfile(() => {
      void refresh();
    });
    function revoke() {
      stop();
      void refresh();
    }
    function grant() {
      void refresh();
    }
    const stopWatching = watchPanel(
      windowId,
      () => {
        void updateTab();
      },
      grant,
      revoke,
    );
    addEventListener("pagehide", stop);
    void refresh();
    return () => {
      mounted = false;
      stop();
      off();
      stopWatching();
      removeEventListener("pagehide", stop);
    };
    // Tab/permission listeners live with this panel instance.
  }, [windowId]);

  useEffect(
    () =>
      store?.watchGenerationPreferences({ tier: setTier, effort: setEffort }),
    [store],
  );

  useEffect(() => store?.watchModel(setModel), [store]);

  const generation = profile && {
    model: model ?? profile.settings.model,
    tier: tier === "inherit" ? profile.settings.tier : tier,
    effort: effort === "inherit" ? profile.settings.effort : effort,
  };
  const site = URL.parse(tab?.url ?? "")?.hostname;
  const currentSiteGrant = siteGrant(tab?.url);
  useEffect(() => {
    let live = true;
    setPriorTab(undefined);
    if (visible && mode === "all" && !currentSiteGrant) {
      void previousWebTab(windowId, tab?.id).then(
        (prior) => {
          if (live) setPriorTab(prior);
        },
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [visible, mode, windowId, tab?.id, tab?.url, Boolean(currentSiteGrant)]);
  const fallback = currentSiteGrant ?? siteGrant(priorTab?.url);
  function problem(reason: unknown) {
    return reason instanceof Error
      ? reason.message
      : "AI Assistant couldn’t complete the request.";
  }

  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (current.current) return;
    const abort = new AbortController();
    current.current = abort;
    setRunning(true);
    setError("");
    setInfo("");
    try {
      await action(
        AbortSignal.any([abort.signal, AbortSignal.timeout(600_000)]),
      );
    } catch (failure) {
      if (abort.signal.aborted) setInfo("Stopped");
      else {
        setInfo("");
        setError(problem(failure));
      }
    } finally {
      if (current.current === abort) current.current = undefined;
      setRunning(false);
      setReview(null);
    }
  }

  function reset() {
    setWarning("");
    setPendingReview(false);
    setReasoning([]);
    setSelected(undefined);
    setMessages([]);
    setActivities([]);
    setHosts([]);
    setDraft("");
    setStream("");
    setHistoryOpen(false);
    setError("");
    setInfo("");
  }

  function setAccess(value: string) {
    if (!store || (value !== "tab" && value !== "all") || running) return;
    const prompt =
      value === "all" ? allowAccess(allSites) : Promise.resolve(true);
    setMode(value);
    void Promise.all([store.saveMode(value), prompt])
      .then(([, granted]) => {
        setInfo(
          granted
            ? ""
            : "All tabs is on. Grant access to individual sites as needed.",
        );
      })
      .catch((e: unknown) => {
        setError(problem(e));
      });
  }

  async function ensureCompatibility(
    provider: Awaited<ReturnType<typeof openConversationProvider>>,
    settings: NonNullable<typeof generation>,
  ) {
    const identity = JSON.stringify([profile, settings]);
    if (await store?.compatibilityWasChecked(identity + ":unsupported"))
      return false;
    if (
      compatible.current === identity ||
      (await store?.compatibilityWasChecked(identity))
    ) {
      compatible.current = identity;
      return true;
    }
    try {
      await testCompatibility(provider);
    } catch {
      await store?.rememberCompatibility(identity + ":unsupported");
      return false;
    }
    compatible.current = identity;
    await store?.rememberCompatibility(identity);
    return true;
  }

  function send(resume = false, message = draft) {
    const input = resume ? "" : message.trim();
    if (
      (!input && !resume) ||
      (resume && !selected) ||
      !profile ||
      !store ||
      !generation ||
      running
    )
      return;
    void perform(async (signal) => {
      const linked = await liveQuestion(input, meeting);
      const startingTab = await activeTab(windowId);
      const previous =
        !resume && mode === "all"
          ? await previousWebTab(windowId, startingTab?.id)
          : undefined;
      const provider = resume
        ? undefined
        : await openConversationProvider(profile, signal, generation);
      let fallbackWarning = "";
      let chat = selected;
      if (!chat) {
        if (!provider) return;
        let id: string;
        if (profile.settings.localChats) {
          id = "local-" + crypto.randomUUID();
        } else {
          try {
            id = await provider.create();
          } catch (reason) {
            if (!(reason instanceof ConversationsUnavailable)) throw reason;
            fallbackWarning = reason.message;
            id = "local-" + crypto.randomUUID();
          }
        }
        chat = {
          id,
          title: input.slice(0, 100),
          updated: Date.now(),
        };
        if (!isLocalChat(chat.id)) {
          await store.update(chat.id, chat);
          setChats(await store.list());
        }
        setSelected(chat);
      }
      const currentChat = chat;
      await withConversation(currentChat.id, async () => {
        const restored = resume
          ? await readCheckpoint(currentChat.id)
          : undefined;
        if (resume && !restored) {
          setPendingReview(false);
          throw Error(
            "That review has expired. Send a new message to continue.",
          );
        }
        const turnSettings = restored
          ? {
              ...generation,
              model: restored.model ?? profile.settings.model,
              tier: restored.tier ?? generation.tier,
              effort: restored.effort ?? profile.settings.effort,
            }
          : generation;
        if (!profile.settings.models.includes(turnSettings.model))
          throw Error(
            "The model used for that review was removed. Send a new message to continue.",
          );
        const turnProvider =
          provider ??
          (await openConversationProvider(profile, signal, turnSettings));
        setPendingReview(false);
        setReasoning([]);
        setDraft("");
        setStream("");
        setActivities([]);
        setHosts([]);
        const local = isLocalChat(currentChat.id);
        setWarning(
          local && !linked && !profile.settings.localChats
            ? (fallbackWarning ? fallbackWarning + " " : "") +
                "Using local chat. Recent messages sync through Chrome."
            : "",
        );
        const hostedTools =
          !local &&
          (await controls()).values.programmatic &&
          (restored?.hostedTools ??
            (await ensureCompatibility(turnProvider, turnSettings)));
        signal.throwIfAborted();
        const persisted = local
          ? await store.readTranscript(currentChat.id)
          : historyMessages(
              (await turnProvider.items(currentChat.id, 100)).data.reverse(),
            );
        const currentMessages = resume
          ? persisted
          : [...persisted, { role: "user" as const, text: input }];
        if (
          local &&
          !resume &&
          !(await store.saveTranscript(currentChat, currentMessages, !!linked))
        ) {
          setWarning(
            "Chrome Sync is full or unavailable. This chat is saved on this device.",
          );
        }
        setMessages(
          resume ? persisted : [...persisted, { role: "user", text: input }],
        );
        const tools = catalog(
          windowId,
          mode,
          startingTab,
          signal,
          (host) => {
            setHosts((before) =>
              before.includes(host) ? before : [...before, host],
            );
          },
          restored,
          previous,
          screenshotRetry.ask,
          linked,
        );
        let pending = "";
        let frame: number | undefined;
        try {
          const result = await runTurn(
            turnProvider,
            profile,
            currentChat.id,
            input,
            tools,
            {
              text(delta) {
                pending += delta;
                frame ??= requestAnimationFrame(() => {
                  frame = undefined;
                  setStream(pending);
                });
              },
              activity(event) {
                setActivities((items) => updateActivity(items, event));
              },
              review: setReview,
              reasoning(summary) {
                setReasoning((before) => [...before, summary]);
              },
            },
            signal,
            restored,
            turnSettings,
            local
              ? persisted.map(({ role, text }) =>
                  role === "user"
                    ? { role, content: text }
                    : {
                        role,
                        status: "completed",
                        content: [{ type: "output_text", text }],
                      },
                )
              : undefined,
            hostedTools,
          );
          signal.throwIfAborted();
          setInfo(
            result.calls
              ? `${result.calls} calls · ${result.programCalls} programmatic · ${result.tokens.toLocaleString()} tokens`
              : "",
          );
          setMessages((before) => [
            ...before,
            { role: "assistant", text: result.text },
          ]);
          const updated = { ...currentChat, updated: Date.now() };
          if (local) {
            if (
              !(await store.saveTranscript(updated, [
                ...currentMessages,
                { role: "assistant", text: result.text },
              ]))
            )
              setWarning(
                "Chrome Sync is full or unavailable. This chat is saved on this device.",
              );
          } else {
            await store.update(updated.id, updated);
          }
          setChats(await store.list());
          setSelected(updated);
        } finally {
          if (frame !== undefined) cancelAnimationFrame(frame);
          setStream("");
        }
      });
    });
  }

  function load(chat: Chat) {
    if (!profile || !store) return;
    setHistoryOpen(false);
    void perform(async (signal) => {
      const local = isLocalChat(chat.id);
      const page = local
        ? undefined
        : await (
            await openConversationProvider(profile, signal)
          ).items(chat.id, 100);
      const saved = page
        ? historyMessages(page.data.reverse())
        : await store.readTranscript(chat.id);
      setWarning(
        local && !meeting && !profile.settings.localChats
          ? "Using local chat. Recent messages sync through Chrome."
          : "",
      );
      signal.throwIfAborted();
      setSelected(chat);
      const checkpoint = await readCheckpoint(chat.id);
      setPendingReview(
        checkpoint?.windowId === windowId &&
          checkpoint.mode === mode &&
          checkpoint.fingerprint ===
            checkpointFingerprint(profile, checkpoint.model === undefined) &&
          profile.settings.models.includes(
            checkpoint.model ?? profile.settings.model,
          ),
      );
      setReasoning([]);
      setMessages(saved);
      setStream("");
      setActivities([]);
      setHosts([]);
      if (page?.more) setInfo("Showing the latest saved messages.");
    });
  }

  const activityNode = <ToolActivity items={activities} hosts={hosts} />;
  const context =
    mode === "all"
      ? "All regular Chrome windows"
      : (site ?? "No web page selected");
  return (
    <main className="assistant">
      <header className="assistant-bar">
        <span className="assistant-mark">
          <Bot size={18} />
        </span>
        <div className="assistant-heading">
          <h1>AI Assistant</h1>
          <span title={context}>{context}</span>
        </div>
        <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
          <PopoverTrigger
            className="assistant-icon"
            aria-label="Chat history"
            title="Chat history"
            disabled={running}
          >
            <History size={16} />
          </PopoverTrigger>
          <PopoverPortal>
            <PopoverContent
              align="end"
              sideOffset={6}
              className="assistant-popover"
            >
              <header>
                <strong>Chats</strong>
                <button type="button" onClick={reset}>
                  <Plus size={14} /> New chat
                </button>
              </header>
              {!chats.length && <p>Your saved chats will appear here.</p>}
              <ul>
                {chats.map((chat) => (
                  <li key={chat.id}>
                    <button
                      type="button"
                      className="history-title"
                      title={chat.title}
                      onClick={() => {
                        load(chat);
                      }}
                    >
                      {chat.title}
                    </button>
                    <button
                      type="button"
                      className="assistant-icon"
                      aria-label={"Delete chat " + chat.title}
                      onClick={() => {
                        setHistoryOpen(false);
                        setDeleteChat(chat);
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </PopoverPortal>
        </Popover>
        <button
          type="button"
          className="assistant-icon"
          aria-label="New chat"
          title="New chat"
          disabled={running}
          onClick={reset}
        >
          <Plus size={17} />
        </button>
        <a
          className="assistant-icon"
          aria-label="AI provider settings"
          title="AI provider settings"
          href="options.html#AI%20provider"
          target="_blank"
          rel="noreferrer"
        >
          <Settings size={16} />
        </a>
      </header>
      {toolsOpen && (
        <aside className="assistant-tools" aria-label="Available tools">
          <header>
            <strong>{catalogEntries.length} tools</strong>
            <a
              href="options.html#AI%20Assistant"
              target="_blank"
              rel="noreferrer"
            >
              Manage tools
            </a>
            <button
              type="button"
              className="assistant-icon"
              aria-label="Close tools"
              onClick={() => {
                setToolsOpen(false);
              }}
            >
              <X size={16} />
            </button>
          </header>
          <input
            type="search"
            value={toolFilter}
            onChange={(event) => {
              setToolFilter(event.currentTarget.value);
            }}
            aria-label="Find a tool"
            placeholder="Find a tool…"
          />
          <details
            className="assistant-device-activity"
            onToggle={(event) => {
              if (!event.currentTarget.open) return;
              setActivityError(false);
              void recentActionLog().then(
                (items) => {
                  setRecent(items.slice(0, 6));
                },
                () => {
                  setActivityError(true);
                },
              );
            }}
          >
            <summary>Recent Browser Mods activity</summary>
            {activityError ? (
              <p role="status">Could not load activity.</p>
            ) : recent === undefined ? (
              <p role="status">Loading…</p>
            ) : !recent.length ? (
              <p>No recent runs.</p>
            ) : (
              <ul tabIndex={0} aria-label="Recent tool activity">
                {recent.map((entry, index) => {
                  const label = Object.hasOwn(commands, entry.action)
                    ? commands[entry.action as keyof typeof commands]
                        .description
                    : entry.action;
                  return (
                    <li key={`${entry.at}:${index}`}>
                      <strong>{label}</strong>
                      <small>
                        {entry.level === "error"
                          ? commandErrorMessage(entry.code)
                          : "Completed"}
                        {" · "}
                        <time dateTime={new Date(entry.at).toISOString()}>
                          {new Date(entry.at).toLocaleString()}
                        </time>
                      </small>
                    </li>
                  );
                })}
              </ul>
            )}
            <a href="options.html#Logs" target="_blank" rel="noreferrer">
              Open all logs
            </a>
          </details>
          <ul
            className="assistant-tool-scroll"
            tabIndex={0}
            aria-label="Available browser tools"
          >
            {catalogEntries
              .filter((tool) =>
                (tool.name + " " + tool.group + " " + tool.description)
                  .toLowerCase()
                  .includes(toolFilter.toLowerCase()),
              )
              .map((tool) => (
                <li key={tool.name}>
                  <strong>{tool.name.replaceAll("_", " ")}</strong>
                  <small>{tool.description}</small>
                  <span>
                    {tool.group} ·{" "}
                    {tool.access === "review"
                      ? "Needs approval"
                      : tool.access === "read" &&
                          !tool.name.startsWith("meeting_")
                        ? "Programmatic"
                        : "Direct"}
                  </span>
                </li>
              ))}
          </ul>
        </aside>
      )}
      <MessageScroller
        key={selected?.id ?? "new"}
        revision={review ?? (stream || messages.length)}
      >
        {!messages.length && (
          <section className="assistant-empty">
            <h2>
              {meeting ? "Ask about this Meeting" : "What are you working on?"}
            </h2>
            <div>
              {(meeting
                ? [
                    "What did I miss?",
                    "Summarize the decisions",
                    "List my action items",
                  ]
                : starters
              ).map((starter) => (
                <button
                  key={starter}
                  disabled={running}
                  type="button"
                  onClick={() => {
                    setDraft(starter);
                  }}
                >
                  {starter}
                </button>
              ))}
            </div>
          </section>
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
        {reasoning.length > 0 && (
          <details className="assistant-reasoning">
            <summary>Reasoning summary</summary>
            <div>{reasoning.join("\n\n")}</div>
          </details>
        )}
        {activityNode}
        {pendingReview && !running && (
          <button
            type="button"
            onClick={() => {
              send(true);
            }}
          >
            Resume pending review
          </button>
        )}
        {review && <Confirmation review={review} />}
        {deleteChat && (
          <Confirmation
            review={{
              changes: [`Delete “${deleteChat.title}” and its saved messages.`],
              decide(decision) {
                const chat = deleteChat;
                setDeleteChat(undefined);
                if (!decision || !profile || !store) return;
                void perform(async (signal) => {
                  await withConversation(chat.id, async () => {
                    if (isLocalChat(chat.id))
                      await store.removeTranscript(chat.id);
                    else {
                      const provider = await openConversationProvider(
                        profile,
                        signal,
                      );
                      await provider.remove(chat.id);
                      await store.update(chat.id);
                    }
                    await clearCheckpoint(chat.id);
                  });
                  setChats(await store.list());
                  if (selected?.id === chat.id) reset();
                });
              },
            }}
          />
        )}
      </MessageScroller>
      <footer className="assistant-footer">
        {warning && (
          <p className="assistant-status" role="status">
            {warning}
          </p>
        )}
        {error && (
          <p className="assistant-error" role="alert">
            {error}
          </p>
        )}
        <div className="assistant-status" role="status">
          {info || (running && !review ? "Working…" : "")}
        </div>
        {screenshotRetry.prompt}
        <PromptInput
          draft={draft}
          onDraft={setDraft}
          send={(text) => {
            send(false, text);
          }}
          stop={() => {
            current.current?.abort();
            if (selected) void clearCheckpoint(selected.id).catch(() => {});
          }}
          running={running}
          disabled={!profile}
        >
          <Select
            id="assistant-model"
            aria-label="Assistant model"
            value={model === null ? "task" : "model:" + model}
            onValueChange={(value) => {
              if (!store) return;
              void store
                .saveModel(
                  value === "task" ? null : value.slice("model:".length),
                )
                .catch((failure: unknown) => {
                  setError(problem(failure));
                });
            }}
            disabled={!store}
            options={[
              [
                "task",
                profile
                  ? `Task model · ${profile.settings.model}`
                  : "Task model",
              ],
              ...(profile?.settings.models.map(
                (id) => ["model:" + id, id] as const,
              ) ?? []),
            ]}
          />
          <Select
            aria-label="Assistant access"
            value={mode}
            onValueChange={setAccess}
            disabled={!store || running}
            options={[
              ["tab", "This tab"],
              ["all", "All tabs"],
            ]}
          />
          <Select
            aria-label="Assistant permission mode"
            value={permissionMode}
            disabled={!store || running}
            onValueChange={(value) => {
              if (!store) return;
              const next = value === "full" ? "full" : "manual";
              setPermissionMode(next);
              void store.savePermissionMode(next).catch((failure: unknown) => {
                setError(problem(failure));
              });
            }}
            options={[
              ["manual", "Manual approval"],
              ["full", "Full access"],
            ]}
          />
          <Select
            aria-label="Assistant service tier"
            value={tier}
            onValueChange={(value) => {
              if (!store) return;
              void store.saveServiceTier(value).catch((failure: unknown) => {
                setError(problem(failure));
              });
            }}
            disabled={!store}
            options={[
              ["inherit", "Default tier"],
              ["default", "Standard"],
              ["flex", "Flex"],
              ["priority", "Priority"],
              ["ultrafast", "Ultrafast"],
            ]}
          />
          <Select
            aria-label="Assistant reasoning effort"
            value={effort}
            onValueChange={(value) => {
              if (!store) return;
              void store
                .saveReasoningEffort(value)
                .catch((failure: unknown) => {
                  setError(problem(failure));
                });
            }}
            disabled={!store}
            options={[
              ["inherit", "Default effort"],
              ...efforts.map(
                (id) =>
                  [
                    id,
                    id === "provider"
                      ? "Provider decides"
                      : id.charAt(0).toUpperCase() + id.slice(1) + " effort",
                  ] as const,
              ),
            ]}
          />
          <button
            type="button"
            onClick={() => {
              setToolsOpen((open) => !open);
            }}
            aria-pressed={toolsOpen}
          >
            <ListFilter size={14} /> Tools
          </button>
        </PromptInput>
        <details className="assistant-access">
          <summary>
            <Shield size={13} /> Access & provider <ChevronDown size={13} />
          </summary>
          <DictationModel />
          <p>
            {meeting
              ? "Meeting chat stays out of Chrome Sync. Requested content goes to "
              : profile?.settings.localChats ||
                  (selected && isLocalChat(selected.id))
                ? "Recent messages sync through Chrome. Prompts and requested tool results are sent to "
                : "Chats and tool results are saved by "}
            {profile
              ? new URL(assistantBase(profile.settings)).hostname
              : "the configured provider"}
            . Only requested page content is read.
          </p>
          <div>
            {fallback && (
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  void allowAccess(fallback).then(
                    (granted) => {
                      setInfo(
                        granted
                          ? "Site access granted."
                          : "Site access declined.",
                      );
                    },
                    (e: unknown) => {
                      setError(problem(e));
                    },
                  );
                }}
              >
                {currentSiteGrant
                  ? "Allow this site"
                  : "Allow previous web tab site"}
              </button>
            )}
            <ScreenshotAccess state={accessState} busy={running} />
            {profile && !providerAccess && (
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  void allowAccess({
                    origins: [
                      aiProviderOrigin(assistantBase(profile.settings)),
                    ],
                  }).catch((e: unknown) => {
                    setError(problem(e));
                  });
                }}
              >
                Allow provider
              </button>
            )}
            <button
              type="button"
              disabled={!profile || profile.settings.localChats || running}
              onClick={() => {
                if (profile && generation)
                  void perform(async (signal) => {
                    const capable = await ensureCompatibility(
                      await openConversationProvider(
                        profile,
                        signal,
                        generation,
                      ),
                      generation,
                    );
                    setInfo(
                      capable
                        ? "Programmatic Tool Calling passed."
                        : "Programmatic Tool Calling unavailable. You can still use ordinary tools.",
                    );
                  });
              }}
            >
              Test compatibility
            </button>
          </div>
        </details>
      </footer>
    </main>
  );
}

function PanelFrame({
  visible,
  src,
  title,
}: {
  visible: boolean;
  src: string;
  title: string;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  function notify() {
    ref.current?.contentWindow?.postMessage(
      visible ? "mods.panel.show" : "mods.panel.pause",
      location.origin,
    );
  }
  useEffect(notify, [visible]);
  return (
    <iframe
      hidden={!visible}
      ref={ref}
      className="mods-side-view"
      src={src}
      title={title}
      onLoad={notify}
    />
  );
}
function Sidebar({ windowId }: { windowId: number }) {
  const [warm, setWarm] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setWarm(true);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);
  const initial = new URLSearchParams(location.search).get("view");
  const [view, setView] = useState(
    initial === "webmcp" || initial === "meeting" || initial === "history"
      ? initial
      : "assistant",
  );
  useEffect(
    () =>
      watchPanelToggle(windowId, view, () => {
        setView("assistant");
      }),
    [windowId, view],
  );
  const [method, setMethod] = useState("api");
  const [assistantProfile, setAssistantProfile] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [meeting, setMeeting] = useState<MeetingLink>();
  const [jump, setJump] = useState<MeetingLink>();
  const binding = meeting?.profile === assistantProfile ? meeting : undefined;
  const onJump = binding
    ? (at: number) => {
        setJump({ ...binding, at });
        setView("meeting");
      }
    : undefined;
  const draftKey =
    assistantProfile + "." + method + (binding ? "." + binding.id : "");
  function attach(link: MeetingLink, prompt: string) {
    if (link.profile !== assistantProfile) return;
    const key = assistantProfile + "." + method + "." + link.id;
    setMeeting(link);
    setView("assistant");
    setDrafts((all) => ({
      ...all,
      [key]: [all[key], prompt].filter(Boolean).join("\n\n"),
    }));
  }
  useEffect(() => {
    if (!assistantProfile) return;
    return watchMeetingRequest(windowId, attach, (id) => {
      setJump({ id, profile: assistantProfile, title: "" });
      setView("meeting");
    });
  }, [windowId, assistantProfile, method]);
  useEffect(() => {
    if (meeting && meeting.profile !== assistantProfile) setMeeting(undefined);
  }, [assistantProfile, meeting]);
  const draft = drafts[draftKey] ?? "";
  function setDraft(value: string) {
    setDrafts((all) => ({ ...all, [draftKey]: value }));
  }
  useEffect(() => {
    if (!assistantProfile) return;
    return watchRepair(windowId, (prompt) => {
      setMeeting(undefined);
      const draftKey = assistantProfile + "." + method;
      setView("assistant");
      setDrafts((all) => {
        const previous = all[draftKey] ?? "";
        return previous.includes(prompt)
          ? all
          : {
              ...all,
              [draftKey]: [previous, prompt].filter(Boolean).join("\n\n"),
            };
      });
    });
  }, [windowId, draftKey, assistantProfile]);
  useEffect(() => {
    let active = true;
    let request = 0;
    const refresh = async () => {
      const token = ++request;
      const profile = await readAiProviderProfile();
      const key = "mods.assistant.method." + profile.id;
      const saved = (await readCodexPreferences(key))[key];
      if (active && token === request) {
        setAssistantProfile(profile.id);
        setMethod(saved === "codex" ? "codex" : "api");
      }
    };
    const stop = watchAiProviderProfile(() => {
      void refresh().catch(() => {});
    });
    void refresh().catch(() => {});
    return () => {
      active = false;
      stop();
    };
  }, []);
  return (
    <>
      <nav className="mods-side-nav" aria-label="Browser Mods side panel">
        {(
          [
            ["assistant", "Assistant"],
            ["webmcp", "WebMCP"],
            ["meeting", "Meetings"],
            ["history", "Chats"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={view === id}
            onClick={() => {
              setView(id);
              setJump(undefined);
            }}
          >
            {label}
          </button>
        ))}
        {view === "assistant" && (
          <Select
            aria-label="Assistant method"
            disabled={!assistantProfile}
            placeholder="Method"
            value={assistantProfile ? method : ""}
            options={[
              ["api", "API provider"],
              ["codex", "Codex"],
            ]}
            onValueChange={(next) => {
              setMethod(next);
              void saveCodexPreferences({
                ["mods.assistant.method." + assistantProfile]: next,
              });
            }}
          />
        )}
        {view === "assistant" && (
          <button
            type="button"
            onClick={() => {
              void openAgentAccess(windowId);
            }}
          >
            Agent access
          </button>
        )}
      </nav>
      {view === "assistant" && binding && (
        <div className="meeting-link">
          <span>
            {binding.title}
            {binding.file ? " · Capture" : ""}
            <small>{binding.id}</small>
          </span>
          <button
            onClick={() => {
              setJump(binding);
              setView("meeting");
            }}
          >
            View Meeting
          </button>
          <button
            aria-label="Detach Meeting"
            onClick={() => {
              setMeeting(undefined);
            }}
          >
            ×
          </button>
        </div>
      )}
      {(warm || view === "assistant") && (
        <div className="mods-mounted" hidden={view !== "assistant"}>
          {!assistantProfile ? (
            <p role="status">Opening Assistant…</p>
          ) : method === "codex" ? (
            <CodexPanel
              visible={view === "assistant"}
              draft={draft}
              setDraft={setDraft}
              key={draftKey}
              meeting={binding}
              onJump={onJump}
              profile={assistantProfile}
              windowId={windowId}
            />
          ) : (
            <Assistant
              visible={view === "assistant"}
              key={draftKey}
              meeting={binding}
              onJump={onJump}
              windowId={windowId}
              draft={draft}
              setDraft={setDraft}
            />
          )}
        </div>
      )}
      {(warm || view === "history") && (
        <PanelFrame
          visible={view === "history"}
          src="chatgpt-history.html?panel"
          title="AI Chat History"
        />
      )}
      {(warm || view === "webmcp") && (
        <PanelFrame
          visible={view === "webmcp"}
          src="webmcp-panel.html"
          title="WebMCP tools"
        />
      )}
      {(warm || view === "meeting") && (
        <div className="mods-mounted" hidden={view !== "meeting"}>
          <Suspense fallback={<p>Opening Meetings…</p>}>
            <MeetingPage
              visible={view === "meeting"}
              key={jump?.id ?? "current"}
              panel
              onAsk={attach}
              initialId={jump?.id}
              initialAt={jump?.at}
            />
          </Suspense>
        </div>
      )}
    </>
  );
}

export async function mountAssistant(container: HTMLElement) {
  const windowId = await panelWindow();
  if (windowId === undefined) {
    container.textContent =
      "Open AI Assistant from the Browser Mods command palette.";
    return;
  }
  createRoot(container).render(<Sidebar windowId={windowId} />);
}
