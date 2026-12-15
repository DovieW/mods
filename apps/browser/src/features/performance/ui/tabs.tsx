import { useMemo, useState } from "react";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import type { InventoryTab } from "../adapters/dashboard";

type Sort = "title" | "state" | "windowId" | "pinned" | "audible";
const columns: readonly (readonly [Sort, string])[] = [
  ["title", "Tab"],
  ["state", "State"],
  ["windowId", "Window"],
  ["pinned", "Pinned"],
  ["audible", "Audio"],
];
const PAGE_SIZE = 25;

export function Tabs({
  tabs,
  focus,
}: {
  tabs: InventoryTab[];
  focus: (id: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState<{ key: Sort; direction: number }>({
    key: "windowId",
    direction: 1,
  });
  const [page, setPage] = useState(0);
  const windowNumbers = useMemo(
    () =>
      new Map(
        [...new Set(tabs.map((tab) => tab.windowId))]
          .sort((a, b) => a - b)
          .map((id, index) => [id, index + 1]),
      ),
    [tabs],
  );
  function state(tab: InventoryTab) {
    return tab.discarded ? "Discarded" : tab.active ? "Active" : "Loaded";
  }
  const results = useMemo(() => {
    const term = query.trim().toLowerCase();
    return tabs
      .filter((tab) => {
        if (
          (filter === "pinned" && !tab.pinned) ||
          (filter === "audible" && !tab.audible) ||
          (filter === "loaded" && tab.discarded) ||
          (filter === "discarded" && !tab.discarded)
        )
          return false;
        return (
          !term || (tab.title + " " + tab.address).toLowerCase().includes(term)
        );
      })
      .sort((a, b) => {
        const key = sort.key;
        const delta =
          key === "title"
            ? a.title.localeCompare(b.title)
            : key === "state"
              ? state(a).localeCompare(state(b))
              : Number(a[key]) - Number(b[key]);
        return (
          sort.direction * delta || a.windowId - b.windowId || a.index - b.index
        );
      });
  }, [tabs, filter, query, sort]);
  const max = Math.max(0, Math.ceil(results.length / PAGE_SIZE) - 1);
  const cursor = Math.min(page, max);
  return (
    <section id="tabs" className="perf-section">
      <div className="perf-section-title">
        <div>
          <h2>Open tabs</h2>
          <p className="muted">
            Chrome tab states and flags, across regular windows.
          </p>
        </div>
        <a className="perf-button" href="options.html#Tab%20Discarder">
          Open Tab Discarder
        </a>
      </div>
      <div className="perf-actions">
        <Input
          type="search"
          aria-label="Filter open tabs"
          placeholder="Search titles or addresses…"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setPage(0);
          }}
        />
        <Select
          aria-label="Filter by tab state"
          value={filter}
          options={[
            ["all", "All tabs"],
            ["loaded", "Loaded"],
            ["discarded", "Discarded"],
            ["pinned", "Pinned"],
            ["audible", "Playing audio"],
          ]}
          onValueChange={(value) => {
            setFilter(value);
            setPage(0);
          }}
        />
      </div>
      <div className="perf-table-wrapper">
        <table className="perf-table">
          <thead>
            <tr>
              {columns.map(([key, label]) => (
                <th
                  scope="col"
                  key={key}
                  aria-sort={
                    key === sort.key
                      ? sort.direction === 1
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSort({
                        key,
                        direction: sort.key === key ? -sort.direction : 1,
                      });
                      setPage(0);
                    }}
                  >
                    {label}
                    {sort.key === key ? (
                      <span aria-hidden="true">
                        {" "}
                        {sort.direction === 1 ? "↑" : "↓"}
                      </span>
                    ) : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {results
              .slice(cursor * PAGE_SIZE, (cursor + 1) * PAGE_SIZE)
              .map((tab) => (
                <tr key={tab.id}>
                  <td>
                    <button
                      className="perf-tab-title"
                      title={tab.title}
                      onClick={() => {
                        focus(tab.id);
                      }}
                    >
                      {tab.title}
                    </button>
                    <small title={tab.address}>{tab.address}</small>
                  </td>
                  <td>{state(tab)}</td>
                  <td>{windowNumbers.get(tab.windowId)}</td>
                  <td>{tab.pinned ? "Yes" : "—"}</td>
                  <td>{tab.audible ? "Playing" : "—"}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <div className="perf-pager">
        <span className="muted">
          {results.length
            ? `${cursor * PAGE_SIZE + 1}–${Math.min((cursor + 1) * PAGE_SIZE, results.length)} of ${results.length} tabs`
            : "No matching tabs"}
        </span>
        <div className="perf-actions">
          <button
            disabled={cursor === 0}
            onClick={() => {
              setPage(cursor - 1);
            }}
          >
            Previous
          </button>
          <button
            disabled={cursor === max}
            onClick={() => {
              setPage(cursor + 1);
            }}
          >
            Next
          </button>
        </div>
      </div>
    </section>
  );
}
