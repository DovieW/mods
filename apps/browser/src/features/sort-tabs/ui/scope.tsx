import { windowLabels } from "./window-labels";
import { useState } from "react";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import { Checkbox } from "../../../ui/checkbox";
import { needsContext, sanitize } from "../domain/classify";
import {
  inputs,
  type Scope,
  type Settings,
  type Row,
  type Plan,
  eligible,
} from "../domain/layout";
import { regex } from "../adapters/search";
export type Task = (signal: AbortSignal) => Promise<void>;
export function ScopeEditor({
  scope,
  rows,
  current,
  s,
  plan,
  set,
  update,
  change,
  start,
  status,
}: {
  scope: Scope;
  rows: Row[];
  current: number;
  s: Settings;
  plan: Plan | undefined;
  set: (v: Plan) => void;
  update: (v: Scope) => void;
  change: (p: Partial<Settings>) => void;
  start: (task: Task) => void;
  status: (v: string) => void;
}) {
  const [mode, modeSet] = useState("text");
  const [query, write] = useState("");
  const [found, show] = useState<number[]>();
  const [page, jump] = useState(0);
  const skip = new Set(scope.excluded);
  const {
    windows,
    number,
    name: names,
    hints,
  } = windowLabels(rows, current, s.names ? scope.names : undefined);
  const candidates = rows.filter(
    (t) => !t.pinned && sanitize(t) && (s.all || s.pooled || t.win === current),
  );
  const filter = (t: Row) =>
    [t.title, t.url, t.group, scope.notes[t.id], scope.names[t.win]].join(" ");
  const weak = (t: Row) =>
    needsContext({ ...t, note: scope.notes[t.id] ?? "" });
  const matched = candidates.filter((t) =>
    mode === "text"
      ? filter(t).toLowerCase().includes(query.trim().toLowerCase())
      : mode === "missing"
        ? needsContext(t)
        : mode === "skip"
          ? skip.has(t.id)
          : found?.includes(t.id),
  );
  const offset =
    Math.min(page, Math.max(0, Math.ceil(matched.length / 20) - 1)) * 20;
  function omit(tabs: Row[], remove: boolean) {
    const excluded = new Set(skip);
    for (const t of tabs)
      if (remove) excluded.add(t.id);
      else excluded.delete(t.id);
    update({ ...scope, excluded: [...excluded] });
  }
  function checkbox(tabs: Row[], label: string) {
    const n = tabs.filter((t) => skip.has(t.id)).length;
    return (
      <label className="check">
        <Checkbox
          checked={n === tabs.length ? true : n ? "indeterminate" : false}
          onCheckedChange={() => {
            omit(tabs, n !== tabs.length);
          }}
        />
        Exclude {label} · {n}/{tabs.length}
      </label>
    );
  }
  return (
    <fieldset>
      <legend>Context and exclusions</legend>
      <label>
        Instructions for this run
        <textarea
          rows={2}
          maxLength={2000}
          placeholder="Keep tutorials together. Separate research from shopping."
          value={scope.context}
          onChange={(e) => {
            update({ ...scope, context: e.currentTarget.value });
          }}
        />
      </label>
      {(
        [
          ["groupHints", "Use group membership and names"],
          ["windowHints", "Use window membership"],
          ["names", "Send my window labels to the sorting AI"],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="check">
          <Checkbox
            checked={s[key]}
            onCheckedChange={(v) => {
              change({ [key]: v === true });
            }}
          />
          {label}
        </label>
      ))}
      <p>
        Context and exclusions last while this view is open. Changes to context
        take effect on the next preview. Exclusions take effect immediately.
      </p>
      <p className="muted">
        Chrome keeps its window names private. Pinned sites shown here stay
        local.{" "}
        {s.names &&
          "Enter a label like Work to give the AI context for this window’s tabs. This won’t rename the window or force tabs into it."}
      </p>
      {s.existing === "exclude" && (
        <p>
          Groups are excluded by default. Include individual groups for analysis
          only. Their tabs stay grouped and in place. Window and tab exclusions
          still apply.
        </p>
      )}
      {windows.map((w) => {
        const list = candidates.filter((t) => t.win === w);
        if (!list.length) return null;
        return (
          <div key={w} className="sort-window">
            {checkbox(list, names(w))}
            {hints.get(w) && <small className="muted">{hints.get(w)}</small>}
            {s.names && (
              <Input
                aria-label={number(w) + " AI label"}
                maxLength={100}
                placeholder="Optional AI label, e.g. Work"
                value={scope.names[w] ?? ""}
                onChange={(e) => {
                  update({
                    ...scope,
                    names: { ...scope.names, [w]: e.currentTarget.value },
                  });
                }}
              />
            )}
            {[...new Set(list.filter((t) => t.gid >= 0).map((t) => t.gid))].map(
              (g) => {
                const group = list.filter((t) => t.gid === g);
                const label = group[0]?.group || "Untitled group " + String(g);
                const included = scope.includedGroups.includes(g);
                const locked = rows.some(
                  (t) =>
                    t.gid === g &&
                    (t.pending || t.pinned || t.split >= 0 || !sanitize(t)),
                );
                return (
                  <div key={g}>
                    {s.existing === "exclude" ? (
                      <label className="check">
                        <Checkbox
                          checked={included}
                          disabled={locked}
                          onCheckedChange={(checked) => {
                            update({
                              ...scope,
                              includedGroups:
                                checked === true
                                  ? [...scope.includedGroups, g]
                                  : scope.includedGroups.filter(
                                      (id) => id !== g,
                                    ),
                            });
                          }}
                        />
                        Include {label} · {group.length}
                        {locked ? " (unavailable)" : ""}
                      </label>
                    ) : (
                      checkbox(group, label)
                    )}
                  </div>
                );
              },
            )}
          </div>
        );
      })}
      <details>
        <summary>
          Find and exclude tabs · {candidates.filter(weak).length} need context
          · {skip.size} excluded
        </summary>
        <div className="row">
          <Select
            aria-label="Match tabs by"
            value={mode}
            options={[
              ["text", "Simple search"],
              ["regex", "Regex"],
              ["prompt", "Natural language"],
              ["missing", "Needs context"],
              ["skip", "Excluded tabs"],
            ]}
            onValueChange={(v) => {
              modeSet(v);
              write("");
              show(undefined);
              jump(0);
            }}
          />
          {!["missing", "skip"].includes(mode) && (
            <Input
              aria-label="Find tabs"
              value={query}
              maxLength={500}
              placeholder={
                mode === "prompt"
                  ? "Tabs about travel plans"
                  : "Title, URL, note or group"
              }
              onChange={(e) => {
                write(e.currentTarget.value);
                show(undefined);
                jump(0);
              }}
            />
          )}
          {(mode === "prompt" || mode === "regex") && (
            <button
              disabled={!query.trim()}
              onClick={() => {
                start(async (signal) => {
                  const ids =
                    mode === "regex"
                      ? await regex(
                          query,
                          candidates.map((t) => [t.id, filter(t)]),
                        )
                      : await (
                          await import("../adapters/run")
                        ).findMatches(
                          inputs(rows, current, s, scope),
                          s,
                          query,
                          signal,
                          status,
                        );
                  signal.throwIfAborted();
                  show(ids);
                  jump(0);
                  status(
                    String(ids.length) + " matches. Review before excluding.",
                  );
                });
              }}
            >
              {mode === "prompt" ? "Find with OpenAI" : "Run regex"}
            </button>
          )}
        </div>
        {mode === "prompt" && (
          <p>
            Billable Decisions pass on included tab metadata and this filter.
            Review matches before excluding them from sorting.
          </p>
        )}
        <div className="row">
          <strong>{matched.length} matches</strong>
          <button
            disabled={!matched.length}
            onClick={() => {
              omit(matched, true);
            }}
          >
            Exclude matches
          </button>
          <button
            disabled={!matched.some((t) => skip.has(t.id))}
            onClick={() => {
              omit(matched, false);
            }}
          >
            Restore matches
          </button>
          {plan && (
            <Select
              aria-label="Assign matches"
              value=""
              placeholder="Assign matches…"
              options={[
                ...plan.topics.map((t, i) => [String(i), t.name] as const),
                ["-1", "Unmatched"],
              ]}
              onValueChange={(v) => {
                const assignments = { ...plan.assignments };
                for (const t of matched)
                  if (eligible(t, plan)) assignments[t.id] = Number(v);
                set({ ...plan, assignments });
              }}
            />
          )}
          {matched.length > 20 && (
            <>
              <button
                disabled={!offset}
                onClick={() => {
                  jump(offset / 20 - 1);
                }}
              >
                Previous
              </button>
              {offset + 1}–{Math.min(offset + 20, matched.length)}
              <button
                disabled={offset + 20 >= matched.length}
                onClick={() => {
                  jump(offset / 20 + 1);
                }}
              >
                Next
              </button>
            </>
          )}
        </div>
        {matched.slice(offset, offset + 20).map((t) => (
          <div key={t.id} className="sort-match">
            {checkbox([t], t.title || new URL(t.url).hostname)}
            <p>
              {names(t.win)} · {sanitize(t)?.url}{" "}
              {weak(t) ? " · Needs context" : ""}{" "}
              {plan && eligible(t, plan)
                ? " · " +
                  (plan.topics[plan.assignments[t.id] ?? -1]?.name ??
                    "Unmatched")
                : ""}
            </p>
            <Input
              aria-label={"Note for " + (t.title || new URL(t.url).hostname)}
              maxLength={180}
              placeholder="Add context for this tab"
              value={scope.notes[t.id] ?? ""}
              onChange={(e) => {
                update({
                  ...scope,
                  notes: { ...scope.notes, [t.id]: e.currentTarget.value },
                });
              }}
            />
          </div>
        ))}
      </details>
    </fieldset>
  );
}
