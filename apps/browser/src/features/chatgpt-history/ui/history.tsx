import { useEffect, useMemo, useState } from "react";
import { Select } from "../../../ui/select";
import { Checkbox } from "../../../ui/checkbox";
import * as port from "../adapters/library";
import { index, search, type Entry } from "../domain/library";
import {
  Pin,
  PinOff,
  FolderInput,
  ArrowUpRight,
  Trash2,
  Search,
  FolderOpen,
} from "lucide-react";

type Data = Awaited<ReturnType<typeof port.state>>;
function useData(edit: boolean) {
  const [data, setData] = useState<Data>();
  const [error, setError] = useState("");
  const fail = (e: unknown) => {
    setError(
      e instanceof Error ? e.message : "Could not access ChatGPT History.",
    );
  };
  useEffect(() => {
    let seq = 0;
    const refresh = () => {
      const current = ++seq;
      void port.state(edit).then((next) => {
        if (seq === current) setData(next);
      }, fail);
    };
    const stop = port.watch(data?.id ?? "", refresh);
    refresh();
    return () => {
      seq++;
      stop();
    };
  }, [data?.id, edit]);
  function run(task: Promise<unknown>) {
    setError("");
    void task.catch(fail);
  }
  return { data, run, error };
}
type Run = (task: Promise<unknown>) => void;
function Enable({ data, run }: { data: Data; run: Run }) {
  return (
    <>
      <label className="check">
        <Checkbox
          checked={data.enabled}
          onCheckedChange={(on) => {
            run(port.toggle(data.id, on === true));
          }}
        />
        Collect ChatGPT links
      </label>
      {data.enabled && !data.granted && (
        <button
          onClick={() => {
            run(port.toggle(data.id, true));
          }}
        >
          Allow ChatGPT access
        </button>
      )}
    </>
  );
}
export function HistorySettings() {
  const { data, error, run } = useData(true);
  const [status, setStatus] = useState("");
  const projects = data?.items.filter((e) => e.id.startsWith("p:")).length ?? 0;
  return (
    <section>
      <h3 id="chat-history" tabIndex={-1}>
        ChatGPT History
      </h3>
      <p>
        Save titles and links as they appear on ChatGPT, including projects.
        Stored on this device for this Mods profile. Message bodies and
        incognito tabs stay out.
      </p>
      {data && (
        <>
          <Enable data={data} run={run} />
          <p>
            {data.items.length - projects} chats · {projects} projects · Site
            access {data.granted ? "allowed" : "off"}
          </p>
          <p>
            Search the active profile in the command palette with <kbd>gpt</kbd>{" "}
            followed by a space and a title.
          </p>
          <p>
            <button
              onClick={() => {
                run(port.library());
              }}
            >
              Open library
            </button>{" "}
            <button
              onClick={() => {
                run(port.library(data.windowId));
              }}
            >
              Open sidebar
            </button>
          </p>
          <h3>Import and backup</h3>
          <p>
            Chrome history import reads previously visited ChatGPT titles and
            links once. Backups include folder names and previous titles.
            Restoring adds missing items.
          </p>
          <button
            onClick={() => {
              run(
                port.importChrome(data.id).then((count) => {
                  setStatus(String(count) + " matching links found.");
                }),
              );
            }}
          >
            Import from Chrome history
          </button>{" "}
          <button
            onClick={() => {
              port.backup(data.items);
            }}
          >
            Export JSON
          </button>
          <p>
            <label>
              Restore backup{" "}
              <input
                type="file"
                accept=".json"
                onChange={(e) => {
                  const input = e.currentTarget,
                    file = input.files?.[0];
                  if (file)
                    run(
                      port.restore(data.id, file).then(() => {
                        setStatus("Backup merged.");
                      }),
                    );
                  input.value = "";
                }}
              />
            </label>
          </p>
          <button
            onClick={() => {
              if (
                window.confirm(
                  "Pause collection and permanently erase this profile’s local ChatGPT History, folders and pins?",
                )
              )
                run(port.clear(data.id));
            }}
          >
            Clear history and pause
          </button>
        </>
      )}
      <p role="status">{error || status}</p>
    </section>
  );
}
export function HistoryPage() {
  const { data, run, error } = useData(false);
  const [tabs, setTabs] = useState(new Map());
  useEffect(() => {
    const refresh = () => {
      run(port.openTabs().then(setTabs));
    };
    refresh();
    return port.watchTabs(refresh);
  }, []);
  return (
    <main className="library">
      <header>
        <h1>ChatGPT History</h1>
        {location.search === "?panel" && (
          <button
            title="Open full library"
            aria-label="Open full library"
            onClick={() => {
              run(port.library());
            }}
          >
            <ArrowUpRight size={17} />
          </button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {data && <Library key={data.id} data={data} run={run} tabs={tabs} />}
    </main>
  );
}
function Library({
  data,
  run,
  tabs,
}: {
  data: Data;
  run: Run;
  tabs: Map<string, unknown>;
}) {
  const [query, setQuery] = useState(""),
    [group, setGroup] = useState("all"),
    [folder, setFolder] = useState("all"),
    [project, setProject] = useState("all"),
    [date, setDate] = useState(""),
    [related, setRelated] = useState(false),
    [selected, setSelected] = useState(0),
    [limit, setLimit] = useState(50);
  const rows = useMemo(() => index(data.items), [data.items]);
  const projects = useMemo(
    () =>
      data.items
        .filter((e) => e.id.startsWith("p:"))
        .sort((a, b) => a.title.localeCompare(b.title)),
    [data.items],
  );
  const folders = useMemo(
    () =>
      Array.from(
        new Set(data.items.map((e) => e.folder).filter(Boolean)),
      ).sort(),
    [data.items],
  );
  const filtered = useMemo(() => {
    const since = date ? new Date(date + "T00:00").getTime() : 0;
    return search(
      rows.filter(
        ({ item: e }) =>
          (group === "all" ||
            (group === "pins" && e.pin) ||
            (group === "projects" && e.id.startsWith("p:")) ||
            (group === "chats" && e.id.startsWith("c:")) ||
            (group === "open" && tabs.has(e.id)) ||
            (group === "recent" && e.opened > Date.now() - 604800000)) &&
          (project === "all" ||
            (e.id.startsWith("c:") &&
              (project === "none" ? !e.project : e.project === project))) &&
          (folder === "all" || folder === "f:" + e.folder) &&
          (!since || e.opened >= since),
      ),
      query,
      related,
    );
  }, [query, group, project, folder, date, related, rows, tabs]);
  useEffect(() => {
    setSelected(0);
    setLimit(50);
  }, [query, group, project, folder, date, related]);
  function changeFolder(item?: Entry) {
    const name = window
      .prompt(
        item
          ? "Folder name • Leave blank to remove from folder"
          : "Rename folder • Leave blank to ungroup all items",
        item?.folder ?? folder.slice(2),
      )
      ?.trim()
      .slice(0, 60);
    if (name === undefined) return;
    run(
      port.modify(
        data.id,
        item ? [item] : data.items.filter((e) => "f:" + e.folder === folder),
        { folder: name },
      ),
    );
    if (folder !== "all") setFolder("all");
  }
  return (
    <>
      <div className="find">
        <Search size={17} />
        <input
          autoFocus
          type="search"
          aria-label="Search ChatGPT History"
          placeholder="Search titles, projects and folders"
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            const key = e.key.toLowerCase(),
              move =
                key === "arrowdown" || (e.ctrlKey && key === "n")
                  ? 1
                  : key === "arrowup" || (e.ctrlKey && key === "p")
                    ? -1
                    : 0;
            if (move && filtered.length) {
              e.preventDefault();
              const next = Math.max(
                0,
                Math.min(filtered.length - 1, selected + move),
              );
              setSelected(next);
              setLimit(Math.max(limit, next + 1));
              requestAnimationFrame(() =>
                document
                  .getElementById("hit-" + String(next))
                  ?.scrollIntoView({ block: "nearest" }),
              );
            } else if (key === "enter" && filtered[selected]) {
              e.preventDefault();
              run(port.open(filtered[selected].item));
            }
          }}
        />
      </div>
      <nav>
        {[
          ["all", "All"],
          ["pins", "Pinned"],
          ["chats", "Chats"],
          ["projects", "Projects"],
          ["open", "Open"],
          ["recent", "Last 7 days"],
        ].map(([key, label]) => (
          <button
            key={key}
            aria-pressed={group === key}
            onClick={() => {
              setGroup(key ?? "all");
              if (key === "projects") setProject("all");
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="filters">
        <Select
          aria-label="Project"
          value={project}
          options={[
            ["all", "All projects"],
            ["none", "No project"],
            ...projects.map((e) => [e.id, e.title] as const),
          ]}
          onValueChange={(value) => {
            setProject(value);
            if (group === "projects") setGroup("chats");
          }}
        />
        <Select
          aria-label="Local folder"
          value={folder}
          options={[
            ["all", "All folders"],
            ["f:", "Unfiled"],
            ...folders.map((name) => ["f:" + name, name] as const),
          ]}
          onValueChange={setFolder}
        />
        {folder.startsWith("f:") && folder.length > 2 && (
          <button
            onClick={() => {
              changeFolder();
            }}
          >
            Rename folder
          </button>
        )}
      </div>
      <details>
        <summary>Search options</summary>
        <label className="check">
          <Checkbox
            checked={related}
            onCheckedChange={(v) => {
              setRelated(v === true);
            }}
          />
          Include related words
        </label>
        <p>
          Uses words that often appear together in your titles and a small
          offline synonym list, such as trip and vacation. Use quotes for an
          exact phrase.
        </p>
        <label>
          Opened since{" "}
          <input
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.currentTarget.value);
            }}
          />
        </label>
      </details>
      <footer>
        <span role="status">{filtered.length} results</span>
        <Enable data={data} run={run} />
      </footer>
      {!filtered.length && (
        <p>
          {data.items.length
            ? "Try fewer words or clear a filter."
            : "Enable collection and browse ChatGPT, or import Chrome history in ChatGPT History settings."}
        </p>
      )}
      {filtered.slice(0, limit).map(({ item: e, project: p }, i) => {
        const isProject = e.id.startsWith("p:");
        const meta = [
          isProject
            ? "Project"
            : (p?.title ?? (e.project ? "Project chat" : "Chat")),
          e.folder,
          tabs.has(e.id) ? "Open" : "",
          e.opened ? new Date(e.opened).toLocaleDateString() : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <article
            key={e.id}
            id={"hit-" + String(i)}
            data-selected={selected === i}
          >
            <button
              className="link"
              onClick={() => {
                run(port.open(e));
              }}
            >
              <strong>{e.title}</strong>
              <small>{meta}</small>
            </button>
            <button
              title={e.pin ? "Unpin" : "Pin"}
              aria-label={e.pin ? "Unpin" : "Pin"}
              aria-pressed={e.pin}
              onClick={() => {
                run(port.modify(data.id, [e], { pin: !e.pin }));
              }}
            >
              {e.pin ? <PinOff size={16} /> : <Pin size={16} />}
            </button>
            <button
              title="Move to folder"
              aria-label="Move to folder"
              onClick={() => {
                changeFolder(e);
              }}
            >
              <FolderInput size={16} />
            </button>
            {isProject && (
              <button
                title="Browse project chats"
                aria-label="Browse project chats"
                onClick={() => {
                  setProject(e.id);
                  setGroup("chats");
                  setQuery("");
                  setFolder("all");
                  setDate("");
                }}
              >
                <FolderOpen size={16} />
              </button>
            )}
            <details>
              <summary>Details</summary>
              <p>
                {e.aliases.length
                  ? "Previous titles • " + e.aliases.join(" / ")
                  : ""}
              </p>
              <p>
                {e.visits} visits · First seen{" "}
                {new Date(e.first).toLocaleDateString()} · Last seen{" "}
                {new Date(e.seen).toLocaleString()}
              </p>
              <button
                onClick={() => {
                  if (
                    window.confirm(
                      "Forget this link locally? Only its ID will remain to prevent automatic re-import.",
                    )
                  )
                    run(port.modify(data.id, [e], { hidden: true }));
                }}
              >
                <Trash2 size={14} /> Forget
              </button>
            </details>
          </article>
        );
      })}
      {limit < filtered.length && (
        <button
          onClick={() => {
            setLimit(limit + 50);
          }}
        >
          Show more
        </button>
      )}
    </>
  );
}
