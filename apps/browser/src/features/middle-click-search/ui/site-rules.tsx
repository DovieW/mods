import { useState } from "react";
import { RuleScopeFields } from "../../../ui/rule-scope-fields";
import { Select } from "../../../ui/select";
import { Input } from "../../../ui/input";
import {
  engines,
  maxSearchSiteRules,
  normalizeSearchSiteRule,
  searchSiteModes,
  validTemplate,
  type SearchSiteRule,
} from "../domain/search";

const scopes = [
  ["domain", "Domain"],
  ["path", "Path prefix"],
  ["exact", "Exact URL"],
] as const;

type Draft = Omit<SearchSiteRule, "exceptions"> & {
  exceptions: string;
  custom: boolean;
};
const labels = Object.fromEntries(searchSiteModes);
const engineChoices = [
  ["default", "Use my default search engine"],
  ...Object.entries(engines).map(([name, url]) => [url, name] as const),
  ["custom", "Custom search URL"],
] as const;

export function MiddleClickSiteRules({
  rules,
  disabled,
  save,
}: {
  rules: SearchSiteRule[];
  disabled: boolean;
  save: (rules: SearchSiteRule[]) => Promise<boolean>;
}) {
  const [editing, edit] = useState<Draft>();
  const [error, setError] = useState("");
  function update(draft: Draft, changes: Partial<Draft>) {
    edit({ ...draft, ...changes });
    setError("");
  }
  return (
    <section aria-labelledby="middle-click-site-rules">
      <h3 id="middle-click-site-rules" tabIndex={-1}>
        Site rules
      </h3>
      <p className="muted">
        Override the search engine or tab behavior for a page or frame where you
        middle-click.
      </p>
      {rules.length > 0 && (
        <ul className="custom-list">
          {rules.map((rule) => (
            <li key={rule.id} className="custom-row">
              <span>
                <strong>{rule.source}</strong>
                <small className="rule-meta">{labels[rule.mode]}</small>
              </span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Edit rule for ${rule.source}`}
                onClick={() => {
                  edit({
                    ...rule,
                    exceptions: rule.exceptions.join(", "),
                    custom:
                      !!rule.template &&
                      !Object.values<string>(engines).includes(rule.template),
                  });
                  setError("");
                }}
              >
                Edit
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Remove rule for ${rule.source}`}
                onClick={() =>
                  void save(rules.filter(({ id }) => id !== rule.id)).then(
                    (saved) => {
                      if (saved && editing?.id === rule.id) edit(undefined);
                    },
                  )
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <form
          aria-label="Edit middle-click site rule"
          className="workflow-settings"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              editing.mode !== "native" &&
              editing.custom &&
              !validTemplate(editing.template.trim())
            ) {
              setError(
                "Enter an HTTP or HTTPS search URL containing %s for the selected text.",
              );
              return;
            }
            const rule = normalizeSearchSiteRule({
              ...editing,
              template:
                editing.mode === "native" ? "" : editing.template.trim(),
              exceptions: editing.exceptions.split(/[\s,]+/).filter(Boolean),
            });
            if (!rule) {
              setError(
                "Enter a valid site or web address and check the excluded domains.",
              );
              return;
            }
            const next = rules.some(({ id }) => id === rule.id)
              ? rules.map((previous) =>
                  previous.id === rule.id ? rule : previous,
                )
              : [...rules, rule];
            void save(next).then((saved) => {
              if (saved) edit(undefined);
            });
          }}
        >
          <fieldset disabled={disabled}>
            <legend>Middle-click site rule</legend>
            <RuleScopeFields
              value={editing}
              addressLabel="Page URL"
              typeLabel="Middle-click rule match type"
              options={scopes}
              disabled={disabled}
              onChange={(changes) => {
                update(editing, changes);
              }}
            />
            <label className="field">
              Middle-click behavior
              <Select
                aria-label="Middle-click behavior"
                value={editing.mode}
                options={searchSiteModes}
                onValueChange={(value) => {
                  const mode = searchSiteModes.find(
                    ([id]) => id === value,
                  )?.[0];
                  if (mode) update(editing, { mode });
                }}
              />
            </label>
            {editing.mode !== "native" && (
              <label className="field">
                Site search engine
                <Select
                  aria-label="Site search engine"
                  value={
                    editing.custom ? "custom" : editing.template || "default"
                  }
                  options={engineChoices}
                  disabled={disabled}
                  onValueChange={(template) => {
                    const custom = template === "custom";
                    update(editing, {
                      custom,
                      template:
                        custom || template === "default" ? "" : template,
                    });
                  }}
                />
              </label>
            )}
            {editing.mode !== "native" && editing.custom && (
              <label className="field">
                Site search URL
                <Input
                  type="url"
                  required
                  value={editing.template}
                  placeholder="https://example.com/search?q=%s"
                  onChange={(event) => {
                    update(editing, { template: event.currentTarget.value });
                  }}
                />
              </label>
            )}
            <div className="settings-actions">
              <button type="submit">Save site rule</button>
              <button
                type="button"
                onClick={() => {
                  edit(undefined);
                  setError("");
                }}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      ) : (
        <button
          type="button"
          disabled={disabled || rules.length >= maxSearchSiteRules}
          onClick={() => {
            edit({
              id: crypto.randomUUID(),
              scope: "domain",
              source: "",
              subdomains: false,
              exceptions: "",
              template: "",
              custom: false,
              mode: "inherit",
            });
          }}
        >
          Add site rule
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
