import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import {
  parsePolicy,
  defaultRule,
  type Policy,
  type Rule,
} from "../domain/auto-discard";
import {
  readPolicy,
  report,
  savePolicy,
  type Report,
} from "../adapters/auto-settings";

export function AutoDiscardSettings() {
  const [draft, set] = useState<Policy>();
  const [last, show] = useState<Report>();
  const [notice, say] = useState("");
  const [busy, wait] = useState(false);
  const fail = (e: unknown) => {
    say(e instanceof Error ? e.message : "Could not check rules.");
  };
  useEffect(() => {
    void readPolicy()
      .then((value) => {
        set(value);
        return report(value);
      })
      .then(show)
      .catch(fail);
  }, []);
  if (!draft) return <p>{notice || "Reading rules…"}</p>;
  const policy = draft;
  const timer = policy.timer ?? { minutes: 30, only: [], never: [] };
  const timed = policy.mode === "timer";
  function update(patch: Partial<Policy>) {
    set({ ...policy, ...patch });
    say("Unsaved changes");
  }
  async function submit(action: "preview" | "save" | "last") {
    const value = parsePolicy(policy);
    if (!value && action !== "last") {
      say(
        "Check rule names, URL patterns and whole numbers. Use 1–525600 minutes and up to 200 plain domains per list.",
      );
      return;
    }
    wait(true);
    try {
      if (action === "save" && value) {
        await savePolicy(value);
        set(value);
        say("Saved on this device · " + value.mode);
      } else {
        show(await report(action === "last" ? undefined : value));
        say(
          action === "last"
            ? "Last scheduled check"
            : "Preview only · No tabs changed",
        );
      }
    } catch (e) {
      fail(e);
    } finally {
      wait(false);
    }
  }
  return (
    <section id="auto-discard">
      <h3>Auto Tab Discarder</h3>
      <p>
        Device only · Checks once a minute while enabled. A discarded tab stays
        open and reloads when selected. Look for ⏸︎ where site access allows
        title changes.
      </p>
      <p role="status">{last?.status || "Checking memory support…"}</p>
      <p>
        Count and idle rules work without Desktop Mods. Chrome RAM needs the
        Performance recorder on Windows or Linux, or the macOS memory helper.
        Page checks and approximate JavaScript heap readings need site access.
        Heap excludes some memory and may include other pages.
      </p>
      <div className="discard-fields">
        <label className="field">
          Mode
          <Select
            aria-label="Mode"
            value={policy.mode}
            options={[
              ["off", "Off"],
              ["timer", "Discard after inactivity"],
              ["preview", "Dry run"],
              ["auto", "Discard automatically"],
            ]}
            onValueChange={(v) => {
              update({
                mode: v as Policy["mode"],
                ...(v === "timer" ? { timer } : {}),
              });
            }}
          />
        </label>
        <label className="field">
          Max per check (1–10)
          <Input
            type="number"
            min={1}
            max={10}
            value={policy.batch}
            onChange={(e) => {
              update({ batch: Number(e.target.value) });
            }}
          />
        </label>
        {timed ? (
          <label className="field">
            Idle time (minutes)
            <Input
              type="number"
              min={1}
              max={525600}
              value={timer.minutes || ""}
              onChange={(e) => {
                update({
                  timer: { ...timer, minutes: Number(e.target.value) },
                });
              }}
            />
          </label>
        ) : (
          <label className="field">
            Keep recent tabs per window (0–20)
            <Input
              type="number"
              min={0}
              max={20}
              value={policy.recent}
              onChange={(e) => {
                update({ recent: Number(e.target.value) });
              }}
            />
          </label>
        )}
      </div>
      {timed && (
        <>
          <p>
            Unload background tabs after the last visit, regardless of tab
            count. This replaces other triggers, the recent tab limit and the
            one-hour cooldown. Protect rules still apply.
          </p>
          <div className="discard-fields">
            {(["only", "never"] as const).map((key) => (
              <label className="field" key={key}>
                {key === "only"
                  ? "Only discard on these sites"
                  : "Never discard on these sites"}
                <textarea
                  rows={3}
                  placeholder={
                    key === "only" ? "All sites by default" : "mail.google.com"
                  }
                  defaultValue={timer[key].join("\n")}
                  onChange={(e) => {
                    update({
                      timer: {
                        ...timer,
                        [key]: e.target.value.split(/[\s,]+/).filter(Boolean),
                      },
                    });
                  }}
                />
              </label>
            ))}
          </div>
          <p>
            Enter one domain per line, such as example.com. Subdomains are
            included. Never discard takes priority.
          </p>
        </>
      )}
      <label>
        <Checkbox
          checked={policy.metadata}
          onCheckedChange={(v) => {
            update({ metadata: v === true });
          }}
        />{" "}
        Allow count, idle and RAM rules on sites without access
      </label>
      <p>
        Off by default. Without access, we cannot check for edits or media.
        Unsaved work can be lost even with page checks. Active, selected,
        pinned, audible, refreshing and tabs used within the last minute stay
        protected. Protection rules always win.
      </p>
      {policy.rules.map((r, index) => {
        if (timed && r.trigger !== "protect") return null;
        function change(patch: Partial<Rule>) {
          update({
            rules: policy.rules.map((item, i) =>
              i === index ? { ...item, ...patch } : item,
            ),
          });
        }
        return (
          <fieldset key={index}>
            <legend>Rule {index + 1}</legend>
            <div className="settings-actions">
              <label>
                <Checkbox
                  checked={r.enabled}
                  onCheckedChange={(v) => {
                    change({ enabled: v === true });
                  }}
                />{" "}
                Enabled
              </label>
              <button
                onClick={() => {
                  update({ rules: policy.rules.filter((_, i) => index !== i) });
                }}
              >
                Remove rule
              </button>
            </div>
            <div className="discard-fields">
              <label className="field">
                Rule name
                <Input
                  value={r.name}
                  onChange={(e) => {
                    change({ name: e.target.value });
                  }}
                />
              </label>
              <label className="field">
                When
                <Select
                  aria-label="Trigger"
                  options={[
                    ["protect", "Always protect"],
                    ["count", "Loaded web tabs exceed"],
                    ["memory", "Chrome RAM exceeds"],
                    ["heap", "Page JS heap exceeds"],
                    ["growth", "JS heap grows by more than"],
                    ["idle", "Idle time reached"],
                  ]}
                  value={r.trigger}
                  onValueChange={(v) => {
                    change({
                      trigger: v as Rule["trigger"],
                      threshold:
                        (
                          {
                            memory: 8192,
                            heap: 512,
                            growth: 128,
                            count: 40,
                          } as Record<string, number>
                        )[v] ?? 1,
                    });
                  }}
                />
              </label>
              {r.trigger !== "protect" && r.trigger !== "idle" && (
                <label className="field">
                  {r.trigger === "count"
                    ? "Tabs across windows"
                    : "Threshold (MiB)"}
                  <Input
                    type="number"
                    min={1}
                    value={r.threshold}
                    onChange={(e) => {
                      change({ threshold: Number(e.target.value) });
                    }}
                  />
                </label>
              )}
              {r.trigger !== "protect" && (
                <label className="field">
                  Minimum idle minutes
                  <Input
                    type="number"
                    min={1}
                    value={r.idle}
                    onChange={(e) => {
                      change({ idle: Number(e.target.value) });
                    }}
                  />
                </label>
              )}
              <label className="field">
                URL match
                <Select
                  aria-label="URL match"
                  value={r.scope}
                  options={[
                    ["any", "All sites"],
                    ["domain", "Domain"],
                    ["path", "URL path"],
                    ["prefix", "URL prefix"],
                    ["exact", "Exact URL"],
                  ]}
                  onValueChange={(v) => {
                    change({ scope: v as Rule["scope"] });
                  }}
                />
              </label>
              {r.scope !== "any" && (
                <label className="field">
                  {r.scope === "domain" ? "Domain" : "Full URL"}
                  <Input
                    value={r.source}
                    onChange={(e) => {
                      change({ source: e.target.value });
                    }}
                  />
                </label>
              )}
              {r.scope === "domain" && (
                <label>
                  <Checkbox
                    checked={r.subdomains}
                    onCheckedChange={(v) => {
                      change({ subdomains: v === true });
                    }}
                  />{" "}
                  Include subdomains
                </label>
              )}
              <label className="field">
                Title contains
                <Input
                  value={r.title}
                  onChange={(e) => {
                    change({ title: e.target.value });
                  }}
                />
              </label>
              <label className="field">
                Group contains
                <Input
                  value={r.group}
                  onChange={(e) => {
                    change({ group: e.target.value });
                  }}
                />
              </label>
              <label>
                <Checkbox
                  checked={r.collapsed}
                  onCheckedChange={(v) => {
                    change({ collapsed: v === true });
                  }}
                />{" "}
                Collapsed groups only
              </label>
            </div>
            {r.trigger === "memory" && (
              <p>
                Once triggered, continue until usage falls to 95% of the
                threshold.
              </p>
            )}
            {r.trigger === "growth" && (
              <p>
                Compares samples up to two minutes apart. Use a short idle time
                to catch spikes earlier.
              </p>
            )}
          </fieldset>
        );
      })}
      <div className="settings-actions">
        {!timed && (
          <button
            disabled={policy.rules.length >= 40}
            onClick={() => {
              update({
                rules: [
                  ...policy.rules,
                  { ...defaultRule, name: `Rule ${policy.rules.length + 1}` },
                ],
              });
            }}
          >
            Add rule
          </button>
        )}
        <button disabled={busy} onClick={() => void submit("preview")}>
          Preview rules
        </button>
        <button disabled={busy} onClick={() => void submit("save")}>
          Save rules
        </button>
        <button disabled={busy} onClick={() => void submit("last")}>
          Last scheduled check
        </button>
      </div>
      <p role="status">{notice}</p>
      {last && (
        <details open>
          <summary>
            Check at {new Date(last.at).toLocaleTimeString()} · up to 100 rows
            plus selected tabs
          </summary>
          <ul>
            {last.rows.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
