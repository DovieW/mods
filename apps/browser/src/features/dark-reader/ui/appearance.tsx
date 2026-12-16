import { AutomaticRules } from "./automatic-rules";
import { useState } from "react";
import { importDarkReader } from "../domain/import";
import {
  limit,
  pattern,
  theme,
  type Preferences,
  type Rule,
} from "../domain/theme";
import { saveAppearance } from "../adapters/automatic-settings";
import { Check, ThemeEditor } from "./editor";

const actions = {
  inherit: "Follow default",
  always: "Always darken",
  never: "Never darken",
};
function describe(rule: Rule) {
  return (
    <span>
      {rule.site}
      <small>
        {rule.source === "imported"
          ? "Imported"
          : rule.source === "manual"
            ? "Manual"
            : "Existing rule"}{" "}
        · {actions[rule.action]}
        {rule.theme &&
          (rule.theme.engine === "cssFilter" ? " · CSS Filter" : " · Dynamic")}
      </small>
    </span>
  );
}
export function Appearance({
  saved,
  learned,
  onSave,
}: {
  saved: Preferences;
  learned: string[];
  onSave: (value: Preferences, imported: boolean) => void;
}) {
  const [draft, set] = useState(saved);
  const [edit, select] = useState<{ original: string; rule: Rule }>();
  const [preview, show] = useState<ReturnType<typeof importDarkReader>>();
  const [query, search] = useState("");
  const [error, fail] = useState("");
  const [message, say] = useState("");
  const [busy, wait] = useState(false);
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  async function save(next: Preferences, enabled?: boolean) {
    wait(true);
    fail("");
    say("");
    try {
      if (
        JSON.stringify(theme(next.theme)) !== JSON.stringify(next.theme) ||
        next.rules.some(
          (r) =>
            r.theme &&
            JSON.stringify(theme(r.theme)) !== JSON.stringify(r.theme),
        )
      )
        throw Error(
          "Use letters, digits, spaces, hyphens or underscores in font names.",
        );
      await saveAppearance(next, enabled);
      set(next);
      select(undefined);
      show(undefined);
      onSave(next, enabled !== undefined);
      say(
        (enabled === undefined
          ? "Settings saved."
          : "Dark Reader settings imported.") +
          " Reload pages that are still unchanged.",
      );
    } catch (e) {
      fail(e instanceof Error ? e.message : "Couldn’t save settings.");
    } finally {
      wait(false);
    }
  }
  async function load(file: File) {
    wait(true);
    fail("");
    say("");
    show(undefined);
    try {
      if (file.size > 2097152) throw Error("Choose a file under 2 MB.");
      const raw: unknown = JSON.parse(await file.text());
      show(importDarkReader(raw, saved));
    } catch (e) {
      fail(
        e instanceof SyntaxError
          ? "Invalid JSON file."
          : e instanceof Error
            ? e.message
            : "Couldn’t read file.",
      );
    } finally {
      wait(false);
    }
  }
  function update(p: Partial<Rule>) {
    if (edit) select({ ...edit, rule: { ...edit.rule, ...p } });
  }
  function submit() {
    if (!edit) return;
    const site = pattern(edit.rule.site);
    if (!site) {
      fail("Enter a hostname such as example.com or *.example.com.");
      return;
    }
    const rules = saved.rules.filter((r) => r.site !== edit.original);
    if (rules.some((r) => r.site === site)) {
      fail("This site already has a rule. Edit it instead.");
      return;
    }
    if (rules.length >= limit) {
      fail("Remove a rule before adding another.");
      return;
    }
    void save({
      ...saved,
      rules: [{ ...edit.rule, site, source: "manual" }, ...rules],
    });
  }
  const rule = edit?.rule;
  return (
    <div className="shade-panel">
      <fieldset id="dark-import" disabled={busy || dirty || !!edit}>
        <legend>Import from Dark Reader</legend>
        <p className="muted">
          Choose the JSON file from Dark Reader’s settings export. Review it
          here before saving to this profile.
        </p>
        <input
          type="file"
          aria-label="Dark Reader settings file"
          accept=".json,application/json"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void load(file);
          }}
        />
        {preview && (
          <>
            <h4>Review import</h4>
            <p>
              Automatic darkening {preview.enabled ? "on" : "off"} ·{" "}
              {preview.settings.listedOnly ? "Listed sites only" : "All sites"}{" "}
              ·{" "}
              {preview.settings.theme.engine === "cssFilter"
                ? "CSS Filter"
                : "Dynamic"}{" "}
              · Brightness {preview.settings.theme.brightness}% · Contrast{" "}
              {preview.settings.theme.contrast}%
            </p>
            <p>
              {preview.imported.filter((r) => r.action === "always").length}{" "}
              always ·{" "}
              {preview.imported.filter((r) => r.action === "never").length}{" "}
              never · {preview.imported.filter((r) => r.theme).length} custom
              themes
            </p>
            <div className="shade-list">
              {preview.imported.map((r) => (
                <div className="shade-row" key={r.site}>
                  {describe(r)}
                </div>
              ))}
            </div>
            <p className="muted">
              Replaces default appearance and automatic behavior. Existing site
              choices win ({preview.kept} matching rules). Sync, menus, browser
              theme, PDF and protected page preferences stay separate. Disable
              the original extension to avoid double filtering.
            </p>
            {preview.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
            <div className="shade-row">
              <button
                onClick={() => void save(preview.settings, preview.enabled)}
              >
                Apply import
              </button>
              <button
                onClick={() => {
                  show(undefined);
                }}
              >
                Cancel import
              </button>
            </div>
          </>
        )}
      </fieldset>
      <fieldset id="dark-appearance" disabled={busy || !!edit || !!preview}>
        <legend>Default appearance</legend>
        <Check
          label="Only darken sites marked Always"
          value={draft.listedOnly}
          set={(listedOnly) => {
            set({ ...draft, listedOnly });
          }}
        />
        <Check
          label="Prevent bright flashes on sites without rules"
          value={draft.protectNew}
          set={(protectNew) => {
            set({ ...draft, protectNew });
          }}
        />
        <Check
          label="Create and use automatic rules on this device"
          value={draft.learn}
          set={(learn) => {
            set({ ...draft, learn });
          }}
        />
        <Check
          label="Skip pages that are already dark"
          value={draft.detect}
          set={(detect) => {
            set({ ...draft, detect });
          }}
        />
        <Check
          label="Show a notice the first time a site is darkened"
          value={draft.notice}
          set={(notice) => {
            set({ ...draft, notice });
          }}
        />
        <ThemeEditor
          value={draft.theme}
          change={(t) => {
            set({ ...draft, theme: t });
          }}
        />
        <div className="shade-row">
          <button disabled={!dirty} onClick={() => void save(draft)}>
            Save appearance
          </button>
          {dirty && (
            <button
              onClick={() => {
                set(saved);
              }}
            >
              Discard changes
            </button>
          )}
        </div>
      </fieldset>
      <AutomaticRules
        sites={learned}
        disabled={busy || dirty || !!preview || !!edit}
      />
      <fieldset disabled={busy || dirty || !!preview} id="dark-sites">
        <legend>Site rules and custom themes</legend>
        <p className="muted">
          Domains include subdomains. The most specific rule wins. Exact choices
          from the shortcut or page notice take priority. Automatic darkening
          must be on for these rules.
        </p>
        {rule ? (
          <>
            <div className="shade-grid">
              <label>
                Site
                <input
                  value={rule.site}
                  placeholder="example.com"
                  onChange={(e) => {
                    update({ site: e.currentTarget.value });
                  }}
                />
              </label>
              <label>
                Behavior
                <select
                  value={rule.action}
                  onChange={(e) => {
                    update({ action: e.currentTarget.value as Rule["action"] });
                  }}
                >
                  {Object.entries(actions).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {rule.action !== "never" && (
              <>
                <Check
                  label="Use a custom theme"
                  value={!!rule.theme}
                  set={(v) => {
                    update({ theme: v ? saved.theme : undefined });
                  }}
                />
                {rule.theme && (
                  <ThemeEditor
                    value={rule.theme}
                    change={(t) => {
                      update({ theme: t });
                    }}
                  />
                )}
              </>
            )}
            <div className="shade-row">
              <button onClick={submit}>Save site</button>
              <button
                onClick={() => {
                  select(undefined);
                  fail("");
                }}
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            <button
              onClick={() => {
                select({ original: "", rule: { site: "", action: "always" } });
                say("");
              }}
            >
              Add site
            </button>
            {saved.rules.length > 5 && (
              <input
                type="search"
                aria-label="Find a site"
                placeholder="Find a site"
                value={query}
                onChange={(e) => {
                  search(e.currentTarget.value);
                }}
              />
            )}
            <div className="shade-list">
              {saved.rules
                .filter((r) => r.site.includes(query.toLowerCase()))
                .map((r) => (
                  <div key={r.site} className="shade-row">
                    {describe(r)}
                    <button
                      aria-label={"Edit " + r.site}
                      onClick={() => {
                        select({ original: r.site, rule: r });
                      }}
                    >
                      Edit
                    </button>
                    <button
                      aria-label={"Remove " + r.site}
                      onClick={() =>
                        void save({
                          ...saved,
                          rules: saved.rules.filter((a) => a.site !== r.site),
                        })
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
            </div>
          </>
        )}
      </fieldset>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
