import { useEffect, useRef, useState, useMemo } from "react";
import { paragraphs } from "../domain/paragraphs";
import {
  timestamp,
  type MeetingRecord,
  type Passage,
  type MeetingLink,
} from "../../../contracts/meeting";
import { appendPassage, modifyPassage, readFile } from "../adapters/library";
import { copyMeetingSummary } from "../adapters/page";
import type { Run } from "./setup";
export type Ask = (link: MeetingLink, prompt: string) => void;

const prompts = [
  ["Ask anything", ""],
  ["Catch me up", "What did I miss in the last five minutes?"],
  ["Summarize so far", "Summarize this Meeting up to now."],
  ["My action items", "What have I been asked to do?"],
  ["Decisions", "What decisions have we made?"],
  ["Open questions", "What remains unresolved?"],
  ["What should I ask?", "Suggest useful questions based on our discussion."],
  ["Explain that", "Explain the most recent topic in simpler terms."],
] as const;
function Media({ item, part }: { item: MeetingRecord; part: Passage }) {
  const [url, setUrl] = useState(""),
    [failed, fail] = useState(false);
  useEffect(() => {
    let active = true,
      src = "";
    void readFile(item.id, item.profile, part)
      .then((blob) => {
        if (active) {
          src = URL.createObjectURL(blob);
          setUrl(src);
        }
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [item.id, item.profile, part]);
  if (failed) return <small role="alert">Capture unavailable.</small>;
  if (!url) return <small>Loading capture…</small>;
  if (part.kind === "audio")
    return <audio controls preload="none" src={url} aria-label={part.text} />;
  return part.kind === "image" ? (
    <a href={url} target="_blank" rel="noreferrer">
      <img loading="lazy" alt={part.text} src={url} />
    </a>
  ) : (
    <video
      controls
      muted
      playsInline
      preload="metadata"
      src={url}
      aria-label={part.text}
    />
  );
}
function highlight(text: string, q: string) {
  const pos = q ? text.toLowerCase().indexOf(q) : -1;
  return pos === -1 ? (
    text
  ) : (
    <>
      {text.slice(0, pos)}
      <mark>{text.slice(pos, pos + q.length)}</mark>
      {text.slice(pos + q.length)}
    </>
  );
}
export function Timeline({
  item,
  parts,
  draft,
  run,
  ask,
  focus,
}: {
  item: MeetingRecord;
  parts: Passage[];
  draft: string;
  run: Run;
  ask: Ask;
  focus: number;
}) {
  const [query, setQuery] = useState(""),
    [note, setNote] = useState(""),
    [index, setIndex] = useState(0);
  const [following, follow] = useState(!item.ended && !focus);
  const [target, setTarget] = useState(focus);
  const [anchor, pin] = useState(0);
  const [editing, edit] = useState(0),
    [caption, setCaption] = useState("");
  const marks = useMemo(
    () => parts.filter((p) => p.kind !== "speech" && p.kind !== "gap"),
    [parts],
  );
  const [more, setMore] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const q = query.toLowerCase().trim();
  const matches = useMemo(
    () => (q ? parts.filter((p) => p.text.toLowerCase().includes(q)) : []),
    [parts, q],
  );
  const selected = q
    ? matches[index % Math.max(1, matches.length)]?.seq
    : target;
  const position = parts.findIndex((p) => p.seq === selected);
  const start = following
    ? Math.max(0, parts.length - 100)
    : position >= 0
      ? Math.max(0, position - 35)
      : Math.min(anchor, Math.max(0, parts.length - 1));
  const end = Math.min(parts.length, start + 100);
  const display = useMemo(() => {
    const visible = parts.slice(start, end);
    return q ? visible : paragraphs(visible, selected ?? 0);
  }, [parts, start, end, q, selected]);
  const link = { id: item.id, title: item.title, profile: item.profile };
  useEffect(() => {
    if (!following || !box.current || window.getSelection()?.toString()) return;
    box.current.scrollTop = box.current.scrollHeight;
  }, [following, parts, draft]);
  useEffect(() => {
    if (!following && selected)
      box.current
        ?.querySelector(".found")
        ?.scrollIntoView({ block: "nearest" });
  }, [selected, following]);
  function jump(seq: number) {
    follow(false);
    setQuery("");
    setTarget(seq);
  }
  function live() {
    setQuery("");
    setTarget(0);
    follow(true);
  }
  function next(n: number) {
    if (matches.length) {
      follow(false);
      setIndex((index + n + matches.length) % matches.length);
    }
  }
  function add(kind: "bookmark" | "note", at?: number) {
    const text = note.trim() || (kind === "bookmark" ? "Bookmark" : "");
    if (!text) return;
    run(async () => {
      await appendPassage(item.id, item.profile, {
        kind,
        text,
        at: at ?? (item.ended ?? Date.now()) - item.started,
      });
      setNote("");
    });
  }
  return (
    <>
      <div className="row">
        <input
          className="grow"
          type="search"
          placeholder="Find in transcript"
          aria-label="Find in transcript"
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            setIndex(0);
            follow(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              next(e.shiftKey ? -1 : 1);
            }
            if (e.key === "Escape") setQuery("");
          }}
        />
        {q && (
          <>
            <small>
              {matches.length ? (index % matches.length) + 1 : 0}/
              {matches.length}
            </small>
            <button
              disabled={!matches.length}
              aria-label="Previous result"
              onClick={() => {
                next(-1);
              }}
            >
              ↑
            </button>
            <button
              disabled={!matches.length}
              aria-label="Next result"
              onClick={() => {
                next(1);
              }}
            >
              ↓
            </button>
          </>
        )}
        {!following && (
          <button className="quiet" onClick={live}>
            {item.ended ? "Latest" : "Jump to live"}
          </button>
        )}
        {!!marks.length && (
          <select
            className="marks"
            aria-label="Jump to note, bookmark or capture"
            value=""
            onChange={(e) => {
              jump(Number(e.currentTarget.value));
              e.currentTarget.value = "";
            }}
          >
            <option value="">Moments ({marks.length})</option>
            {marks.map((p) => (
              <option key={p.seq} value={p.seq}>
                {timestamp(p.at)} · {p.text.slice(0, 60)}
              </option>
            ))}
          </select>
        )}
        <button
          className="primary"
          aria-expanded={more}
          onClick={() => {
            setMore(!more);
          }}
        >
          Ask AI
        </button>
      </div>
      {more && (
        <div className="row">
          {prompts.map(([title, prompt]) => (
            <button
              key={title}
              onClick={() => {
                ask(link, prompt);
              }}
            >
              {title}
            </button>
          ))}
        </div>
      )}
      <section
        ref={box}
        className="feed"
        aria-label="Transcript"
        tabIndex={0}
        onScroll={(e) => {
          const t = e.currentTarget;
          if (following && t.scrollHeight - t.scrollTop - t.clientHeight > 36) {
            pin(start);
            setTarget(0);
            follow(false);
          }
        }}
      >
        {start > 0 && (
          <button
            className="quiet"
            onClick={() => {
              jump(parts[Math.max(0, start - 40)]?.seq ?? 0);
            }}
          >
            Earlier passages
          </button>
        )}
        {display.map((p) => (
          <article
            className={"entry " + p.kind + (selected === p.seq ? " found" : "")}
            key={p.seq}
          >
            <div className="row">
              <time className="grow">
                {timestamp(p.at)} {p.kind !== "speech" && " · " + p.kind}
              </time>
              <button
                className="quiet"
                aria-label={"Copy passage " + String(p.seq)}
                onClick={() => {
                  run(() => copyMeetingSummary(p.text), "Copied.");
                }}
              >
                Copy
              </button>
              {p.kind === "speech" && (
                <button
                  className="quiet"
                  onClick={() => {
                    add("bookmark", p.at);
                  }}
                >
                  Bookmark
                </button>
              )}
              <button
                className="quiet"
                onClick={() => {
                  ask(
                    {
                      ...link,
                      at: p.at,
                      ...(p.file && p.kind !== "audio" ? { file: p.file } : {}),
                    },
                    p.file && p.kind !== "audio"
                      ? "Explain this capture in the context of the discussion at " +
                          timestamp(p.at) +
                          "."
                      : "Explain what was said around " + timestamp(p.at) + ".",
                  );
                }}
              >
                {p.file && p.kind !== "audio"
                  ? "Analyze this capture"
                  : "Explain"}
              </button>
            </div>
            {p.file && <Media item={item} part={p} />}
            <p>{highlight(p.text, q)}</p>
            {p.kind !== "speech" && p.kind !== "gap" && (
              <div className="row">
                {p.size && <small>{Math.ceil(p.size / 1024)} KB</small>}
                {editing === p.seq ? (
                  <form
                    className="row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      run(async () => {
                        await modifyPassage(
                          item.id,
                          item.profile,
                          p.seq,
                          caption.trim(),
                        );
                        edit(0);
                      });
                    }}
                  >
                    <input
                      className="grow"
                      autoFocus
                      aria-label="Edit text"
                      maxLength={4000}
                      value={caption}
                      onChange={(e) => {
                        setCaption(e.currentTarget.value);
                      }}
                    />
                    <button disabled={!caption.trim()}>Save</button>
                    <button
                      type="button"
                      onClick={() => {
                        edit(0);
                      }}
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <button
                    onClick={() => {
                      edit(p.seq);
                      setCaption(p.text);
                    }}
                  >
                    Edit
                  </button>
                )}
                <button
                  onClick={() => {
                    if (confirm("Delete this item?"))
                      run(() => modifyPassage(item.id, item.profile, p.seq));
                  }}
                >
                  Delete
                </button>
              </div>
            )}
          </article>
        ))}
        {end < parts.length && (
          <button
            onClick={() => {
              jump(parts[Math.min(parts.length - 1, end + 30)]?.seq ?? 0);
            }}
          >
            Later passages
          </button>
        )}
        {!parts.length && !draft && (
          <p className="muted">
            {item.ended
              ? "No speech was transcribed."
              : "Listening for speech…"}
          </p>
        )}
        {draft && end === parts.length && (
          <div className="entry muted">
            <small>Provisional</small>
            <p>{draft}</p>
          </div>
        )}
      </section>
      <div className="row">
        <input
          maxLength={4000}
          placeholder="Add a note…"
          aria-label="Note"
          className="grow"
          value={note}
          onChange={(e) => {
            setNote(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") add("note");
          }}
        />
        <button
          disabled={!note.trim()}
          onClick={() => {
            add("note");
          }}
        >
          Add
        </button>
        <button
          onClick={() => {
            add("bookmark");
          }}
        >
          Bookmark now
        </button>
      </div>
    </>
  );
}
