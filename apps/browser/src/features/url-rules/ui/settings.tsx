import { useRuleRequest } from "../../../ui/use-rule-request";
import { useEffect, useState } from "react";
import { httpUrl } from "../../../core/rules/scope";
import { Checkbox } from "../../../ui/checkbox";
import { RuleScopeFields } from "../../../ui/rule-scope-fields";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import { urlRulesOptions as port } from "../adapters/options";
import {
  matchingTitle,
  matchingFavicon,
  nextNavigationStep,
  orderedRules,
  normaliseRule,
  originPattern,
  previewNavigation,
  putNavigationRule,
  requiresSiteAccess,
  restoreExemptionMatcher,
  scopes,
  type NavigationRule,
  type NavigationRuleDraft,
  type UrlRuleRun,
  type UrlScope,
} from "../domain/rules";

type Draft = {
  kind: NavigationRuleDraft["kind"];
  title: string;
  iconUrl: string;
  scope: UrlScope;
  source: string;
  subdomains: boolean;
  exceptions: string;
  destination: string;
  query: "names" | "prefixes" | "all";
  names: string;
  keep: string;
  enabled: boolean;
  onActivate: boolean;
  linksOnly: boolean;
};
const empty: Draft = {
  kind: "redirect",
  title: "",
  iconUrl: "",
  scope: "prefix",
  source: "",
  subdomains: false,
  exceptions: "",
  destination: "",
  query: "names",
  names: "",
  keep: "",
  enabled: true,
  onActivate: false,
  linksOnly: false,
};
const tokens = (text: string) => text.split(/[\s,]+/).filter(Boolean);
const ruleLabels = {
  redirect: "Redirect rule",
  strip: "Query cleanup rule",
  title: "Tab title rule",
  favicon: "Favicon rule",
  loadOnRestore: "Restore exemption",
} satisfies Record<Draft["kind"], string>;

function asDraft(rule: NavigationRule): Draft {
  return {
    ...empty,
    ...rule,
    exceptions: rule.exceptions.join(", "),
    names: rule.kind === "strip" ? rule.names.join(", ") : "",
    keep: rule.kind === "strip" ? rule.keep.join(", ") : "",
    onActivate: rule.onActivate === true,
    linksOnly: rule.linksOnly === true,
  };
}

function validate(draft: Draft) {
  return normaliseRule({
    ...draft,
    exceptions: tokens(draft.exceptions),
    names: tokens(draft.names),
    keep: draft.query === "prefixes" ? [] : tokens(draft.keep),
  });
}

function runNotice({ started, queued, skipped }: UrlRuleRun) {
  const messages = [];
  if (started)
    messages.push(`Applied to ${started} ${started === 1 ? "tab" : "tabs"}.`);
  if (queued)
    messages.push(
      `Waiting to update ${queued} ${queued === 1 ? "tab" : "tabs"}.`,
    );
  if (skipped)
    messages.push(`Skipped ${skipped} ${skipped === 1 ? "tab" : "tabs"}.`);
  return messages.join(" ") || "No matching loaded tabs to update.";
}

export function UrlRulesSettings({
  request = "",
  site = "",
}: {
  request?: string;
  site?: string;
}) {
  const [state, setState] = useState<Awaited<ReturnType<typeof port.read>>>();
  const [editor, setEditor] = useState<{ id: string | null; draft: Draft }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sample, setSample] = useState("");
  const [sampleFromLink, setSampleFromLink] = useState(false);
  const linkTriggerAvailable = "sourceElement" in NavigateEvent.prototype;
  const [preview, setPreview] = useState<{
    before: string;
    after: string;
    iconUrl?: string | undefined;
    title?: string | undefined;
    loadOnRestore: boolean;
  }>();
  useEffect(() => {
    const kind = Object.keys(ruleLabels).find(
      (key) => request === "create-rule-" + key,
    ) as Draft["kind"] | undefined;
    if (kind)
      edit({
        id: null,
        draft: {
          ...empty,
          kind,
          source: site,
          scope: site
            ? "domain"
            : kind === "strip" || kind === "loadOnRestore"
              ? "domain"
              : empty.scope,
        },
      });
  }, [request, site]);
  useRuleRequest(
    request,
    state?.rules,
    (rule, id) => {
      edit({ id, draft: asDraft(rule) });
    },
    setError,
  );
  useEffect(() => {
    let mounted = true;
    void port.read().then(
      (value) => {
        if (mounted) setState(value);
      },
      () => {
        if (mounted) setError("Could not load URL rules.");
      },
    );
    return () => {
      mounted = false;
    };
  }, []);

  async function change(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setPreview(undefined);
    try {
      await task();
      setState(await port.read());
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not update URL rules.",
      );
    } finally {
      setBusy(false);
    }
  }

  function field<K extends keyof Draft>(key: K, value: Draft[K]) {
    setEditor(
      (current) =>
        current && { ...current, draft: { ...current.draft, [key]: value } },
    );
    setError("");
    setPreview(undefined);
  }

  function edit(next?: { id: string | null; draft: Draft }) {
    setEditor(next);
    setError("");
    setNotice("");
    setPreview(undefined);
  }

  async function save(id: string | null, rule: NavigationRuleDraft) {
    const granted =
      !rule.enabled ||
      !requiresSiteAccess(rule) ||
      state?.grants.has(originPattern(rule)) ||
      (await port.allow(rule).catch(() => false));
    await port.save(id, rule);
    setNotice(
      granted
        ? "URL rule saved."
        : "Rule saved. Allow site access to activate it.",
    );
  }

  function testExample() {
    setError("");
    setPreview(undefined);
    let rules = state?.rules ?? [];
    const draftId = editor?.id ?? "preview";
    if (editor) {
      const rule = validate(editor.draft);
      if (!rule) {
        setError("Complete the draft before previewing it.");
        return;
      }
      rules = putNavigationRule(rules, rule, draftId);
    }
    const available = rules.filter(
      (rule) =>
        rule.id === draftId ||
        !requiresSiteAccess(rule) ||
        state?.grants.has(originPattern(rule)),
    );
    const sampleUrl = httpUrl(sample.trim());
    const linkStep =
      sampleFromLink && sampleUrl
        ? nextNavigationStep(
            orderedRules(available).filter((rule) => rule.linksOnly),
            sampleUrl,
          )
        : undefined;
    const result = previewNavigation(available, linkStep?.href ?? sample);
    if (!result || result.loop) {
      setError(
        result?.loop
          ? "This address would enter a redirect loop."
          : "Enter a full HTTP or HTTPS address to preview.",
      );
      return;
    }
    const address = httpUrl(result.href);
    setPreview({
      before: sample.trim(),
      after: result.href,
      iconUrl: address && matchingFavicon(available, address),
      title: address && matchingTitle(available, address),
      loadOnRestore:
        !sampleFromLink &&
        !!sampleUrl &&
        restoreExemptionMatcher(available)(sampleUrl),
    });
  }

  const draft = editor?.draft;
  const hasNavigationTrigger =
    draft?.kind === "redirect" || draft?.kind === "strip";
  const scopeOptions = Object.entries(scopes).filter(
    ([key]) => key !== "any" || (draft?.kind === "strip" && !draft.linksOnly),
  );
  return (
    <section
      aria-label="Manage automatic URL rules"
      className="workflow-settings"
      id="url-rules"
      tabIndex={-1}
    >
      <p>
        Redirect matching addresses, remove query parameters, or customize tabs.
        Restore exemptions let matching pages load immediately when Pause
        restored tabs is enabled.
      </p>
      <p id="url-rule-open-tab-help" className="muted">
        Running a rule on a loaded tab opens the updated address in that tab.
      </p>
      <div className="settings-actions">
        <button
          type="button"
          disabled={busy || !state}
          onClick={() => {
            edit({ id: null, draft: empty });
          }}
        >
          Add redirect
        </button>
        <button
          type="button"
          disabled={busy || !state}
          onClick={() => {
            edit({
              id: null,
              draft: { ...empty, kind: "strip", scope: "domain" },
            });
          }}
        >
          Add query cleanup
        </button>
        <button
          type="button"
          disabled={busy || !state}
          onClick={() => {
            edit({ id: null, draft: { ...empty, kind: "title" } });
          }}
        >
          Add tab title rule
        </button>
        <button
          type="button"
          disabled={busy || !state}
          onClick={() => {
            edit({ id: null, draft: { ...empty, kind: "favicon" } });
          }}
        >
          Add favicon rule
        </button>
        <button
          type="button"
          disabled={busy || !state}
          onClick={() => {
            edit({
              id: null,
              draft: { ...empty, kind: "loadOnRestore", scope: "domain" },
            });
          }}
        >
          Add restore exemption
        </button>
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
          aria-label={ruleLabels[draft.kind]}
          onSubmit={(event) => {
            event.preventDefault();
            const rule = validate(draft);
            if (!rule) {
              setError(
                draft.kind === "favicon"
                  ? "Check the matching address and enter a full HTTP or HTTPS image URL."
                  : draft.kind === "loadOnRestore"
                    ? "Enter a matching domain or a full HTTP or HTTPS URL."
                    : "Check the site, URL and parameter names. Use a full URL for an exact or prefix match.",
              );
              return;
            }
            void change(async () => {
              await save(editor.id, rule);
              setEditor(undefined);
            });
          }}
        >
          <fieldset disabled={busy}>
            <legend>
              {editor.id ? "Edit" : "New"}{" "}
              {ruleLabels[draft.kind].toLowerCase()}
            </legend>
            <RuleScopeFields
              typeLabel="URL rule match type"
              addressLabel="Matching URL"
              options={scopeOptions}
              value={draft}
              disabled={busy}
              onChange={(change) => {
                setEditor(
                  (current) =>
                    current && {
                      ...current,
                      draft: {
                        ...current.draft,
                        ...change,
                        scope: (change.scope ??
                          current.draft.scope) as UrlScope,
                      },
                    },
                );
                setError("");
                setPreview(undefined);
              }}
            />
            {draft.kind === "title" ? (
              <label className="field">
                Tab title
                <Input
                  required
                  maxLength={240}
                  value={draft.title}
                  onChange={(event) => {
                    field("title", event.currentTarget.value);
                  }}
                />
              </label>
            ) : draft.kind === "favicon" ? (
              <label className="field">
                Favicon image URL
                <Input
                  type="url"
                  required
                  maxLength={2048}
                  value={draft.iconUrl}
                  onChange={(event) => {
                    field("iconUrl", event.currentTarget.value);
                  }}
                />
                <small>
                  Use a direct image URL that the matching site allows.
                </small>
              </label>
            ) : draft.kind === "redirect" ? (
              <label className="field">
                Destination URL
                <Input
                  name="destination"
                  type="url"
                  required
                  maxLength={2048}
                  value={draft.destination}
                  onChange={(event) => {
                    field("destination", event.target.value);
                  }}
                />
              </label>
            ) : draft.kind === "strip" ? (
              <>
                <label className="field">
                  Remove
                  <Select
                    aria-label="Query cleanup mode"
                    value={draft.query}
                    options={[
                      ["names", "Named parameters"],
                      ["prefixes", "Parameter prefixes"],
                      ["all", "Entire query string"],
                    ]}
                    disabled={busy}
                    onValueChange={(value) => {
                      if (
                        value === "names" ||
                        value === "prefixes" ||
                        value === "all"
                      )
                        field("query", value);
                    }}
                  />
                </label>
                {draft.query !== "all" && (
                  <>
                    <label className="field">
                      {draft.query === "prefixes"
                        ? "Parameter prefixes to remove"
                        : "Parameter names to remove"}
                      <Input
                        name="parameters"
                        required
                        placeholder={
                          draft.query === "prefixes"
                            ? "utm_, tracking_"
                            : "utm_source, utm_campaign"
                        }
                        value={draft.names}
                        onChange={(event) => {
                          field("names", event.target.value);
                        }}
                      />
                    </label>
                    {draft.query === "names" && (
                      <label className="field">
                        Parameter names to keep
                        <Input
                          name="keep"
                          value={draft.keep}
                          onChange={(event) => {
                            field("keep", event.target.value);
                          }}
                        />
                      </label>
                    )}
                  </>
                )}
              </>
            ) : null}
            <label className="check">
              <Checkbox
                disabled={busy}
                checked={draft.enabled}
                onCheckedChange={(value) => {
                  field("enabled", value === true);
                }}
              />
              Enable this rule
            </label>
            {hasNavigationTrigger && (
              <label className="field">
                Run this rule
                <Select
                  aria-label="Run this rule"
                  value={draft.linksOnly ? "link" : "navigation"}
                  options={[
                    ["navigation", "On navigation"],
                    ["link", "On same-site links only"],
                  ]}
                  onValueChange={(value) => {
                    setEditor(
                      (current) =>
                        current && {
                          ...current,
                          draft: {
                            ...current.draft,
                            linksOnly: value === "link",
                            scope:
                              value === "link" && current.draft.scope === "any"
                                ? "domain"
                                : current.draft.scope,
                          },
                        },
                    );
                    setPreview(undefined);
                  }}
                />
                {draft.linksOnly && (
                  <small className="muted">
                    {linkTriggerAvailable
                      ? "Applies to ordinary links that open in the same tab from a page on the same site."
                      : "This trigger requires Chrome 135 or later."}
                  </small>
                )}
              </label>
            )}
            {hasNavigationTrigger && !draft.linksOnly && (
              <label className="check">
                <Checkbox
                  aria-describedby="url-rule-open-tab-help"
                  disabled={busy}
                  checked={draft.onActivate}
                  onCheckedChange={(value) => {
                    field("onActivate", value === true);
                  }}
                />
                Also run when a loaded tab becomes active
              </label>
            )}
            <div className="settings-actions">
              <button type="submit">Save URL rule</button>
              <button
                type="button"
                onClick={() => {
                  edit();
                }}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}
      <form
        aria-label="Preview a URL rule"
        onSubmit={(event) => {
          event.preventDefault();
          testExample();
        }}
      >
        <label className="field">
          Example URL
          <Input
            name="preview"
            type="url"
            maxLength={16000}
            value={sample}
            required
            onChange={(event) => {
              setSample(event.target.value);
              setPreview(undefined);
            }}
          />
        </label>
        <label className="check">
          <Checkbox
            checked={sampleFromLink}
            onCheckedChange={(value) => {
              setSampleFromLink(value === true);
              setPreview(undefined);
            }}
          />
          Preview a click from the same site
        </label>
        <button type="submit">Preview URL result</button>
      </form>
      {preview && (
        <dl className="url-rule-preview" aria-live="polite">
          <dt>Before</dt>
          <dd>{preview.before}</dd>
          <dt>After</dt>
          <dd>{preview.after}</dd>
          {preview.iconUrl && (
            <>
              <dt>Favicon</dt>
              <dd>{preview.iconUrl}</dd>
            </>
          )}
          {preview.title && (
            <>
              <dt>Tab title</dt>
              <dd>{preview.title}</dd>
            </>
          )}
          {preview.loadOnRestore && (
            <>
              <dt>On restore</dt>
              <dd>Load immediately</dd>
            </>
          )}
        </dl>
      )}
      {error && <p role="alert">{error}</p>}
      <div role="status">{notice && <p>{notice}</p>}</div>
      {state && !state.rules.length && (
        <p className="muted">No URL rules yet.</p>
      )}
      <ul className="custom-list">
        {state?.rules.map((rule) => {
          const needsSiteAccess = requiresSiteAccess(rule);
          const active =
            rule.enabled &&
            (!needsSiteAccess || state.grants.has(originPattern(rule)));
          const label = rule.source || "All websites";
          return (
            <li className="custom-row url-rule-row" key={rule.id}>
              <span>
                <strong>{label}</strong>
                <small>
                  {rule.kind === "title"
                    ? `Tab title: ${rule.title}`
                    : rule.kind === "favicon"
                      ? `Favicon: ${rule.iconUrl}`
                      : rule.kind === "redirect"
                        ? `Redirect to ${rule.destination}`
                        : rule.kind === "loadOnRestore"
                          ? "Load immediately on restore"
                          : rule.query === "all"
                            ? "Remove the entire query"
                            : rule.query === "prefixes"
                              ? `Remove parameters starting with ${rule.names.join(", ")}`
                              : `Remove ${rule.names.filter((name) => !rule.keep.includes(name)).join(", ")}`}
                </small>
                {(!active || needsSiteAccess) && (
                  <small>
                    {active
                      ? rule.linksOnly
                        ? linkTriggerAvailable
                          ? "On same-site links only"
                          : "Requires Chrome 135"
                        : rule.onActivate
                          ? "On navigation and tab activation"
                          : "On navigation"
                      : rule.enabled
                        ? "Site access needed"
                        : "Disabled"}
                  </small>
                )}
              </span>
              <div className="settings-actions">
                {active &&
                  (rule.kind === "redirect" || rule.kind === "strip") &&
                  !rule.linksOnly && (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Run on open tabs for ${label}`}
                      aria-describedby="url-rule-open-tab-help"
                      onClick={() =>
                        void change(async () => {
                          setNotice(runNotice(await port.run(rule.id)));
                        })
                      }
                    >
                      Run on open tabs
                    </button>
                  )}
                {needsSiteAccess && rule.enabled && !active && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void change(async () => {
                        if (!(await port.allow(rule)))
                          throw Error("Site access was declined.");
                      })
                    }
                  >
                    Allow site access
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Edit ${label}`}
                  onClick={() => {
                    edit({ id: rule.id, draft: asDraft(rule) });
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`${rule.enabled ? "Disable" : "Enable"} ${label}`}
                  onClick={() =>
                    void change(() =>
                      save(rule.id, { ...rule, enabled: !rule.enabled }),
                    )
                  }
                >
                  {rule.enabled ? "Disable" : "Enable"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove ${label}`}
                  onClick={() => void change(() => port.remove(rule.id))}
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
