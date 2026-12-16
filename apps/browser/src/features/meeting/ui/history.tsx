import { workflows } from "../adapters/policy";
import { useEffect, useState } from "react";
import type { MeetingRecord, Passage } from "../../../contracts/meeting";
import { editRecord, searchLibrary } from "../adapters/library";
import { meetingAction } from "../adapters/page";
import type { Run } from "./setup";
export function History({
  items,
  open,
  run,
}: {
  items: MeetingRecord[];
  open: (id: string, seq?: number) => void;
  run: Run;
}) {
  const [kind, setKind] = useState("");
  const [query, setQuery] = useState(""),
    [group, setGroup] = useState(""),
    [date, setDate] = useState("");
  const [filter, setFilter] = useState("recent"),
    [selected, setSelected] = useState<string[]>([]);
  const [results, setResults] =
    useState<Map<string, Pick<Passage, "seq" | "text"> | undefined>>();
  const [limit, setLimit] = useState(30);
  const [searchError, error] = useState(false);
  const [usage, setUsage] = useState("");
  useEffect(() => {
    const control = new AbortController();
    error(false);
    setResults(undefined);
    const timer = setTimeout(() => {
      void searchLibrary(items, query, control.signal)
        .then((matches) => {
          if (!control.signal.aborted) setResults(matches);
        })
        .catch(() => {
          if (!control.signal.aborted) error(true);
        });
    }, 150);
    return () => {
      control.abort();
      clearTimeout(timer);
    };
  }, [items, query]);
  useEffect(() => {
    void navigator.storage
      .estimate()
      .then(({ quota = 0, usage = 0 }) => {
        setUsage(
          (usage / 1048576).toFixed(1) +
            " MB used by Browser Mods" +
            (quota && quota - usage < 104857600
              ? " · Low storage. Export or delete saved visuals."
              : ""),
        );
      })
      .catch(() => {});
  }, [items]);
  const visible = items.filter(
    (item) =>
      (!kind || kind === (item.workflow ?? "meeting")) &&
      (filter === "all" || item.archived === (filter === "archived")) &&
      (!group || item.groups.includes(group)) &&
      (!date ||
        new Date(item.started).toDateString() ===
          new Date(date + "T00:00").toDateString()) &&
      (!query || results?.has(item.id)),
  );
  const chosen = visible.filter((item) => selected.includes(item.id));
  function bulk(action: "archive" | "restore" | "delete") {
    if (
      action === "delete" &&
      !confirm(
        "Permanently delete " +
          String(chosen.length) +
          " entries and all their attachments?",
      )
    )
      return;
    run(async () => {
      for (const item of chosen) {
        if (action === "delete") await meetingAction("delete", { id: item.id });
        else
          await editRecord(item.id, item.profile, {
            archived: action === "archive",
          });
      }
      setSelected([]);
    });
  }
  return (
    <section className="column">
      <h2>
        Library{" "}
        <small>
          {visible.length} {visible.length === 1 ? "entry" : "entries"}
        </small>
      </h2>
      {searchError && (
        <small role="alert">
          Search unavailable. Check your library connection and retry.
        </small>
      )}
      <input
        type="search"
        placeholder="Search meetings, notes and transcripts"
        aria-label="Search meetings"
        value={query}
        onChange={(e) => {
          setQuery(e.currentTarget.value);
        }}
      />
      <select
        aria-label="Transcript type"
        value={kind}
        onChange={(e) => {
          setKind(e.currentTarget.value);
        }}
      >
        <option value="">All transcripts</option>
        {Object.entries(workflows).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      <div className="row">
        <select
          className="grow"
          aria-label="Archive filter"
          value={filter}
          onChange={(e) => {
            setFilter(e.currentTarget.value);
          }}
        >
          <option value="recent">Recent</option>
          <option value="archived">Archived</option>
          <option value="all">All Meetings</option>
        </select>
        <select
          className="grow"
          aria-label="Filter by group"
          value={group}
          onChange={(e) => {
            setGroup(e.currentTarget.value);
          }}
        >
          <option value="">All groups</option>
          {[...new Set(items.flatMap((x) => x.groups))].sort().map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <input
          type="date"
          aria-label="Filter by date"
          className="grow"
          value={date}
          onChange={(e) => {
            setDate(e.currentTarget.value);
          }}
        />
      </div>
      {!!chosen.length && (
        <div className="row">
          <span>{chosen.length} selected</span>
          <button
            onClick={() => {
              bulk("archive");
            }}
          >
            Archive
          </button>
          <button
            onClick={() => {
              bulk("restore");
            }}
          >
            Restore
          </button>
          <button
            className="danger"
            onClick={() => {
              bulk("delete");
            }}
          >
            Delete
          </button>
        </div>
      )}
      {!visible.length && (
        <p className="muted">
          {items.length
            ? "No matching Meetings."
            : "Your transcript and captures will appear here."}
        </p>
      )}
      {visible.slice(0, limit).map((item) => (
        <div className="row history-row" key={item.id}>
          {item.ended && (
            <input
              type="checkbox"
              aria-label={"Select " + item.title}
              checked={selected.includes(item.id)}
              onChange={(e) => {
                setSelected(
                  e.currentTarget.checked
                    ? [...selected, item.id]
                    : selected.filter((id) => id !== item.id),
                );
              }}
            />
          )}
          <button
            className="grow quiet"
            onClick={() => {
              open(item.id, results?.get(item.id)?.seq);
            }}
          >
            {item.title}
            <small>
              {[
                new Date(item.started).toLocaleString(),
                item.revision
                  ? "Kol"
                  : item.ended && item.destination === "kol"
                    ? "Recovery draft"
                    : "",
                ...item.groups,
                item.archived ? "Archived" : "",
                !item.ended ? "Live" : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
            {query && (
              <small>{results?.get(item.id)?.text.slice(0, 140)}</small>
            )}
          </button>
        </div>
      ))}
      {limit < visible.length && (
        <button
          onClick={() => {
            setLimit(limit + 30);
          }}
        >
          Show more
        </button>
      )}
      <small>Saved on this device until deleted. {usage}</small>
    </section>
  );
}
