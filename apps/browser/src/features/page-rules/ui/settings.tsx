import { useRuleRequest } from "../../../ui/use-rule-request";
import { clearExplanations } from "../adapters/explanation-cache";
import { useEffect, useRef, useState } from "react";
import { httpUrl } from "../../../core/rules/scope";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { RuleScopeFields } from "../../../ui/rule-scope-fields";
import { Select } from "../../../ui/select";
import type { ScriptPage } from "../adapters/inspect";
import { pageRulesOptions as port } from "../adapters/options";
import {
  matchingPageRules,
  pageActions,
  validatePageRule,
  type PageDraft,
  type PageRule,
} from "../domain/rules";
import { chooseDarkElement } from "../adapters/pick-element";
import { ScriptInspector } from "./script-inspector";

type Draft = Omit<PageDraft, "exceptions"> & { exceptions: string };
const scopes = [
  ["exact", "Exact URL"],
  ["path", "Path prefix"],
  ["domain", "Domain"],
  ["any", "All websites"],
] as const;
const initial: Draft = {
  action: "block-images",
  scope: "path",
  source: "",
  name: "",
  enabled: true,
  subdomains: false,
  exceptions: "",
  detail: "",
};
const notes: Record<PageDraft["action"], string> = {
  "block-site": "Opening a matching address shows the block reason.",
  "block-images":
    "Applies to the top-level document, including images from other domains and CSS backgrounds. Reload after a rule change or in-page navigation.",
  "hide-images":
    "Hides image elements. The page can still download the images.",
  "allow-images":
    "Overrides a less specific Browser Mods image rule. Reload to restore blocked images.",
  "block-script":
    "Blocks a network script by its exact resource URL on the requesting domain and its subdomains. Reload to apply. Inline and extension-injected scripts are outside this rule’s scope.",
  "remove-document-text":
    "Removes one exact match from the HTML response before the page runs. Chrome shows a notice while its debugger is attached.",
  "hide-element": "Hides elements matching a CSS selector on this page.",
  "dark-element":
    "Applies a dark background and light text to matching elements.",
  "protect-shortcut":
    "Use a combination such as Ctrl+Shift+K. The browser keeps its normal action for the protected key.",
};

function normalize(draft: Draft) {
  const rule = validatePageRule({
    ...draft,
    exceptions: draft.exceptions.split(/[\s,]+/).filter(Boolean),
  });
  if (!rule)
    throw Error("Check the name, matching address, and action fields.");
  if (rule.action === "hide-element" || rule.action === "dark-element") {
    try {
      new CSSStyleSheet().insertRule(`${rule.detail} { display: none }`);
    } catch {
      throw Error("Enter a valid CSS selector such as .promo-banner.");
    }
  }
  return rule;
}

export function PageRulesSettings({
  request = "",
  site = "",
  source,
  inspecting,
  openInspector,
}: {
  request?: string;
  site?: string;
  source: ScriptPage | undefined;
  inspecting: boolean;
  openInspector: () => void;
}) {
  const [cacheRevision, setCacheRevision] = useState(0);
  const [settings, setSettings] =
    useState<Awaited<ReturnType<typeof port.read>>>();
  const [editor, setEditor] = useState<{ id: string | null; value: Draft }>();
  const manageRules = useRef<HTMLDetailsElement>(null);
  const ruleForm = useRef<HTMLFormElement>(null);
  const focusRuleForm = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [sample, setSample] = useState("");
  const [resource, setResource] = useState("");
  const [matches, setMatches] = useState<PageRule[]>();
  useEffect(() => {
    const action = Object.keys(pageActions).find(
      (key) => request === "create-rule-" + key,
    ) as Draft["action"] | undefined;
    if (action)
      edit(null, {
        ...initial,
        action,
        source: site,
        scope: site || action === "block-script" ? "domain" : initial.scope,
      });
  }, [request, site]);
  useRuleRequest(
    request,
    settings?.rules,
    (rule, id) => {
      edit(id, { ...rule, exceptions: rule.exceptions.join(", ") });
    },
    setError,
  );
  useEffect(() => {
    let current = true;
    let revision = 0;
    function refresh() {
      const next = ++revision;
      void port.read().then(
        (value) => {
          if (current && next === revision) setSettings(value);
        },
        () => {
          if (current && next === revision)
            setError("Could not load page rules.");
        },
      );
    }
    refresh();
    const dispose = port.watch(refresh);
    return () => {
      current = false;
      dispose();
    };
  }, []);

  async function change(task: () => Promise<void>, status: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    setMatches(undefined);
    try {
      await task();
      setSettings(await port.read());
      setMessage(status);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not change page rules.",
      );
    } finally {
      setBusy(false);
    }
  }

  function edit(id: string | null, value: Draft) {
    setEditor({ id, value });
    setError("");
    setMatches(undefined);
  }
  useEffect(() => {
    if (focusRuleForm.current && editor) {
      focusRuleForm.current = false;
      ruleForm.current?.querySelector("input")?.focus();
    }
  }, [editor]);

  function editScriptScope(url: string, name: string) {
    const domain = source ? httpUrl(source.url)?.hostname : undefined;
    if (!domain) return;
    const saved = settings?.rules.find(
      (rule) =>
        rule.action === "block-script" &&
        rule.source === domain &&
        rule.detail === url,
    );
    if (manageRules.current) manageRules.current.open = true;
    focusRuleForm.current = true;
    if (saved)
      edit(saved.id, { ...saved, exceptions: saved.exceptions.join(", ") });
    else
      edit(null, {
        ...initial,
        action: "block-script",
        scope: "domain",
        source: domain,
        name: name.slice(0, 120),
        detail: url,
        subdomains: true,
      });
  }
  const draft = editor?.value;
  const isScript = draft?.action === "block-script";
  const scopeOptions = isScript
    ? scopes.filter(([key]) => key === "domain")
    : scopes.filter(
        ([key]) =>
          key !== "any" ||
          (draft?.action !== "block-site" &&
            draft?.action !== "remove-document-text" &&
            draft?.action !== "protect-shortcut"),
      );
  const testRule = () => {
    setError("");
    setMatches(undefined);
    try {
      const page = httpUrl(sample.trim());
      if (!page) throw Error("Enter a full HTTP or HTTPS page URL.");
      const candidate = editor ? normalize(editor.value) : undefined;
      const rules = (settings?.active ?? []).filter(
        (rule) => rule.id !== editor?.id,
      );
      if (candidate) {
        const id = editor?.id ?? "draft";
        const index = settings?.rules.findIndex((rule) => rule.id === id) ?? -1;
        rules.splice(index < 0 ? rules.length : index, 0, { ...candidate, id });
      }
      const resourceUrl = resource.trim()
        ? httpUrl(resource.trim())
        : undefined;
      if (resource.trim() && !resourceUrl)
        throw Error("Enter a full HTTP or HTTPS resource URL.");
      setMatches(
        matchingPageRules(rules, page).filter(
          (rule) =>
            rule.action !== "block-script" ||
            !resourceUrl ||
            rule.detail === resourceUrl.href.split("#", 1)[0],
        ),
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not preview the rules.",
      );
    }
  };

  const ruleEditor = (
    <>
      <p>
        Control which sites open, which images load, and which scripts or
        elements appear.
      </p>
      <div className="settings-actions">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError("");
            setMessage("");
            void clearExplanations()
              .then(() => {
                setCacheRevision((revision) => revision + 1);
                setMessage("Saved script explanations cleared.");
              })
              .catch(() => {
                setError("Could not clear saved script explanations.");
              });
          }}
        >
          Clear saved script explanations
        </button>
        <button
          type="button"
          disabled={!settings || busy}
          onClick={() => {
            edit(null, initial);
          }}
        >
          Add rule
        </button>
        {!inspecting && source && httpUrl(source.url) && (
          <button type="button" onClick={openInspector}>
            Inspect page scripts
          </button>
        )}
        {source && httpUrl(source.url) && (
          <button
            id="dark-element-picker"
            type="button"
            disabled={!settings || busy}
            onClick={() =>
              void change(async () => {
                const detail = await chooseDarkElement(source);
                if (!detail) return;
                edit(null, {
                  ...initial,
                  action: "dark-element",
                  scope: "path",
                  source: source.url.split(/[?#]/, 1)[0] ?? "",
                  name: "Darken selected element",
                  detail,
                });
              }, "")
            }
          >
            Pick an element to darken
          </button>
        )}
        <label className="check">
          <Checkbox
            checked={settings?.markLinks ?? false}
            disabled={!settings || busy}
            onCheckedChange={(value) => {
              void change(
                () => port.mark(value === true),
                "Link marking updated.",
              );
            }}
          />
          Mark links to blocked sites
        </label>
      </div>
      {editor && draft && (
        <form
          id={
            request.startsWith("create-rule-") ||
            request.startsWith("edit-") ||
            request.startsWith("copy-")
              ? request
              : undefined
          }
          ref={ruleForm}
          aria-label="Page rule"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              const rule = normalize(draft);
              void change(async () => {
                await port.save(editor.id, rule, true);
                setEditor(undefined);
              }, "Page rule saved.");
            } catch (reason) {
              setError(
                reason instanceof Error
                  ? reason.message
                  : "Check the page rule.",
              );
            }
          }}
        >
          <fieldset disabled={busy}>
            <legend>{editor.id ? "Edit rule" : "New rule"}</legend>
            <label className="field">
              Rule name
              <Input
                required
                maxLength={120}
                value={draft.name}
                onChange={(event) => {
                  edit(editor.id, { ...draft, name: event.target.value });
                }}
              />
            </label>
            <label className="field">
              Action
              <Select
                aria-label="Rule action"
                options={Object.entries(pageActions)}
                value={draft.action}
                disabled={busy}
                onValueChange={(value) => {
                  const action = value as PageDraft["action"];
                  const scope =
                    action === "block-script"
                      ? "domain"
                      : (action === "block-site" ||
                            action === "remove-document-text" ||
                            action === "protect-shortcut") &&
                          draft.scope === "any"
                        ? "domain"
                        : draft.scope;
                  edit(editor.id, {
                    ...draft,
                    action,
                    scope,
                    subdomains: action === "block-script" || draft.subdomains,
                    detail: "",
                  });
                }}
              />
            </label>
            <p className="muted">{notes[draft.action]}</p>
            <RuleScopeFields
              value={draft}
              disabled={busy}
              options={scopeOptions}
              typeLabel="Page rule match type"
              addressLabel="Matching page URL"
              forceSubdomains={isScript}
              onChange={(field) => {
                edit(editor.id, {
                  ...draft,
                  ...field,
                  scope: (field.scope ?? draft.scope) as Draft["scope"],
                });
              }}
            />
            {(isScript ||
              draft.action === "hide-element" ||
              draft.action === "dark-element" ||
              draft.action === "protect-shortcut" ||
              draft.action === "block-site") && (
              <label className="field">
                {isScript
                  ? "Resource URL"
                  : draft.action === "protect-shortcut"
                    ? "Key combination"
                    : draft.action === "hide-element" ||
                        draft.action === "dark-element"
                      ? "CSS selector"
                      : "Block reason (optional)"}
                <Input
                  required={draft.action !== "block-site"}
                  maxLength={1024}
                  type={isScript ? "url" : "text"}
                  value={draft.detail}
                  onChange={(event) => {
                    edit(editor.id, { ...draft, detail: event.target.value });
                  }}
                />
              </label>
            )}
            {draft.action === "remove-document-text" && (
              <>
                <label className="field">
                  Exact document text to remove
                  <textarea
                    required
                    maxLength={262144}
                    rows={8}
                    value={draft.detail}
                    onChange={(event) => {
                      edit(editor.id, { ...draft, detail: event.target.value });
                    }}
                  />
                </label>
                <label className="check">
                  <Checkbox
                    checked={draft.reloadOnly === true}
                    disabled={busy}
                    onCheckedChange={(value) => {
                      edit(editor.id, {
                        ...draft,
                        reloadOnly: value === true ? true : undefined,
                      });
                    }}
                  />
                  Only when I reload with rules
                </label>
                <p className="muted">
                  Open Page scripts from the target tab and choose Reload with
                  rules. Browser Mods detaches after the response unless an
                  automatic rewrite rule still matches.
                </p>
              </>
            )}
            <label className="check">
              <Checkbox
                checked={draft.enabled}
                disabled={busy}
                onCheckedChange={(value) => {
                  edit(editor.id, { ...draft, enabled: value === true });
                }}
              />
              Enabled
            </label>
            <div className="settings-actions">
              <button type="submit">Save rule</button>
              <button
                type="button"
                onClick={() => {
                  setEditor(undefined);
                }}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}
      <p role="status">{message}</p>
      {error && <p role="alert">{error}</p>}
      {source &&
        settings?.rules.some(
          (rule) => rule.action === "remove-document-text",
        ) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setError("");
              void port
                .rewriteStatus(source.id)
                .then((status) => {
                  setMessage(
                    status.outcome ??
                      status.error ??
                      (status.ready
                        ? "Document rewriting is ready. Reload this tab to apply the rule."
                        : "Document rewriting is not attached to this tab."),
                  );
                })
                .catch(() => {
                  setError("Could not check document rewrite status.");
                });
            }}
          >
            Check document rewrite on this tab
          </button>
        )}
      {settings?.rules.map((rule, index) => {
        const active = settings.active.some((value) => value.id === rule.id);
        return (
          <div className="custom-row" key={rule.id}>
            <div>
              <strong>{rule.name}</strong>
              <div className="muted">
                {pageActions[rule.action]} · {rule.source || "All websites"} ·{" "}
                {rule.reloadOnly ? "On demand · " : ""}
                {active
                  ? "Active"
                  : rule.enabled
                    ? "Site access needed"
                    : "Off"}
              </div>
            </div>
            <div className="settings-actions">
              {rule.enabled && !active && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void change(
                      () => port.save(rule.id, rule, true),
                      "Site access updated.",
                    );
                  }}
                >
                  Allow access
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void change(
                    () =>
                      port.save(
                        rule.id,
                        { ...rule, enabled: !rule.enabled },
                        !rule.enabled,
                      ),
                    rule.enabled ? "Rule turned off." : "Rule turned on.",
                  );
                }}
              >
                {rule.enabled ? "Turn off" : "Turn on"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  edit(rule.id, {
                    ...rule,
                    exceptions: rule.exceptions.join(", "),
                  });
                }}
              >
                Edit
              </button>
              <button
                type="button"
                aria-label={`Move ${rule.name} up`}
                disabled={busy || index === 0}
                onClick={() => {
                  void change(() => port.move(rule.id, -1), "Rule moved.");
                }}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`Move ${rule.name} down`}
                disabled={busy || index === settings.rules.length - 1}
                onClick={() => {
                  void change(() => port.move(rule.id, 1), "Rule moved.");
                }}
              >
                ↓
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void change(() => port.remove(rule.id), "Rule removed.");
                }}
              >
                Remove
              </button>
            </div>
          </div>
        );
      })}
      <fieldset>
        <legend>Test a rule</legend>
        <p className="muted">
          Exact URLs include the query. Path prefixes match whole path segments.
          Both include the scheme and port and ignore fragments. More specific
          matches take precedence, with list order breaking ties.
        </p>
        <label className="field">
          Page URL to test
          <Input
            type="url"
            value={sample}
            onChange={(event) => {
              setSample(event.target.value);
              setMatches(undefined);
            }}
          />
        </label>
        {(isScript ||
          settings?.rules.some((rule) => rule.action === "block-script")) && (
          <label className="field">
            Resource URL to test (optional)
            <Input
              type="url"
              value={resource}
              onChange={(event) => {
                setResource(event.target.value);
                setMatches(undefined);
              }}
            />
          </label>
        )}
        <button type="button" onClick={testRule}>
          Test URL
        </button>
        <div role="status">
          {matches &&
            (matches.length ? (
              <ul>
                {matches.map((rule) => (
                  <li key={rule.id}>
                    <strong>{rule.name}</strong> · {pageActions[rule.action]} ·{" "}
                    {notes[rule.action]}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No enabled rule matches this address.</p>
            ))}
        </div>
      </fieldset>
    </>
  );

  return (
    <section
      className="workflow-settings"
      id="page-rules"
      tabIndex={-1}
      aria-label="Manage page rules"
    >
      {inspecting &&
        (source && httpUrl(source.url) ? (
          <ScriptInspector
            key={`${source.id}:${source.url}`}
            source={source}
            cacheRevision={cacheRevision}
            activeRules={settings?.active}
            reloadWithRules={
              matchingPageRules(
                settings?.active ?? [],
                new URL(source.url),
              ).some((rule) => rule.action === "remove-document-text")
                ? () => port.reloadWithRules(source)
                : undefined
            }
            editScriptScope={editScriptScope}
          />
        ) : (
          <p className="muted" id="page-scripts" tabIndex={-1}>
            Open Page scripts from the Browser Mods toolbar on a website.
          </p>
        ))}
      {inspecting && source && httpUrl(source.url) ? (
        <details ref={manageRules} className="settings-disclosure">
          <summary>Manage page rules</summary>
          {ruleEditor}
        </details>
      ) : (
        ruleEditor
      )}
    </section>
  );
}
