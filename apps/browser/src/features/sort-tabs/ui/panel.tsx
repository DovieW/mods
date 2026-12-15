import { useEffect, useState, useRef } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import { load, save, apply, undo, snapshot } from "../adapters/browser";
import { ScopeEditor, type Task } from "./scope";
import {
  emptyScope,
  destinations,
  inputs,
  type Plan,
  type Settings,
} from "../domain/layout";
import { Preview } from "./preview";
import type { Topic } from "../domain/classify";
import { CategoryEditor, validCategories } from "./categories";
const steps = ["Scope", "Categories", "Context", "Review"];
export function SortTabs() {
  const [step, go] = useState(0);
  const [draft, setDraft] = useState<Topic[]>([]);
  const ready = validCategories(draft);
  const nav = useRef<HTMLElement>(null);
  function jump(index: number) {
    go(index);
    nav.current?.scrollIntoView({ block: "nearest" });
    nav.current
      ?.querySelectorAll("button")
      [index]?.focus({ preventScroll: true });
  }

  const [data, setData] = useState<Awaited<ReturnType<typeof load>>>();
  const [plan, setPlan] = useState<Plan>();
  const [scope, setScope] = useState(emptyScope);
  const [request, ask] = useState("");
  const [previous, remember] = useState<Plan>();
  const [message, status] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [choice, choose] = useState("new");
  const controller = useRef<AbortController | null>(null);
  function fail(e: unknown) {
    status(
      controller.current?.signal.aborted
        ? "Cancelled"
        : e instanceof Error
          ? e.message
          : "Sort failed. Retry.",
    );
  }
  useEffect(() => {
    void load().then(setData).catch(fail);
    return () => controller.current?.abort();
  }, []);
  if (!data) return <p role="status">{message || "Reading open tabs…"}</p>;
  const { settings: s, entries, current, rows } = data;
  const count = inputs(rows, current, s, scope).length;
  const entry = entries.find((e) => String(e.time) === choice);
  function update(settings: Settings, list = entries) {
    setData({ settings, entries: list, current, rows });
    void save(settings, list).catch(fail);
  }
  function change(patch: Partial<Settings>) {
    const next = { ...s, ...patch };
    if (!next.all || !next.pooled) next.move = false;
    update(next);
    remember(undefined);
    if (
      plan &&
      (patch.prefix !== undefined ||
        patch.groups !== undefined ||
        patch.priority !== undefined)
    )
      setPlan({ ...plan, settings: next });
    else setPlan(undefined);
  }
  async function perform(task: () => Promise<void>) {
    setBusy(true);
    try {
      await task();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
      controller.current = null;
    }
  }
  function start(task: Task) {
    void perform(async () => {
      const abort = new AbortController();
      controller.current = abort;
      status("Working…");
      await task(abort.signal);
    });
  }
  function adjust(next: typeof scope) {
    setScope(next);
    if (next.includedGroups !== scope.includedGroups) {
      remember(undefined);
      setPlan(undefined);
      if (plan) status("Group exceptions changed. Preview the sort again.");
      return;
    }
    if (!plan) return;
    const updated = { ...plan, scope: next };
    if (next.excluded !== scope.excluded) {
      remember(undefined);
      updated.destinations = destinations(updated);
      if (
        scope.excluded.some(
          (id) =>
            !next.excluded.includes(id) && !Object.hasOwn(plan.assignments, id),
        )
      ) {
        setPlan(undefined);
        status("Restored tabs require a new preview.");
        return;
      }
    }
    setPlan(updated);
  }
  async function preview() {
    const abort = new AbortController();
    controller.current = abort;
    status("Discovering categories with Luna…");
    remember(undefined);
    const fresh = await snapshot();
    const items = inputs(fresh, current, s, scope);
    if (
      items.length > count ||
      (scope.includedGroups.length +
        scope.excluded.length +
        Object.keys(scope.notes).length +
        Object.keys(scope.names).length >
        0 &&
        JSON.stringify(fresh.map((t) => [t.id, t.win, t.url, t.gid])) !==
          JSON.stringify(rows.map((t) => [t.id, t.win, t.url, t.gid])))
    ) {
      setPlan(undefined);
      const same = new Set(
        fresh
          .filter((t) =>
            rows.some(
              (r) => r.id === t.id && r.url === t.url && r.win === t.win,
            ),
          )
          .map((t) => t.id),
      );
      setScope({
        ...scope,
        includedGroups: [],
        notes: Object.fromEntries(
          Object.entries(scope.notes).filter(([id]) => same.has(Number(id))),
        ),
      });
      setData({ settings: s, entries, current, rows: fresh });
      throw Error(
        "The open tabs changed. Review exclusions and notes again, check the updated count and preview again.",
      );
    }
    if (!items.length) throw Error("No eligible tabs in this scope.");
    const { run } = await import("../adapters/run");
    const result = await run(
      fresh,
      current,
      s,
      draft.map((t) => ({ ...t, name: t.name.trim() })),
      abort.signal,
      status,
      scope,
    );
    abort.signal.throwIfAborted();
    const history = {
      name: "",
      time: Date.now(),
      topics: result.topics,
      count: items.length,
    };
    let kept = 0;
    const list = [history, ...entries].filter((e) => e.name || ++kept <= 30);
    setPlan(result);
    jump(3);
    status("Preview ready. No tabs have moved.");
    setData({ settings: s, entries: list, current, rows: fresh });
    await save(s, list);
  }
  function store(replace: boolean) {
    const topics = step === 3 ? plan?.topics : draft;
    if (!topics?.length || !name.trim()) return;
    const item = {
      name: name.trim(),
      time: Date.now(),
      topics: topics.map((t) => ({ ...t, name: t.name.trim() })),
      count: step === 3 && plan ? count : (entry?.count ?? 0),
    };
    update(s, [item, ...entries.filter((e) => !replace || e !== entry)]);
    choose(String(item.time));
    setDraft(item.topics);
    setName(item.name);
    status("Saved category set on this device.");
  }
  return (
    <div id="sort-tabs">
      <nav className="sort-steps" ref={nav} aria-label="Sort Tabs steps">
        {steps.map((label, i) => (
          <button
            key={label}
            aria-current={step === i ? "step" : undefined}
            onClick={() => {
              jump(i);
            }}
          >
            <span aria-hidden="true">{i + 1}</span>
            {label}
          </button>
        ))}
      </nav>
      <div className="sort-summary">
        {s.all ? "All windows" : "Current window"} · {count}{" "}
        {count === 1 ? "tab" : "tabs"} for analysis ·{" "}
        {draft.length
          ? `${draft.length} starting ${draft.length === 1 ? "category" : "categories"}`
          : "Automatic categories"}
      </div>
      <fieldset hidden={step !== 0} disabled={busy}>
        <legend>Tabs and windows</legend>
        <label>
          Sort
          <Select
            value={s.all ? "all" : "current"}
            options={[
              ["current", "Current window"],
              ["all", "All windows"],
            ]}
            onValueChange={(v) => {
              change({ all: v === "all" });
            }}
          />
        </label>
        <label>
          Build categories from
          <Select
            value={s.pooled ? "pool" : "each"}
            options={[
              ["pool", "All windows together"],
              ["each", "Each window separately"],
            ]}
            onValueChange={(v) => {
              change({ pooled: v === "pool" });
            }}
          />
        </label>
        <label>
          Existing groups
          <Select
            value={s.existing}
            options={[
              ["keep", "Preserve existing groups"],
              ["regroup", "Allow regrouping"],
              ["exclude", "Exclude from analysis"],
            ]}
            onValueChange={(v) => {
              change({ existing: v as Settings["existing"] });
            }}
          />
        </label>
        <label className="check">
          <Checkbox
            checked={s.groups}
            onCheckedChange={(v) => {
              change({ groups: v === true });
            }}
          />
          Create Chrome groups for categories with multiple tabs
        </label>
        <label className="check">
          <Checkbox
            disabled={!s.all || !s.pooled}
            checked={s.move}
            onCheckedChange={(v) => {
              change({ move: v === true });
            }}
          />
          Move tabs between windows (requires all windows together)
        </label>
        <label>
          Tab title prefix
          <Select
            value={s.prefix}
            options={[
              ["Off", "Off"],
              ["Short", "Abbreviated"],
              ["Full", "Full category"],
            ]}
            onValueChange={(v) => {
              change({ prefix: v as Settings["prefix"] });
            }}
          />
        </label>
        {s.prefix !== "Off" && (
          <p>
            Apply requests site access to label loaded pages. Labels last until
            the page changes its title or reloads. Undo removes unchanged
            labels.
          </p>
        )}
        <label className="check">
          <Checkbox
            checked={s.priority}
            onCheckedChange={(v) => {
              change({ priority: v === true });
            }}
          />
          Use Priority for Luna discovery and revisions (may cost more)
        </label>
      </fieldset>
      <fieldset hidden={step !== 1} disabled={busy}>
        <legend>Starting categories</legend>
        <label>
          Category set on this device
          <Select
            value={choice}
            options={[
              [
                "new",
                draft.length && !entry
                  ? "Custom categories"
                  : "Generate new categories",
              ],
              ...entries.map(
                (e) =>
                  [
                    String(e.time),
                    (e.name || new Date(e.time).toLocaleString()) +
                      " · " +
                      String(e.topics.length) +
                      (e.topics.length === 1 ? " category" : " categories") +
                      (e.count
                        ? ` · ${e.count} ${e.count === 1 ? "tab" : "tabs"}`
                        : ""),
                  ] as const,
              ),
            ]}
            onValueChange={(v) => {
              const selected = entries.find((e) => String(e.time) === v);
              choose(v);
              setDraft(selected?.topics ?? []);
              setName(selected?.name ?? "");
              remember(undefined);
              setPlan(undefined);
            }}
          />
        </label>
        <CategoryEditor
          topics={draft}
          change={(topics) => {
            setDraft(topics);
            setPlan(undefined);
            remember(undefined);
          }}
        />
        {entry && (
          <div className="row">
            <button
              onClick={() => {
                update(
                  s,
                  entries.filter((e) => e !== entry),
                );
                choose("new");
                setDraft([]);
                setName("");
                remember(undefined);
                setPlan(undefined);
              }}
            >
              Delete selected set
            </button>
          </div>
        )}
      </fieldset>
      <fieldset
        hidden={step !== 2}
        disabled={busy}
        className="sort-controls"
        id="sort-filters"
      >
        <ScopeEditor
          set={setPlan}
          scope={scope}
          s={s}
          rows={rows}
          current={current}
          plan={plan}
          update={adjust}
          change={change}
          start={start}
          status={status}
        />
      </fieldset>
      {step === 3 && !plan && (
        <fieldset>
          <legend>Ready to preview</legend>
          <p>
            {draft.length
              ? draft.map((t) => t.name).join(" · ")
              : "The AI will suggest categories from the included tabs."}
          </p>
          <p>
            {s.move
              ? "Categories can move between windows."
              : "Tabs stay in their current windows."}{" "}
            Review the proposed changes before applying them.
          </p>
        </fieldset>
      )}
      {step === 3 && plan && (
        <fieldset disabled={busy}>
          <legend>Review tools</legend>
          <label>
            Request changes
            <textarea
              maxLength={2000}
              rows={2}
              value={request}
              onChange={(e) => {
                ask(e.currentTarget.value);
              }}
              placeholder="Split tutorials from news. Merge the two travel categories."
            />
          </label>
          <p>
            Send editable tabs, category names, descriptions, assignments and
            your request to Luna. API charges apply.
          </p>
          <div className="row">
            <button
              disabled={!request.trim()}
              onClick={() => {
                start(async (signal) => {
                  const { revise } = await import("../adapters/run");
                  const next = await revise(plan, request, signal, status);
                  signal.throwIfAborted();
                  remember(plan);
                  setPlan(next);
                  status("Updated preview. No tabs have moved.");
                });
              }}
            >
              Revise preview
            </button>
            {previous && (
              <button
                onClick={() => {
                  setPlan({ ...previous, scope });
                  remember(undefined);
                  status("Restored previous preview.");
                }}
              >
                Undo revision
              </button>
            )}
            <button
              onClick={() => {
                setPlan({
                  ...plan,
                  topics: [
                    ...plan.topics,
                    { name: "New category", description: "" },
                  ],
                });
              }}
            >
              Add category
            </button>
          </div>
          <Preview
            plan={plan}
            set={setPlan}
            exclude={(ids) => {
              adjust({ ...scope, excluded: [...scope.excluded, ...ids] });
            }}
          />
        </fieldset>
      )}
      {((step === 1 && draft.length > 0) || (step === 3 && plan)) && (
        <fieldset disabled={busy}>
          <legend>Save categories</legend>
          <div className="row">
            <Input
              aria-label="Category set name"
              placeholder="Category set name"
              value={name}
              onChange={(e) => {
                setName(e.currentTarget.value);
              }}
            />
            <button
              disabled={
                !name.trim() ||
                !validCategories(step === 3 ? (plan?.topics ?? []) : draft)
              }
              onClick={() => {
                store(false);
              }}
            >
              Save as new set
            </button>
            {entry?.name && (
              <button
                disabled={
                  !name.trim() ||
                  !validCategories(step === 3 ? (plan?.topics ?? []) : draft)
                }
                onClick={() => {
                  store(true);
                }}
              >
                Update selected set
              </button>
            )}
          </div>
        </fieldset>
      )}
      {step === 3 && plan && (
        <button
          className="sort-next"
          disabled={busy || plan.topics.some((t) => !t.name.trim())}
          onClick={() =>
            void perform(async () => {
              const skipped = await apply(plan);
              jump(0);
              setPlan(undefined);
              remember(undefined);
              setScope({ ...emptyScope, context: scope.context });
              setData(await load());
              status(
                "Sorted. Undo is available in this browser session." +
                  (skipped
                    ? " Labels skipped on " + String(skipped) + " tabs."
                    : ""),
              );
            })
          }
        >
          Apply sort
        </button>
      )}
      {!ready && (
        <p role="alert">
          Use a different, nonempty name for each starting category.
        </p>
      )}
      <div className="sort-footer">
        {" "}
        <p>
          Preview sends titles, hostnames, filtered paths, starting categories,
          enabled hints and your instructions and notes for {count}{" "}
          {count === 1 ? "tab" : "tabs"} to OpenAI. Queries and fragments are
          excluded. Uses GPT-6 Luna and Decisions. API charges apply.
        </p>
        <div className="row">
          {step > 0 && (
            <button
              onClick={() => {
                jump(step - 1);
              }}
            >
              Back
            </button>
          )}
          {step < 3 && (
            <button
              className="sort-next"
              onClick={() => {
                jump(step + 1);
              }}
            >
              Next · {steps[step + 1]}
            </button>
          )}
          <button
            className={step === 3 ? "sort-next" : ""}
            disabled={busy || !ready || !count}
            onClick={() => void perform(preview)}
          >
            Preview sort
          </button>
          {busy && controller.current && (
            <button
              onClick={() => {
                controller.current?.abort();
                status("Cancelled");
              }}
            >
              Cancel
            </button>
          )}
          <button
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await undo();
                jump(0);
                setPlan(undefined);
                remember(undefined);
                setScope({ ...emptyScope, context: scope.context });
                setData(await load());
                status("Original arrangement restored.");
              })
            }
          >
            Undo last sort
          </button>
        </div>
        <p role="status">{message}</p>
      </div>
    </div>
  );
}
