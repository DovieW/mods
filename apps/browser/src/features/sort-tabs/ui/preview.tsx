import { windowLabels } from "./window-labels";
import { useState } from "react";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import { prefix, eligible, layout, type Plan } from "../domain/layout";
export function Preview({
  plan,
  set,
  exclude,
}: {
  exclude: (ids: number[]) => void;
  plan: Plan;
  set: (p: Plan) => void;
}) {
  const [expanded, expand] = useState<Record<string, boolean>>({});
  const { topics, assignments, rows, destinations } = plan;
  const { windows, description: name } = windowLabels(
    rows,
    plan.current,
    plan.settings.names ? plan.scope?.names : undefined,
  );
  const options = topics.map((t, i) => [String(i), t.name] as const);
  function edit(index: number, to: number, merge: boolean) {
    const order = topics.map((_, i) => i);
    order.splice(index, 1);
    if (!merge) order.splice(to, 0, index);
    const next = { ...assignments };
    for (const [key, value] of Object.entries(next))
      next[Number(key)] = order.indexOf(merge && value === index ? to : value);
    const dest: Record<number, number> = {};
    order.forEach((old, i) => {
      const win = destinations[old];
      if (win !== undefined) dest[i] = win;
    });
    set({
      ...plan,
      topics: order.flatMap((i) => topics[i] ?? []),
      assignments: next,
      destinations: dest,
    });
  }
  const blocks = layout(plan);
  const selected = rows.filter((t) => eligible(t, plan));
  const moving = selected.filter((t) => {
    const destination = destinations[assignments[t.id] ?? -1];
    return destination !== undefined && destination !== t.win;
  });
  const visible = rows.filter(
    (t) => plan.settings.all || t.win === plan.current,
  );
  return (
    <>
      <h3>Review changes</h3>
      <p>
        {blocks.reduce((n, b) => n + b.ids.length, 0)} tabs to sort ·{" "}
        {moving.length > 0 && (
          <strong>{moving.length} moving between windows · </strong>
        )}
        {selected.filter((t) => assignments[t.id] === -1).length} unmatched ·{" "}
        {visible.length - selected.length} protected or excluded. Unmatched tabs
        stay in place relative to untouched tabs.
      </p>
      <details>
        <summary>Categories and destinations ({topics.length})</summary>
        {topics.map((topic, i) => (
          <fieldset key={i}>
            <legend>
              {i + 1}. {topic.name}
            </legend>
            <label>
              Category name
              <Input
                value={topic.name}
                maxLength={70}
                onChange={(e) => {
                  const next = [...topics];
                  next[i] = { ...topic, name: e.currentTarget.value };
                  set({ ...plan, topics: next });
                }}
              />
            </label>
            <label>
              Description
              <Input
                maxLength={170}
                value={topic.description}
                onChange={(e) => {
                  const next = [...topics];
                  next[i] = { ...topic, description: e.currentTarget.value };
                  set({ ...plan, topics: next });
                }}
              />
            </label>
            {destinations[i] !== undefined && (
              <label>
                Destination
                <Select
                  value={String(destinations[i])}
                  options={windows
                    .filter((w) =>
                      rows.some(
                        (t) =>
                          t.win === w &&
                          Object.hasOwn(assignments, t.id) &&
                          !plan.scope?.excluded.includes(t.id),
                      ),
                    )
                    .map((w) => [String(w), name(w)])}
                  onValueChange={(v) => {
                    set({
                      ...plan,
                      destinations: { ...destinations, [i]: Number(v) },
                    });
                  }}
                />
              </label>
            )}
            <div className="row">
              <button
                disabled={!i}
                onClick={() => {
                  edit(i, i - 1, false);
                }}
              >
                Move up
              </button>
              <button
                disabled={i === topics.length - 1}
                onClick={() => {
                  edit(i, i + 1, false);
                }}
              >
                Move down
              </button>
              <button
                onClick={() => {
                  edit(i, -1, true);
                }}
              >
                Remove
              </button>
              {topics.length > 1 && (
                <Select
                  aria-label={"Merge " + topic.name + " into"}
                  placeholder="Merge into…"
                  value=""
                  options={options.filter(([id]) => Number(id) !== i)}
                  onValueChange={(v) => {
                    edit(i, Number(v), true);
                  }}
                />
              )}
            </div>
          </fieldset>
        ))}
      </details>
      {windows
        .filter((w) => plan.settings.all || w === plan.current)
        .map((w) => (
          <fieldset key={w}>
            <legend>{name(w)}</legend>
            {[...topics, { name: "Unmatched" }].map((topic, index) => {
              const i = index === topics.length ? -1 : index;
              const tabs = selected.filter(
                (t) =>
                  assignments[t.id] === i && (destinations[i] ?? t.win) === w,
              );
              if (!tabs.length) return null;
              const key = String(w) + "/" + String(i);
              return (
                <details
                  key={i}
                  onToggle={(event) => {
                    const open = event.currentTarget.open;
                    expand((prev) => ({ ...prev, [key]: open }));
                  }}
                >
                  <summary>
                    {topic.name} · {tabs.length}{" "}
                    {tabs.length === 1 ? "tab" : "tabs"}
                    {plan.settings.groups && tabs.length > 1 && i >= 0
                      ? " · Create group"
                      : ""}
                  </summary>
                  {expanded[key] && (
                    <div className="sort-title">
                      {i >= 0 && (
                        <Input
                          aria-label={"Rename " + topic.name}
                          value={topic.name}
                          maxLength={70}
                          onChange={(e) => {
                            const value = e.currentTarget.value;
                            set({
                              ...plan,
                              topics: topics.map((x, k) =>
                                k === i ? { ...x, name: value } : x,
                              ),
                            });
                          }}
                        />
                      )}
                      <button
                        onClick={() => {
                          exclude(tabs.map((t) => t.id));
                        }}
                      >
                        Exclude these tabs
                      </button>
                    </div>
                  )}
                  {expanded[key] &&
                    tabs.map((t) => (
                      <div className="sort-item" key={t.id}>
                        <label>
                          <span>
                            {t.win !== w ? "From " + name(t.win) + " · " : ""}
                            {t.group ? t.group + " → " : ""}
                            {i >= 0 && prefix(topic.name, plan.settings.prefix)}
                            {t.title || new URL(t.url).hostname} ·{" "}
                            {new URL(t.url).hostname}
                            {plan.scope?.notes[t.id]
                              ? " · " + (plan.scope.notes[t.id] ?? "")
                              : ""}
                          </span>
                          <Select
                            aria-label={"Category for " + t.title}
                            options={[...options, ["-1", "Unmatched"]]}
                            value={String(i)}
                            onValueChange={(v) => {
                              set({
                                ...plan,
                                assignments: {
                                  ...assignments,
                                  [t.id]: Number(v),
                                },
                              });
                            }}
                          />
                        </label>
                        <button
                          onClick={() => {
                            exclude([t.id]);
                          }}
                        >
                          Exclude tab
                        </button>
                      </div>
                    ))}
                </details>
              );
            })}
            {[
              ...new Set(
                visible
                  .filter(
                    (t) => t.win === w && t.gid >= 0 && !eligible(t, plan),
                  )
                  .map((t) => t.gid),
              ),
            ].map((id) => (
              <p key={id}>
                Keep group ·{" "}
                {rows.find((t) => t.gid === id)?.group || "Untitled"}
              </p>
            ))}
          </fieldset>
        ))}
    </>
  );
}
