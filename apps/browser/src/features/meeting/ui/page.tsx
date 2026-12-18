import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Folder,
  Pencil,
  Library,
  Plus,
  PanelRight,
  ExternalLink,
} from "lucide-react";
import { ModIcon } from "../../../ui/mod-icon";
import {
  timestamp,
  type MeetingRecord,
  type MeetingState,
  type Passage,
} from "../../../contracts/meeting";
import { readMeeting, watchMeeting } from "../adapters/storage";
import {
  editRecord,
  deliver,
  openInKol,
  getRecord,
  listMeetings,
  observeLibrary,
  passages,
} from "../adapters/library";
import {
  watchAiProviderProfile,
  askMeeting,
  copyMeetingSummary,
  defaults,
  exportMeeting,
  fullText,
  generateNotes,
  meetingAction,
  meetingIssue,
  openMeetingPage,
  openMeetingSidebar,
} from "../adapters/page";
import { History } from "./history";
import { Setup, CaptureControls, type Run } from "./setup";
import { Timeline, type Ask } from "./timeline";

const labels = {
  tab: "Tab playback",
  desktop: "Desktop output",
  microphone: "Microphone",
  window: "Window",
};
type Config = Awaited<ReturnType<typeof defaults>>;
export function MeetingPage({
  visible = true,
  panel,
  onAsk,
  initialId,
  initialAt,
}: {
  panel: boolean;
  visible?: boolean;
  onAsk?: Ask;
  initialId?: string | undefined;
  initialAt?: number | undefined;
}) {
  const [config, setConfig] = useState<Config>();
  const [state, setState] = useState<MeetingState>();
  const [history, setHistory] = useState<MeetingRecord[]>([]);
  const [selected, setSelected] = useState(initialId ?? "");
  const [focus, setFocus] = useState(0);
  const [library, showLibrary] = useState(false);
  const [editor, edit] = useState<"Rename" | "Groups">();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [item, setItem] = useState<MeetingRecord>();
  const [parts, setParts] = useState<Passage[]>([]);
  const last = useRef(0);
  const showing = useRef(visible);
  showing.current = visible;
  const resume = useRef<(() => void) | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function failed(e: unknown) {
    setError(e instanceof Error ? e.message : "Meeting action failed.");
  }
  const run: Run = (action, success = "") => {
    setBusy(true);
    setError("");
    setNotice("");
    void action()
      .then(() => {
        setNotice(success);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setNotice("");
        }, 2400);
      }, failed)
      .finally(() => {
        setBusy(false);
      });
  };
  useEffect(() => {
    let active = true,
      version = 0;
    const aliveNow = () => active;
    async function refresh() {
      const pass = ++version;
      const current = await readMeeting();
      if (active && pass === version) setState(current);
    }
    const watch = watchAiProviderProfile(() => {
      void defaults()
        .then((prefs) => {
          if (!active) return;
          setConfig(prefs);
          setSelected("");
          setHistory([]);
          showLibrary(false);
          if (visible) void meetingAction("view").catch(failed);
        })
        .catch(failed);
    });
    const unwatch = visible
      ? watchMeeting(() => {
          void refresh().catch(failed);
        })
      : undefined;
    void (async () => {
      if (visible) await meetingAction("view");
      const [prefs, issue] = await Promise.all([defaults(), meetingIssue()]);
      if (!aliveNow()) return;
      setConfig(prefs);
      if (issue) setError(issue);
      if (visible) await refresh();
    })().catch(failed);
    return () => {
      active = false;
      watch();
      unwatch?.();
      clearTimeout(timer.current);
    };
  }, [visible]);
  const profile = config?.profile ?? "";
  const current = state?.profile === profile ? state : undefined;
  const active = current && current.phase !== "complete" ? current : undefined;
  const id = library ? "" : selected || current?.id || "";
  const record = item?.id === id && item.profile === profile ? item : undefined;
  useEffect(() => {
    if (!profile) return;
    let alive = true,
      rev = 0,
      cache: Passage[] = [],
      reset = false;
    edit(undefined);
    setItem(undefined);
    setParts([]);
    last.current = 0;
    async function load(changed = "") {
      if (id && changed && changed !== id && changed !== "reset:" + id) return;
      const token = ++rev;
      if (!id) {
        const list = await listMeetings(profile, failed);
        if (alive && token === rev) setHistory(list);
        return;
      }
      if (changed.startsWith("reset:")) reset = true;
      const next = await getRecord(id, profile);
      const seq = reset ? 0 : last.current;
      const more = next.count > seq ? await passages(id, profile, seq) : [];
      if (!alive || token !== rev) return;
      if (reset || more.length) {
        cache = [...(reset ? [] : cache), ...more];
        last.current = Math.max(next.count, more.at(-1)?.seq ?? 0);
        reset = false;
        setParts([...cache].sort((a, b) => a.at - b.at || a.seq - b.seq));
      }
      setItem(next);
    }
    function refresh(change?: string) {
      // A hidden, warmed view can hear many capture/transcript updates.
      // Coalesce them into one read on return without unmounting the editor.
      if (!showing.current) {
        if (change === "reset:" + id) reset = true;
        resume.current = refresh;
        return;
      }
      void load(change).catch((e: unknown) => {
        if (alive) {
          failed(e);
          setSelected("");
          showLibrary(true);
        }
      });
    }
    const off = observeLibrary(refresh);
    refresh();
    return () => {
      alive = false;
      resume.current = undefined;
      off();
    };
  }, [id, profile]);
  useEffect(() => {
    if (visible && resume.current) {
      const refresh = resume.current;
      resume.current = undefined;
      refresh();
    }
  }, [visible]);
  const ask: Ask =
    onAsk ??
    ((link, prompt) => {
      run(() => askMeeting(link, prompt));
    });
  function open(next = "", seq = 0) {
    setSelected(next);
    setFocus(seq);
    showLibrary(false);
    setError("");
  }
  const draft = id === current?.id ? (current.draft ?? "") : "";
  const hasSpeech = !!draft || parts.some((p) => p.kind === "speech");
  const transcript = () =>
    [...parts.filter((p) => p.kind === "speech").map((p) => p.text), draft]
      .filter(Boolean)
      .join("\n");
  const jump =
    initialAt !== undefined && id === initialId
      ? (
          parts.find(
            (p) => Math.floor(p.at / 1000) === Math.floor(initialAt / 1000),
          ) ?? parts.findLast((p) => p.at < initialAt)
        )?.seq
      : undefined;
  return (
    <main className="meetings">
      <header className="row">
        <h1>
          <ModIcon name="meeting-notes" size={24} />
          Meetings
        </h1>
        {id && (
          <button
            title="Library"
            aria-label="Library"
            onClick={() => {
              showLibrary(true);
            }}
          >
            <Library size={16} />
            <span>Library</span>
          </button>
        )}
        {active && id !== active.id && (
          <button
            className="live"
            onClick={() => {
              open();
            }}
          >
            ● Live
          </button>
        )}
        {!active && (current || selected || library) && (
          <button
            title="New meeting"
            aria-label="New meeting"
            onClick={() => {
              run(async () => {
                if (current) await meetingAction("new", { id: current.id });
                open();
              });
            }}
          >
            <Plus size={16} />
            <span>New meeting</span>
          </button>
        )}
        <button
          className="quiet"
          aria-label={panel ? "Open in a tab" : "Open in sidebar"}
          title={panel ? "Open in a tab" : "Open in sidebar"}
          onClick={() => {
            run(() => (panel ? openMeetingPage(id) : openMeetingSidebar(id)));
          }}
        >
          {panel ? <ExternalLink size={16} /> : <PanelRight size={16} />}
          <span>{panel ? "Open in a tab" : "Open in sidebar"}</span>
        </button>
      </header>
      {(error || notice) && (
        <div className="feedback row">
          <span className="grow" role={error ? "alert" : "status"}>
            {error || notice}
          </span>
          <button
            aria-label="Dismiss"
            onClick={() => {
              setError("");
              setNotice("");
            }}
          >
            ×
          </button>
        </div>
      )}
      {state &&
        state.profile !== profile &&
        config &&
        state.phase !== "complete" && (
          <p role="alert">
            A Meeting is recording in another profile.{" "}
            <button
              className="danger"
              onClick={() => {
                run(() => meetingAction("stop", { id: state.id }));
              }}
            >
              Stop recording
            </button>
          </p>
        )}
      {config && active && (
        <CaptureControls
          visible={visible}
          panel={panel}
          state={active}
          config={config}
          busy={busy}
          run={run}
        />
      )}
      {config && !id && (
        <div className="split">
          {(!state || state.phase === "complete") && (
            <Setup
              visible={visible}
              key={profile}
              started={() => {
                open();
              }}
              config={config}
              panel={panel}
              run={run}
              busy={busy}
            />
          )}
          <History items={history} run={run} open={open} />
        </div>
      )}
      {record && (
        <>
          <div>
            <div className="row metadata">
              <h2 className="grow">{record.title}</h2>
              {record.revision ? (
                <button
                  onClick={() => {
                    run(() => openInKol(record));
                  }}
                >
                  Open in Kol
                </button>
              ) : record.ended && record.destination === "kol" ? (
                <button
                  onClick={() => {
                    run(() => deliver(record.id, profile), "Saved to Kol.");
                  }}
                >
                  Recovery draft · Retry saving to Kol
                </button>
              ) : null}
              <button
                className="quiet"
                aria-label="Rename"
                title="Rename"
                onClick={() => {
                  edit("Rename");
                  setValue(record.title);
                }}
              >
                <Pencil size={15} />
                <span>Rename</span>
              </button>
              <button
                className="quiet"
                aria-label="Groups"
                title="Groups"
                onClick={() => {
                  edit("Groups");
                  setValue(record.groups.join(", "));
                }}
              >
                <Folder size={15} />
                <span>Groups</span>
              </button>
              {record.ended && (
                <button
                  className="quiet"
                  aria-label={record.archived ? "Restore" : "Archive"}
                  title={record.archived ? "Restore" : "Archive"}
                  onClick={() => {
                    run(() =>
                      editRecord(id, record.profile, {
                        archived: !record.archived,
                      }),
                    );
                  }}
                >
                  {record.archived ? (
                    <ArchiveRestore size={15} />
                  ) : (
                    <Archive size={15} />
                  )}
                  <span>{record.archived ? "Restore" : "Archive"}</span>
                </button>
              )}
            </div>
            {editor && (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  run(async () => {
                    await editRecord(
                      id,
                      profile,
                      editor === "Rename"
                        ? { title: value.trim() }
                        : {
                            groups: [
                              ...new Set(
                                value
                                  .split(",")
                                  .map((v) => v.trim())
                                  .filter(Boolean),
                              ),
                            ],
                          },
                    );
                    edit(undefined);
                  });
                }}
              >
                <label className="grow">
                  {editor === "Rename"
                    ? "Meeting title"
                    : "Groups, separated by commas"}
                  <input
                    autoFocus
                    maxLength={240}
                    value={value}
                    onChange={(e) => {
                      setValue(e.currentTarget.value);
                    }}
                  />
                </label>
                <button
                  disabled={busy || (editor === "Rename" && !value.trim())}
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => {
                    edit(undefined);
                  }}
                >
                  Cancel
                </button>
              </form>
            )}
            <small>
              {record.workflow && record.workflow !== "meeting" ? (
                {
                  file: "File",
                  dictation: "Dictation",
                  voice: "Voice message",
                }[record.workflow]
              ) : (
                <>
                  {record.ended ? "Meeting ended" : "Transcribing"} ·{" "}
                  {labels[record.source]} ·{" "}
                  {record.mode === "realtime" ? "Realtime" : "Chunks"}
                </>
              )}
            </small>
            <small>
              {" "}
              {record.ended
                ? " · " + timestamp(record.ended - record.started)
                : ""}{" "}
              {record.groups.length ? " · " + record.groups.join(" · ") : ""}
            </small>
          </div>
          {current?.id === id && current.timedOut && (
            <p role="status">Meeting time limit reached.</p>
          )}
          {(record.failure || active?.failure) && (
            <p role="alert">{record.failure || active?.failure}</p>
          )}
          <Timeline
            key={id + "." + String(jump ?? focus)}
            item={record}
            parts={parts}
            run={run}
            draft={draft}
            ask={ask}
            focus={jump ?? focus}
          />
          <div className="row">
            <button
              disabled={!hasSpeech}
              onClick={() => {
                run(() => copyMeetingSummary(transcript()), "Copied.");
              }}
            >
              Copy transcript
            </button>
            {record.ended && (
              <button
                disabled={!hasSpeech || busy}
                onClick={() => {
                  run(() => generateNotes(record, parts));
                }}
              >
                {record.notes ? "Regenerate notes" : "Generate notes"}
              </button>
            )}
            <details>
              <summary>Export</summary>
              <div className="row">
                <button
                  onClick={() => {
                    run(
                      () => copyMeetingSummary(fullText(record, parts)),
                      "Copied.",
                    );
                  }}
                >
                  Copy notes and transcript
                </button>
                <button
                  onClick={() => {
                    run(
                      () =>
                        copyMeetingSummary(
                          parts
                            .filter((p) => p.kind === "bookmark")
                            .map((p) => timestamp(p.at) + " " + p.text)
                            .join("\n"),
                        ),
                      "Copied.",
                    );
                  }}
                >
                  Copy bookmarks
                </button>
                {(["txt", "md", "zip"] as const).map((format) => (
                  <button
                    key={format}
                    onClick={() => {
                      run(() => exportMeeting(record, parts, format));
                    }}
                  >
                    {format === "txt"
                      ? "Text"
                      : format === "md"
                        ? "Markdown"
                        : "ZIP with visuals"}
                  </button>
                ))}
              </div>
            </details>
          </div>
          {record.notes && (
            <section className="column card" aria-label="Generated notes">
              <h3>Summary</h3>
              <p>{record.notes.summary}</p>
              {record.notes.decisions.length > 0 && (
                <>
                  <h3>Decisions</h3>
                  <ul>
                    {record.notes.decisions.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                </>
              )}
              {record.notes.actions.length > 0 && (
                <>
                  <h3>Action items</h3>
                  <ul>
                    {record.notes.actions.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
