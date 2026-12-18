import { IconButton } from "../../../ui/button";
import { recordDictation } from "../adapters/dictation";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  CircleAlert,
  Clipboard,
  LoaderCircle,
  Mic,
  ShieldCheck,
  Square,
  Wrench,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Review } from "../adapters/turn";

export type Message = { role: "user" | "assistant"; text: string };
export type Activity = {
  id: string;
  name: string;
  status: "running" | "done" | "error" | "review";
  detail?: string;
};

// Adapted from shadcn AI Elements Message, Message Scroller, Prompt Input,
// Tool, and Confirmation for the extension's Redact runtime and theme.
type Jump = ((at: number) => void) | undefined;
function formatted(value: string, onJump: Jump) {
  return value
    .split(/(```[\s\S]*?(?:```|$))/)
    .filter(Boolean)
    .map((chunk, index) =>
      chunk.startsWith("```") ? (
        <pre key={index}>
          <code>{chunk.replace(/^```[^\n]*\n?/, "").replace(/```$/, "")}</code>
        </pre>
      ) : (
        <div key={index} className="assistant-prose">
          {chunk
            .trim()
            .split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[\d{2,3}:[0-5]\d:[0-5]\d\])/g)
            .map((word, part) =>
              onJump && /^\[\d{2,3}:[0-5]\d:[0-5]\d\]$/.test(word) ? (
                <button
                  className="meeting-time"
                  key={part}
                  onClick={() => {
                    onJump(
                      word
                        .slice(1, -1)
                        .split(":")
                        .reduce((t, v) => t * 60 + Number(v), 0) * 1000,
                    );
                  }}
                >
                  {word}
                </button>
              ) : word.startsWith("**") && word.endsWith("**") ? (
                <strong key={part}>{word.slice(2, -2)}</strong>
              ) : word.startsWith("`") && word.endsWith("`") ? (
                <code key={part}>{word.slice(1, -1)}</code>
              ) : (
                word
              ),
            )}
        </div>
      ),
    );
}

export function ChatMessage({
  message,
  onJump,
}: {
  message: Message;
  onJump?: Jump;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <article
      data-slot="ai-message"
      data-role={message.role}
      aria-label={message.role === "user" ? "You" : "Assistant"}
    >
      {message.role === "user" ? (
        <div className="assistant-prose">{message.text}</div>
      ) : (
        formatted(message.text, onJump)
      )}
      {message.role === "assistant" && (
        <button
          className="assistant-icon copy-message"
          type="button"
          title="Copy message"
          aria-label={copied ? "Copied" : "Copy message"}
          onClick={() => {
            void navigator.clipboard.writeText(message.text).then(
              () => {
                setCopied(true);
              },
              () => {
                setCopied(false);
              },
            );
          }}
        >
          {copied ? <Check size={15} /> : <Clipboard size={15} />}
        </button>
      )}
    </article>
  );
}

export function MessageScroller({
  children,
  revision,
}: {
  children: ReactNode;
  revision: unknown;
}) {
  const area = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  useEffect(() => {
    const node = area.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [revision]);
  useEffect(() => {
    const node = area.current;
    if (!node) return;
    // A narrower panel gives the composer and navigation more rows. Keep the
    // latest reply in view unless the reader scrolled back through the chat.
    const observer = new ResizeObserver(() => {
      if (follow.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div className="assistant-scroll-region">
      <div
        data-slot="ai-message-scroller"
        ref={area}
        role="log"
        aria-label="Conversation"
        aria-live="off"
        onScroll={() => {
          const node = area.current;
          if (!node) return;
          follow.current =
            node.scrollHeight - node.clientHeight - node.scrollTop < 56;
          setAway(!follow.current);
        }}
      >
        {children}
      </div>
      {away && (
        <button
          type="button"
          className="assistant-jump"
          onClick={() => {
            follow.current = true;
            if (area.current)
              area.current.scrollTop = area.current.scrollHeight;
            setAway(false);
          }}
        >
          <ArrowDown size={14} /> Latest
        </button>
      )}
    </div>
  );
}

export function updateActivity(items: Activity[], event: Activity) {
  const index = items.findIndex((item) => item.id === event.id);
  return index < 0
    ? [...items, event]
    : items.map((item, i) => (i === index ? event : item));
}
export function ToolActivity({
  items,
  hosts,
}: {
  items: Activity[];
  hosts: string[];
}) {
  const list = useRef<HTMLUListElement>(null);
  const follow = useRef(true);
  function reveal() {
    const el = list.current;
    if (el && follow.current && el.clientHeight) el.scrollTop = el.scrollHeight;
  }
  useEffect(() => {
    if (!items.length) follow.current = true;
    reveal();
  }, [items]);
  if (!items.length) return null;
  return (
    <details data-slot="ai-tool" onToggle={reveal}>
      <summary>
        <ChevronRight size={14} className="assistant-chevron" />
        <Wrench size={14} />
        <span>
          {items.length} {items.length === 1 ? "tool call" : "tool calls"}
        </span>
        {hosts.length > 0 && (
          <small>
            {hosts.length === 1 ? hosts[0] : `${hosts.length} sites`}
          </small>
        )}
      </summary>
      <ul
        ref={list}
        className="assistant-tool-scroll"
        tabIndex={0}
        aria-label="Tool call history"
        onScroll={(event) => {
          const el = event.currentTarget;
          if (el.clientHeight)
            follow.current =
              el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
        }}
      >
        {items.map((item) => (
          <li key={item.id} data-status={item.status}>
            {item.status === "done" ? (
              <Check size={14} />
            ) : item.status === "error" ? (
              <CircleAlert size={14} />
            ) : item.status === "review" ? (
              <ShieldCheck size={14} />
            ) : (
              <LoaderCircle size={14} className="assistant-spin" />
            )}
            <div>
              <strong title={item.name}>
                {item.name.replaceAll("_", " ")}
              </strong>
              <span className="assistant-call-state">
                {
                  {
                    done: "Done",
                    error: "Stopped",
                    running: "Running",
                    review: "Review",
                  }[item.status]
                }
              </span>
              {item.detail && <small>{item.detail}</small>}
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function Confirmation({ review }: { review: Review }) {
  return (
    <section data-slot="ai-confirmation" aria-label="Review proposed actions">
      <header>
        <ShieldCheck size={17} />
        <strong>Review proposed actions</strong>
      </header>
      <ul>
        {review.changes.map((change, index) => (
          <li key={index}>{change}</li>
        ))}
      </ul>
      <footer>
        <button
          type="button"
          onClick={() => {
            review.decide(false);
          }}
        >
          Decline
        </button>
        <button
          type="button"
          className="assistant-primary"
          onClick={() => {
            review.decide(true);
          }}
        >
          Approve {review.changes.length === 1 ? "action" : "actions"}
        </button>
      </footer>
    </section>
  );
}

export function PromptInput({
  draft,
  onDraft,
  send,
  stop,
  running,
  disabled,
  children,
}: {
  draft: string;
  onDraft: (value: string) => void;
  send: (text: string) => void;
  stop: () => void;
  running: boolean;
  disabled: boolean;
  children: ReactNode;
}) {
  const [phase, setPhase] = useState<
    "idle" | "starting" | "recording" | "transcribing"
  >("idle");
  const [error, setError] = useState("");
  const session = useRef<AbortController | undefined>(undefined);
  const finish = useRef<(() => void) | undefined>(undefined);
  const submitTranscript = useRef(false);
  const latest = useRef({ draft, onDraft, send, disabled, running });
  latest.current = { draft, onDraft, send, disabled, running };
  useEffect(
    () => () => {
      session.current?.abort();
    },
    [],
  );
  async function dictate() {
    if (session.current) return;
    const controller = new AbortController();
    session.current = controller;
    setPhase("starting");
    setError("");
    try {
      const recording = await recordDictation(controller.signal, setError);
      finish.current = recording.finish;
      setPhase("recording");
      const text = await recording.transcript;
      controller.signal.throwIfAborted();
      const current = latest.current;
      const combined = [current.draft.trimEnd(), text]
        .filter(Boolean)
        .join(" ");
      current.onDraft(combined);
      if (combined.length > 8000)
        setError("Trim the draft to 8,000 characters before sending.");
      else if (
        submitTranscript.current &&
        !current.disabled &&
        !current.running
      )
        current.send(combined);
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(
          failure instanceof Error ? failure.message : "Dictation failed.",
        );
    } finally {
      finish.current = undefined;
      submitTranscript.current = false;
      session.current = undefined;
      if (!controller.signal.aborted) setPhase("idle");
    }
  }
  function finishDictation(submit: boolean) {
    if (!finish.current) return;
    submitTranscript.current = submit;
    setPhase("transcribing");
    finish.current();
    finish.current = undefined;
  }
  return (
    <form
      data-slot="ai-prompt-input"
      onSubmit={(event) => {
        event.preventDefault();
        if (running || disabled) return;
        if (phase === "recording") finishDictation(true);
        else if (phase === "idle" && draft.trim() && draft.length <= 8000)
          send(draft);
      }}
    >
      <textarea
        rows={2}
        maxLength={8000}
        aria-label="Message AI Assistant"
        placeholder="Ask about a page or change a setting…"
        value={draft}
        disabled={disabled}
        onChange={(event) => {
          onDraft(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          )
            return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
      />
      <div data-slot="input-group-addon">
        {children}
        <span className="composer-actions">
          <IconButton
            variant={phase === "recording" ? "destructive" : "ghost"}
            label={
              phase === "recording" ? "Stop and insert transcript" : "Dictate"
            }
            disabled={
              disabled ||
              running ||
              phase === "starting" ||
              phase === "transcribing"
            }
            onClick={() => {
              if (phase === "recording") finishDictation(false);
              else void dictate();
            }}
          >
            {phase === "recording" ? (
              <Square size={14} fill="currentColor" />
            ) : phase === "idle" ? (
              <Mic size={16} />
            ) : (
              <LoaderCircle size={16} />
            )}
          </IconButton>
          {running ? (
            <IconButton label="Stop" onClick={stop}>
              <Square size={15} />
            </IconButton>
          ) : (
            <IconButton
              type="submit"
              variant="primary"
              label="Send"
              disabled={
                disabled ||
                (phase !== "recording" &&
                  (phase !== "idle" || !draft.trim() || draft.length > 8000))
              }
            >
              <ArrowUp size={17} />
            </IconButton>
          )}
        </span>
      </div>
      {phase !== "idle" && (
        <small role="status">
          {phase === "recording"
            ? "Recording…"
            : phase === "starting"
              ? "Opening microphone…"
              : "Transcribing…"}
        </small>
      )}
      {error && <small role="alert">{error}</small>}
    </form>
  );
}
