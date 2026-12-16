import { useRuleRequest } from "../../../ui/use-rule-request";
import { editorProfile } from "../../../platform/storage/settings-profiles";
import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { RuleScopeFields } from "../../../ui/rule-scope-fields";
import { sendPinRule } from "../adapters/options";
import { loadPinRules } from "../adapters/storage";
import type { PinRule, PinRuleDraft } from "../domain/rules";

type Draft = Omit<PinRuleDraft, "exceptions"> & { exceptions: string };
const empty: Draft = {
  scope: "domain",
  source: "",
  subdomains: false,
  exceptions: "",
  enabled: true,
  onLoad: true,
  onActivate: false,
};
const scopes = [
  ["domain", "Domain"],
  ["exact", "Exact URL"],
  ["prefix", "URL prefix"],
  ["path", "URL path"],
  ["any", "All websites"],
] as const;
const settings = [
  ["enabled", "Enable this rule"],
  ["onLoad", "Pin when a tab loads or its URL changes"],
  ["onActivate", "Pin when a loaded tab becomes active"],
] as const;

export function PinRulesSettings({
  request = "",
  site = "",
}: {
  request?: string;
  site?: string;
}) {
  const [rules, setRules] = useState<PinRule[]>();
  const [editor, setEditor] = useState<{ id: string | null; draft: Draft }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (request === "create-rule-pin")
      setEditor({ id: null, draft: { ...empty, source: site } });
  }, [request, site]);
  useRuleRequest(
    request,
    rules,
    (rule, id) => {
      setEditor({
        id,
        draft: { ...rule, exceptions: rule.exceptions.join(", ") },
      });
    },
    setError,
  );
  useEffect(() => {
    let mounted = true;
    void loadPinRules(editorProfile()).then(
      (value) => {
        if (mounted) setRules(value);
      },
      () => {
        if (mounted) setError("Could not load pin rules.");
      },
    );
    return () => {
      mounted = false;
    };
  }, []);

  async function change(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await task();
      setRules(await loadPinRules(editorProfile()));
    } catch (reason: unknown) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not update pin rules.",
      );
    } finally {
      setBusy(false);
    }
  }

  function edit(rule?: PinRule) {
    setNotice("");
    setError("");
    setEditor(
      rule
        ? {
            id: rule.id,
            draft: { ...rule, exceptions: rule.exceptions.join(", ") },
          }
        : { id: null, draft: empty },
    );
  }
  function updateDraft(fields: Partial<Draft>) {
    setEditor(
      (value) => value && { ...value, draft: { ...value.draft, ...fields } },
    );
    setError("");
  }

  return (
    <section
      id="pin-rules"
      tabIndex={-1}
      className="workflow-settings"
      aria-label="Manage pin rules"
    >
      <p>
        Pin tabs that match a domain or URL. Pinned tabs move to the start of
        the tab strip.
      </p>
      <button
        type="button"
        disabled={busy || !rules}
        onClick={() => {
          edit();
        }}
      >
        Add pin rule
      </button>
      {editor && (
        <form
          id={
            request.startsWith("create-rule-") ||
            request.startsWith("edit-") ||
            request.startsWith("copy-")
              ? request
              : undefined
          }
          aria-label="Pin rule"
          onSubmit={(event) => {
            event.preventDefault();
            const { id, draft } = editor;
            void change(async () => {
              await sendPinRule({
                type: "mods.pinRules.save",
                id,
                rule: {
                  ...draft,
                  exceptions: draft.exceptions.split(/[\s,]+/).filter(Boolean),
                },
              });
              setEditor(undefined);
              setNotice("Pin rule saved.");
            });
          }}
        >
          <fieldset disabled={busy}>
            <legend>{editor.id ? "Edit pin rule" : "New pin rule"}</legend>
            <RuleScopeFields
              options={scopes}
              value={editor.draft}
              onChange={updateDraft}
              typeLabel="Pin rule match type"
              addressLabel="Matching URL"
              disabled={busy}
            />
            {settings.map(([key, label]) => (
              <label className="check" key={key}>
                <Checkbox
                  checked={editor.draft[key]}
                  disabled={busy}
                  onCheckedChange={(checked) => {
                    updateDraft({ [key]: checked === true });
                  }}
                />
                {label}
              </label>
            ))}
            <div className="settings-actions">
              <button type="submit">Save pin rule</button>
              <button
                type="button"
                onClick={() => {
                  setEditor(undefined);
                  setError("");
                }}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      <div role="status">{notice && <p>{notice}</p>}</div>
      {rules?.length === 0 && <p className="muted">No pin rules yet.</p>}
      <ul className="custom-list">
        {rules?.map((rule) => {
          const label = rule.source || "All websites";
          const timing = [
            rule.onLoad ? "On navigation" : "",
            rule.onActivate ? "On tab activation" : "",
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={rule.id} className="custom-row url-rule-row">
              <span>
                <strong>{label}</strong>
                <small>
                  {rule.enabled ? timing || "Manual only" : "Disabled"}
                </small>
              </span>
              <div className="settings-actions">
                {rule.enabled && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Run on open tabs for ${label}`}
                    onClick={() =>
                      void change(async () => {
                        const { run } = await sendPinRule({
                          type: "mods.pinRules.run",
                          id: rule.id,
                        });
                        if (!run) throw Error("Could not run the pin rule.");
                        const outcome =
                          run.pinned || run.skipped
                            ? `Pinned ${run.pinned} ${run.pinned === 1 ? "tab" : "tabs"}.`
                            : "No matching unpinned tabs.";
                        setNotice(
                          outcome +
                            (run.skipped ? ` Skipped ${run.skipped}.` : ""),
                        );
                      })
                    }
                  >
                    Run on open tabs
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Edit ${label}`}
                  onClick={() => {
                    edit(rule);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`${rule.enabled ? "Disable" : "Enable"} ${label}`}
                  onClick={() =>
                    void change(async () => {
                      await sendPinRule({
                        type: "mods.pinRules.save",
                        id: rule.id,
                        rule: { ...rule, enabled: !rule.enabled },
                      });
                    })
                  }
                >
                  {rule.enabled ? "Disable" : "Enable"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove ${label}`}
                  onClick={() =>
                    void change(async () => {
                      await sendPinRule({
                        type: "mods.pinRules.remove",
                        id: rule.id,
                      });
                    })
                  }
                >
                  Remove
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
