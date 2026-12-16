import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import { searchPattern } from "../../sort-tabs/public-options";
import { escapeRegex, httpUrl } from "../../../core/rules/scope";
import { optionsHash, settings } from "../domain/settings-catalog";
import {
  filterRules,
  readIndex,
  readers,
  type Entry,
} from "../adapters/rule-index";
import { rulesMenu } from "../adapters/rule-menu";
import { manageAutomaticRule } from "../../dark-reader/public-options";

const size = 25;
const owners = Object.keys(readers);
const choices = [
  ["all", "All mods"],
  ...owners.map((name) => [name, name] as const),
] as const;
const actions: readonly (readonly [string, string])[] = [
  ...settings
    .filter((item) => item.control.startsWith("create-rule-"))
    .map((item) => [optionsHash(item.page, item.control), item.label] as const),
  [optionsHash("Dark mode", "dark-sites"), "Dark mode"],
  [optionsHash("Playback Speed", "playback-site-rules"), "Playback speed"],
  [optionsHash("Tab Discarder", "auto-discard"), "Automatic discard"],
];
export function RuleManager({
  control,
  site,
}: {
  control: string;
  site: string;
}) {
  const [index, setIndex] = useState<Awaited<ReturnType<typeof readIndex>>>();
  const [owner, setOwner] = useState(
    owners.find((name) => "filter-" + name === control) ?? "all",
  );
  const [selected, setAction] = useState("");
  const action =
    selected ||
    actions.find(([route]) =>
      route.startsWith(optionsHash(owner) + "%7C"),
    )?.[0] ||
    optionsHash("URL rules", "create-rule-redirect");
  const [mode, setMode] = useState("auto");
  const [matched, setMatched] = useState<Set<Entry>>();
  const [patternError, setPatternError] = useState("");
  const [query, setQuery] = useState(site);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [menu, setMenu] = useState(false);
  const [pending, setPending] = useState<Entry>();
  useEffect(() => {
    let active = true;
    void readIndex().then((value) => {
      if (active) setIndex(value);
    });
    void rulesMenu
      .enabled()
      .then((value) => {
        if (active) setMenu(value);
      })
      .catch(() => {
        if (active) setMessage("Could not check the right-click menu.");
      });
    return () => {
      active = false;
    };
  }, []);
  async function run(task?: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setPending(undefined);
    setMessage("");
    try {
      await task?.();
      setIndex(await readIndex());
      setMessage(task ? "Rules updated." : "Rules refreshed.");
    } catch (reason) {
      setMessage(
        reason instanceof Error ? reason.message : "Could not update rules.",
      );
    } finally {
      setBusy(false);
    }
  }
  const pattern = mode !== "auto" && query.trim() !== "";
  useEffect(() => {
    setMatched(undefined);
    setPatternError("");
    if (!index || !pattern) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const expression =
        mode === "wildcard"
          ? query.split("*").map(escapeRegex).join(".*")
          : query;
      void searchPattern(
        expression,
        index.rows.map(({ target }, i) => [i, target]),
      )
        .then((ids) => {
          if (active) {
            const selected = new Set(ids);
            setMatched(new Set(index.rows.filter((_, i) => selected.has(i))));
          }
        })
        .catch((error: unknown) => {
          if (active)
            setPatternError(
              error instanceof Error ? error.message : "Search failed.",
            );
        });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [index, query, pattern, mode]);
  const rows = filterRules(
    pattern ? Array.from(matched ?? []) : (index?.rows ?? []),
    owner === "all" ? "" : owner,
    pattern ? "" : query,
  );
  const current = Math.max(
    0,
    Math.min(page, Math.ceil(rows.length / size) - 1),
  );
  const start = current * size;
  function reset() {
    setPage(0);
    setPending(undefined);
  }
  return (
    <section className="rule-manager" aria-label="Saved rules">
      <div className="rule-toolbar">
        <h3>Saved rules</h3>
        <div className="settings-actions">
          <Select
            aria-label="New rule action"
            options={actions}
            value={action}
            onValueChange={setAction}
          />
          <a className="rule-create" href={action}>
            New rule
          </a>
        </div>
      </div>
      <div className="rule-filters">
        <label className="field">
          Filter rules
          <Input
            id={
              control === "this-site" ||
              owners.some((name) => "filter-" + name === control)
                ? control
                : "filter-rules"
            }
            type="search"
            placeholder={
              mode === "auto"
                ? "Search by site or action, or paste a URL"
                : mode === "wildcard"
                  ? "*.example.com"
                  : "Regular expression for site or URL"
            }
            value={query}
            onChange={(event) => {
              reset();
              setQuery(event.target.value);
            }}
          />
        </label>
        <label className="field">
          Match
          <Select
            aria-label="Match"
            value={mode}
            options={[
              ["auto", "Text or URL"],
              ["wildcard", "Wildcard"],
              ["regex", "Regex"],
            ]}
            onValueChange={(value) => {
              reset();
              setMode(value);
            }}
          />
        </label>
        <label className="field">
          Mod
          <Select
            aria-label="Filter by mod"
            options={choices}
            value={owner}
            onValueChange={(value) => {
              reset();
              setAction("");
              setOwner(value);
            }}
          />
        </label>
        <button disabled={busy} onClick={() => void run()}>
          Refresh
        </button>
      </div>
      {index?.failed.length ? (
        <p role="alert">
          Couldn’t load {index.failed.join(", ")}. Try Refresh.
        </p>
      ) : null}
      <div className="settings-actions">
        <strong role="status">
          {patternError
            ? patternError
            : pattern && !matched
              ? "Searching…"
              : !index
                ? "Loading rules…"
                : rows.length
                  ? `${start + 1}–${Math.min(start + size, rows.length)} of ${rows.length.toLocaleString()}`
                  : "No matching rules"}
        </strong>
        {rows.length > size && (
          <>
            <button
              disabled={!current}
              onClick={() => {
                setPending(undefined);
                setPage(current - 1);
              }}
            >
              Previous
            </button>
            <button
              disabled={start + size >= rows.length}
              onClick={() => {
                setPending(undefined);
                setPage(current + 1);
              }}
            >
              Next
            </button>
          </>
        )}
        {query || owner !== "all" || mode !== "auto" ? (
          <button
            onClick={() => {
              reset();
              setOwner("all");
              setMode("auto");
              setQuery("");
            }}
          >
            Clear filters
          </button>
        ) : null}
        <a href={optionsHash("Rules", "test-url")}>Test a URL</a>
      </div>
      {!pattern && httpUrl(query.trim()) && (
        <p className="muted">
          Matching scopes include disabled rules. Access, source page and tab
          conditions can affect what runs.
        </p>
      )}
      <label className="settings-actions">
        <Checkbox
          checked={menu}
          disabled={busy}
          onCheckedChange={(value) =>
            void run(async () => {
              await rulesMenu.set(value === true);
              setMenu(value === true);
            })
          }
        />
        Show “Rules for this site” in the right-click menu
      </label>
      {message && <p role="status">{message}</p>}
      <ul className="rule-rows">
        {rows.slice(start, start + size).map((row, i) => (
          <li key={start + i}>
            <div>
              <strong>{row.target}</strong>
              <small>{row.detail}</small>
            </div>
            <div>
              {row.action}
              <small>
                {row.owner}
                {row.enabled === false ? " · Disabled" : ""}
              </small>
            </div>
            <div className="settings-actions">
              {pending === row && row.remove ? (
                <>
                  <button disabled={busy} onClick={() => void run(row.remove)}>
                    Confirm removal
                  </button>
                  <button
                    onClick={() => {
                      setPending(undefined);
                    }}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  {row.automatic ? (
                    <>
                      {(["always", "never"] as const).map((action) => (
                        <button
                          key={action}
                          disabled={busy}
                          onClick={() =>
                            void run(() =>
                              manageAutomaticRule(row.target, action),
                            )
                          }
                        >
                          {action === "always" ? "Always" : "Never"}
                        </button>
                      ))}
                    </>
                  ) : (
                    <a
                      href={optionsHash(
                        row.owner,
                        row.id ? "edit-" + row.id : row.control,
                      )}
                    >
                      {row.id ? "Edit" : "Manage"}
                    </a>
                  )}
                  {row.id && (
                    <a href={optionsHash(row.owner, "copy-" + row.id)}>
                      Duplicate
                    </a>
                  )}
                  {row.up && (
                    <button
                      disabled={busy}
                      aria-label="Move page rule up"
                      onClick={() => void run(row.up)}
                    >
                      ↑
                    </button>
                  )}
                  {row.down && (
                    <button
                      disabled={busy}
                      aria-label="Move page rule down"
                      onClick={() => void run(row.down)}
                    >
                      ↓
                    </button>
                  )}
                  {row.toggle && (
                    <button
                      disabled={busy}
                      onClick={() => void run(row.toggle)}
                    >
                      {row.enabled ? "Disable" : "Enable"}
                    </button>
                  )}
                  {row.remove && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        setPending(row);
                      }}
                    >
                      {row.automatic ? "Forget" : "Remove"}
                    </button>
                  )}
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
