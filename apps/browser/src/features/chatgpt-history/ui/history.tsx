import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  FolderInput,
  Layers,
  Pin,
  PinOff,
  Search,
  Settings,
  X,
  History,
  PanelsTopLeft,
  AppWindow,
} from "lucide-react";
import { ModIcon } from "../../../ui/mod-icon";
import { Input } from "../../../ui/input";
import * as port from "../adapters/library";
import { panel, scrollPosition, remember } from "../adapters/page";
import { index, type Entry } from "../domain/library";
import {
  filters,
  orders,
  nameOf,
  filterRows,
  disposition,
  fresh,
  type View,
} from "../domain/views";
import { sites, siteOf } from "../domain/providers";
import { useData, type Data, type Tabs, type Run } from "./data";
import { Editor, type Editing } from "./editor";
import { HistoryItem, type Action } from "./item";
import { Filters, Pickers, SavedSearches } from "./filters";
import { Guide } from "./settings";
export { HistorySettings } from "./settings";

function initialView(): View {
  const group = new URLSearchParams(location.search).get("show");
  if (group === "search") return { ...fresh, site: "chatgpt" };
  if (group && Object.hasOwn(filters, group))
    return {
      ...fresh,
      group: group as View["group"],
      sort: group === "closed" ? "closed" : "opened",
    };
  return fresh;
}
export function HistoryPage() {
  const { data, run, error, tabs, visible } = useData(false);
  return (
    <main className="library">
      {error && <p role="alert">{error}</p>}
      {data ? (
        <Library
          key={data.id}
          data={data}
          run={run}
          tabs={tabs}
          visible={visible}
        />
      ) : (
        !error && <p role="status">Opening AI Chat History…</p>
      )}
    </main>
  );
}

function Library({
  data,
  run,
  tabs,
  visible,
}: {
  data: Data;
  run: Run;
  tabs: Tabs;
  visible: boolean;
}) {
  const [view, setView] = useState(initialView);
  const [selected, select] = useState(0);
  const [checked, setChecked] = useState(new Set<string>());
  const [drag, setDrag] = useState<Entry>();
  const [editing, setEditing] = useState<Editing>();
  const [guide, setGuide] = useState(
    !data.items.length && !data.config.sites.length,
  );
  const anchor = useRef("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const regular = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState(0);
  const defaultView = Object.keys(fresh).every(
    (k) => view[k as keyof View] === fresh[k as keyof View],
  );
  const rows = useMemo(() => index(data.items), [data.items]);
  const { folders, projects, accounts } = useMemo(() => {
    const bySite = data.items.filter(
      (e) => !view.site || siteOf(e.id) === view.site,
    );
    return {
      folders: [
        ...new Set(data.items.map((e) => e.folder).filter(Boolean)),
      ].sort(),
      projects: bySite
        .filter((e) => e.id.startsWith("p:"))
        .map((e) => [e.id, nameOf(e)] as const)
        .sort((a, b) => a[1].localeCompare(b[1])),
      accounts: [
        ...new Set(bySite.flatMap((e) => (e.account ? [e.account] : []))),
      ].sort(),
    };
  }, [data.items, view.site]);
  const { pinned, ordinary } = useMemo(
    () => filterRows(rows, view, tabs, data.windowId, Date.now()),
    [rows, view, tabs, data.windowId],
  );
  const hits = useMemo(() => [...pinned, ...ordinary], [pinned, ordinary]);
  const marked = useMemo(
    () =>
      checked.size
        ? hits.filter((r) => checked.has(r.item.id)).map((r) => r.item)
        : [],
    [checked, hits],
  );
  const current = Math.max(0, Math.min(hits.length - 1, selected));
  const allPinned = marked.every((e) => e.pin);
  const archive = view.group === "archived";
  const rowHeight = 66;
  const count = 70;
  const first = Math.min(Math.max(0, ordinary.length - count), start);
  function scroll(element: HTMLDivElement) {
    const y = element.scrollTop;
    setStart(
      Math.max(
        0,
        Math.floor((y - (regular.current?.offsetTop ?? 0)) / rowHeight) - 12,
      ),
    );
  }
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !visible || !data.config.remember || !defaultView) return;
    el.scrollTop = scrollPosition(data.id);
    scroll(el);
  }, [data.id, defaultView, visible, data.config.remember]);
  useEffect(() => {
    const el = list.current;
    if (!el || !visible || !defaultView || !data.config.remember) return;
    let y = el.scrollTop;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      clearTimeout(timer);
      remember(data.id, y);
    };
    const capture = () => {
      y = el.scrollTop;
      clearTimeout(timer);
      timer = setTimeout(save, 180);
    };
    el.addEventListener("scroll", capture);
    window.addEventListener("pagehide", save);
    return () => {
      save();
      el.removeEventListener("scroll", capture);
      window.removeEventListener("pagehide", save);
    };
  }, [defaultView, data.id, visible, data.config.remember]);
  useEffect(() => {
    if (visible && panel && !editing)
      input.current?.focus({ preventScroll: true });
  }, [visible]);
  function change(patch: Partial<View>) {
    setView((v) => ({ ...v, ...patch }));
    select(0);
    setStart(0);
    setChecked(new Set());
    anchor.current = "";
    if (list.current) list.current.scrollTop = 0;
  }
  function check(i: number, extend: boolean) {
    const e = hits[i]?.item;
    if (!e) return;
    const next = new Set(checked);
    const from = extend
      ? hits.findIndex((r) => r.item.id === anchor.current)
      : -1;
    if (from >= 0) {
      for (const hit of hits.slice(Math.min(i, from), Math.max(i, from) + 1))
        next.add(hit.item.id);
    } else {
      if (next.has(e.id)) next.delete(e.id);
      else next.add(e.id);
      anchor.current = e.id;
    }
    select(i);
    setChecked(next);
  }
  function move(i: number) {
    const n = Math.max(0, Math.min(hits.length - 1, i));
    select(n);
    if (
      n >= pinned.length &&
      (n - pinned.length < first || n - pinned.length >= first + count)
    )
      setStart(Math.max(0, n - pinned.length - 10));
    requestAnimationFrame(() => {
      document
        .getElementById("hit-" + String(n))
        ?.scrollIntoView({ block: "nearest" });
    });
  }
  function keys(e: KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing || editing || e.defaultPrevented) return;
    const k = e.key.toLowerCase();
    const searching = e.target === input.current;
    if (k === "/" && !searching) {
      e.preventDefault();
      input.current?.focus();
      return;
    }
    if (k === "escape") {
      if (checked.size) setChecked(new Set());
      else if (!defaultView) change(fresh);
      else return;
      e.preventDefault();
      return;
    }
    if (
      !searching &&
      !(e.target instanceof Element && e.target.closest("article"))
    )
      return;
    const step =
      k === "arrowdown" || (e.ctrlKey && k === "n")
        ? 1
        : k === "arrowup" || (e.ctrlKey && k === "p")
          ? -1
          : k === "pagedown"
            ? 8
            : k === "pageup"
              ? -8
              : 0;
    if (step && hits.length) {
      e.preventDefault();
      move(current + step);
      if (!searching) input.current?.focus();
    } else if (k === " " && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      check(current, e.shiftKey);
    } else if (k === "enter" && searching) {
      e.preventDefault();
      const row = hits[current];
      if (marked.length)
        run(
          port.openMany(marked, e.shiftKey && !e.ctrlKey ? "window" : "tabs"),
        );
      else if (row) run(port.open(row.item, disposition(e)));
    }
  }
  const action: Action = (kind, item) => {
    if (kind === "browse") {
      change({ ...fresh, project: item.id, group: "chats" });
      return;
    }
    if (kind === "next" || kind === "previous") {
      const pos = pinned.findIndex((r) => r.item.id === item.id);
      if (kind === "previous" && pos > 0)
        run(port.reorder(data.id, item, pinned[pos - 1]?.item));
      if (kind === "next" && pos >= 0 && pos < pinned.length - 1)
        run(port.reorder(data.id, item, pinned[pos + 2]?.item));
      return;
    }
    setEditing({ kind, items: [item] });
  };
  const row = (
    hit: (typeof hits)[number],
    ordinal: number,
    compact: boolean,
  ) => {
    const item = hit.item;
    return (
      <HistoryItem
        key={item.id}
        entry={item}
        project={hit.project}
        ordinal={ordinal}
        selected={current === ordinal}
        checked={checked.has(item.id)}
        compact={compact}
        tabs={tabs.get(item.id) ?? []}
        windowId={data.windowId}
        profile={data.id}
        closed={view.sort === "closed"}
        onSelect={(extend) => {
          check(ordinal, extend);
        }}
        onAction={action}
        run={run}
        onStart={() => {
          setDrag(item);
        }}
        onEnd={() => {
          setDrag(undefined);
        }}
        onDropBefore={() => {
          if (drag && drag.id !== item.id)
            run(port.reorder(data.id, drag, item));
          setDrag(undefined);
        }}
      />
    );
  };
  const quick: View["group"][] = ["all", "pins", "chats", "projects", "open"];
  const active = [
    view.site ? sites[view.site].label : "",
    view.account,
    quick.includes(view.group) ? "" : filters[view.group],
    view.sort === "opened" ? "" : orders[view.sort],
    view.date,
    view.related ? "Related" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <header>
        <h1>
          <ModIcon name="chatgpt-history" size={20} /> AI Chat History
        </h1>
        <SavedSearches data={data} view={view} change={change} run={run} />
        <button
          aria-label="Collection guide"
          title="Collection guide"
          className="history-icon"
          aria-pressed={guide}
          onClick={() => {
            setGuide(!guide);
          }}
        >
          <History size={16} />
        </button>
        {panel && (
          <button
            title="Open full library"
            aria-label="Open full library"
            className="history-icon"
            onClick={() => {
              run(port.library());
            }}
          >
            <ArrowUpRight size={17} />
          </button>
        )}
        <button
          className="history-icon"
          aria-label="AI Chat History settings"
          title="AI Chat History settings"
          onClick={() => {
            run(port.settings());
          }}
        >
          <Settings size={16} />
        </button>
      </header>
      <section className="history-body" onKeyDown={keys}>
        <div className="history-top">
          <div className="history-find">
            <div className="history-query">
              <Search size={16} />
              <Input
                ref={input}
                autoFocus
                type="search"
                maxLength={300}
                aria-label="Search AI Chat History"
                placeholder="Search AI chats…"
                value={view.query}
                aria-controls="history-list"
                aria-activedescendant={
                  hits.length ? "hit-" + String(current) : undefined
                }
                onChange={(e) => {
                  change({ query: e.target.value });
                }}
              />
            </div>
            <Filters view={view} change={change} accounts={accounts} />
          </div>
          <nav className="history-pills" aria-label="Quick filters">
            {quick.map((group) => (
              <button
                key={group}
                aria-pressed={view.group === group}
                onClick={() => {
                  change(
                    group === "all"
                      ? { ...fresh, query: view.query }
                      : {
                          group,
                          ...(group === "projects" ? { project: "" } : {}),
                        },
                  );
                }}
              >
                {filters[group]}
              </button>
            ))}
          </nav>
          <Pickers
            view={view}
            change={change}
            folders={folders}
            projects={projects}
            rename={() => {
              setEditing({
                kind: "rename",
                items: data.items.filter(
                  (e) => "f:" + e.folder === view.folder,
                ),
              });
            }}
          />
          <div className="history-status">
            <span role="status">
              {hits.length} {hits.length === 1 ? "result" : "results"}
            </span>
            {active && (
              <button
                title={"Clear filters · " + active}
                onClick={() => {
                  change({ ...fresh, query: view.query });
                }}
              >
                <span>{active}</span>
                <X size={13} />
              </button>
            )}
            {data.config.sync && data.status?.error && (
              <button
                title={data.status.error}
                onClick={() => {
                  run(port.settings());
                }}
              >
                Check sync
              </button>
            )}
          </div>
          {!!marked.length && (
            <div className="history-bulk">
              <button
                title="Clear selection"
                aria-label="Clear selection"
                onClick={() => {
                  setChecked(new Set());
                }}
              >
                {marked.length}
                <X size={14} />
              </button>
              <button
                title="Open in new tabs"
                aria-label="Open in new tabs"
                onClick={() => {
                  run(port.openMany(marked, "tabs"));
                }}
              >
                <PanelsTopLeft size={16} />
              </button>
              <button
                title="Open in new window"
                aria-label="Open in new window"
                onClick={() => {
                  run(port.openMany(marked, "window"));
                }}
              >
                <AppWindow size={16} />
              </button>
              <button
                title="Open in tab group"
                aria-label="Open in tab group"
                onClick={() => {
                  setEditing({ kind: "group", items: marked });
                }}
              >
                <Layers size={16} />
              </button>
              <button
                title="File selection"
                aria-label="File selection"
                onClick={() => {
                  setEditing({ kind: "folder", items: marked });
                }}
              >
                <FolderInput size={16} />
              </button>
              <button
                title={allPinned ? "Unpin selection" : "Pin selection"}
                aria-label={allPinned ? "Unpin selection" : "Pin selection"}
                onClick={() => {
                  run(port.modify(data.id, marked, { pin: !allPinned }));
                }}
              >
                {allPinned ? <PinOff size={16} /> : <Pin size={16} />}
              </button>
              <button
                title={archive ? "Restore selection" : "Archive selection"}
                aria-label={archive ? "Restore selection" : "Archive selection"}
                onClick={() => {
                  run(port.modify(data.id, marked, { archived: !archive }));
                  setChecked(new Set());
                }}
              >
                {archive ? <ArchiveRestore size={16} /> : <Archive size={16} />}
              </button>
            </div>
          )}
          {drag && (
            <div className="history-drop">
              {["Pin", "Unfile", ...folders].map((f, i) => (
                <span
                  key={i}
                  onDragOver={(e) => {
                    e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    run(
                      port.modify(
                        data.id,
                        checked.has(drag.id) ? marked : [drag],
                        i === 0 ? { pin: true } : { folder: i === 1 ? "" : f },
                      ),
                    );
                    setDrag(undefined);
                  }}
                >
                  {f}
                </span>
              ))}
            </div>
          )}
        </div>
        <div
          id="history-list"
          ref={list}
          onScroll={(e) => {
            scroll(e.currentTarget);
          }}
          tabIndex={-1}
        >
          {guide && (
            <section className="history-intro">
              <header>
                <h2>Collect from your sites</h2>
                <button
                  aria-label="Hide guide"
                  className="history-icon"
                  onClick={() => {
                    setGuide(false);
                  }}
                >
                  <X size={15} />
                </button>
              </header>
              <Guide data={data} run={run} compact />
            </section>
          )}
          {pinned.length > 0 && (
            <div
              className="history-pins"
              aria-label="Pinned chats"
              onDragOver={(e) => {
                e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag) run(port.reorder(data.id, drag, undefined));
                setDrag(undefined);
              }}
            >
              {pinned.map((hit, i) => row(hit, i, true))}
            </div>
          )}
          <div
            ref={regular}
            style={{
              paddingTop: first * rowHeight,
              paddingBottom:
                Math.max(0, ordinary.length - first - count) * rowHeight,
            }}
          >
            {ordinary
              .slice(first, first + count)
              .map((hit, i) => row(hit, pinned.length + first + i, false))}
          </div>
          {!hits.length && !guide && (
            <div className="history-empty">
              {data.items.length ? (
                <>
                  <p>No matching chats or projects.</p>
                  <button
                    onClick={() => {
                      change(fresh);
                    }}
                  >
                    Clear search and filters
                  </button>
                </>
              ) : (
                <>
                  <p>
                    Open a conversation or project page to start your library.
                  </p>
                  <button
                    onClick={() => {
                      setGuide(true);
                    }}
                  >
                    Choose sites
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </section>
      {editing && (
        <Editor
          editing={editing}
          run={run}
          profile={data.id}
          folders={folders}
          dismiss={(folder) => {
            setEditing(undefined);
            if (folder !== undefined)
              change({ folder: folder ? "f:" + folder : "" });
          }}
        />
      )}
    </>
  );
}
