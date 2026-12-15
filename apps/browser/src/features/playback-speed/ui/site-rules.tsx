import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import {
  maxSiteRules,
  mergeRules,
  normalizePattern,
  ruleId,
  validRate,
  type SiteRule,
} from "../domain/settings";
import {
  playbackAccess,
  requestPlaybackAccess,
  watchPlaybackAccess,
} from "../adapters/options";

export const modeLabels = {
  exclude: "Exclude",
  allow: "Allow",
  speed: "Site speed",
};

export function PlaybackSiteRules({
  rules,
  busy,
  save,
}: {
  rules: SiteRule[];
  busy: boolean;
  save: (rules: SiteRule[]) => Promise<boolean>;
}) {
  const [pattern, setPattern] = useState("");
  const [mode, setMode] = useState<SiteRule["mode"]>("exclude");
  const [subdomains, setSubdomains] = useState(false);
  const [rate, setRate] = useState("");
  const [lock, setLock] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [bulk, setBulk] = useState("");
  const [preview, setPreview] = useState<SiteRule[]>();
  const [notice, setNotice] = useState("");
  const [access, setAccess] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let active = true;
    let revision = 0;
    const read = () => {
      const requested = ++revision;
      void Promise.all(
        rules
          .filter((rule) => !rule.disabled && rule.mode === "allow")
          .map(
            async (rule) => [ruleId(rule), await playbackAccess(rule)] as const,
          ),
      )
        .then((entries) => {
          if (active && requested === revision)
            setAccess(Object.fromEntries(entries));
        })
        .catch(() => {});
    };
    const unwatch = watchPlaybackAccess(read);
    read();
    return () => {
      active = false;
      unwatch();
    };
  }, [rules]);

  function reset() {
    setEditing(undefined);
    setPattern("");
    setMode("exclude");
    setRate("");
    setSubdomains(false);
    setLock(false);
  }

  async function apply(next: SiteRule[]) {
    if (next.length > maxSiteRules) {
      setNotice(`Keep up to ${maxSiteRules} site rules in this profile.`);
      return false;
    }
    setNotice("");
    return save(next);
  }

  function edit(rule: SiteRule) {
    setEditing(ruleId(rule));
    setPattern(rule.pattern);
    setMode(rule.mode);
    setRate(rule.rate?.toString() ?? "");
    setSubdomains(rule.subdomains);
    setLock(rule.lock === true);
    document.getElementById("playback-site-pattern")?.focus();
  }

  function previewBulk() {
    const entered = [
      ...new Set(
        bulk
          .split(/[\n,]+/)
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    ];
    if (!entered.length || entered.length > maxSiteRules) {
      setNotice(
        `Enter between 1 and ${maxSiteRules} hostnames or URL prefixes.`,
      );
      return;
    }
    const items: SiteRule[] = [];
    for (const value of entered) {
      const pattern = normalizePattern(value);
      if (!pattern) {
        setNotice(`Check the pattern “${value.slice(0, 80)}”.`);
        return;
      }
      items.push({ pattern, subdomains: false, mode: "exclude" });
    }
    setPreview(mergeRules([], items));
    setNotice("");
  }

  return (
    <section aria-label="Playback site rules" id="playback-site-rules">
      <h3>Site rules</h3>
      <p className="muted">
        Use a hostname or a URL prefix such as https://example.com/lessons.
        Allow entries activate sites in whitelist mode. Exclusions take
        precedence in both modes.
      </p>
      <fieldset disabled={busy}>
        <legend>{editing ? "Edit site rule" : "Add a site rule"}</legend>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const normalized = normalizePattern(pattern);
            const speed = Number(rate);
            if (
              !normalized ||
              (mode !== "exclude" &&
                (mode === "speed" || rate.trim()) &&
                !validRate(speed))
            ) {
              setNotice(
                "Enter a valid hostname or URL prefix and a speed from 0.07× to 16×.",
              );
              return;
            }
            const rule: SiteRule = {
              pattern: normalized,
              ...(rules.find((entry) => ruleId(entry) === editing)
                ?.disabled && { disabled: true }),
              subdomains,
              mode,
              ...(mode !== "exclude" && rate.trim() && { rate: speed }),
              ...(mode !== "exclude" && lock && { lock: true }),
            };
            const next = mergeRules(
              rules.filter((entry) => ruleId(entry) !== editing),
              [rule],
            );
            void apply(next).then((ok) => {
              if (ok) reset();
            });
          }}
        >
          <div className="playback-grid">
            <label className="field" htmlFor="playback-site-pattern">
              Hostname or URL prefix
              <Input
                id="playback-site-pattern"
                placeholder="example.com"
                required
                maxLength={500}
                value={pattern}
                onChange={(event) => {
                  setPattern(event.target.value);
                }}
              />
            </label>
            <div className="field">
              <label htmlFor="playback-rule-mode">Rule</label>
              <Select
                id="playback-rule-mode"
                value={mode}
                options={Object.entries(modeLabels)}
                onValueChange={(value) => {
                  if (
                    value === "allow" ||
                    value === "exclude" ||
                    value === "speed"
                  )
                    setMode(value);
                }}
              />
            </div>
            {mode !== "exclude" && (
              <label className="field">
                Site speed{mode === "allow" ? " (optional)" : ""}
                <Input
                  type="number"
                  min="0.07"
                  max="16"
                  step="any"
                  value={rate}
                  onChange={(event) => {
                    setRate(event.target.value);
                  }}
                  required={mode === "speed"}
                />
              </label>
            )}
          </div>
          <label className="check">
            <Checkbox
              checked={subdomains}
              onCheckedChange={(value) => {
                setSubdomains(value === true);
              }}
            />{" "}
            Include subdomains
          </label>
          {mode !== "exclude" && (
            <label className="check">
              <Checkbox
                checked={lock}
                onCheckedChange={(value) => {
                  setLock(value === true);
                }}
              />{" "}
              Keep chosen speed if the player resets to 1×
            </label>
          )}
          <div className="playback-buttons">
            <button type="submit">{editing ? "Save rule" : "Add rule"}</button>
            {editing && (
              <button type="button" onClick={reset}>
                Cancel edit
              </button>
            )}
          </div>
        </form>
      </fieldset>
      {rules.length > 0 && (
        <ul className="playback-rule-list">
          {rules.map((rule) => (
            <li key={ruleId(rule)}>
              <div>
                <strong>{rule.pattern}</strong>
                <small>
                  {modeLabels[rule.mode]}
                  {rule.disabled ? " · disabled" : ""}
                  {rule.subdomains ? " · includes subdomains" : ""}
                  {rule.rate !== undefined ? ` · ${rule.rate}×` : ""}
                  {rule.lock ? " · keep speed" : ""}
                </small>
              </div>
              <div className="playback-buttons">
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`${rule.disabled ? "Enable" : "Disable"} ${modeLabels[rule.mode]} rule for ${rule.pattern}`}
                  onClick={() => {
                    void apply(
                      rules.map((entry) =>
                        entry === rule
                          ? { ...entry, disabled: !entry.disabled }
                          : entry,
                      ),
                    );
                  }}
                >
                  {rule.disabled ? "Enable" : "Disable"}
                </button>
                {!rule.disabled &&
                  rule.mode === "allow" &&
                  access[ruleId(rule)] === false && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void requestPlaybackAccess(rule)
                          .then((ok) => {
                            setNotice(ok ? "" : "Website access was declined.");
                          })
                          .catch(() => {
                            setNotice("Could not grant website access.");
                          });
                      }}
                    >
                      Grant access
                    </button>
                  )}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Edit ${rule.pattern} ${modeLabels[rule.mode]} rule`}
                  onClick={() => {
                    edit(rule);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove ${rule.pattern} ${modeLabels[rule.mode]} rule`}
                  onClick={() =>
                    void apply(
                      rules.filter((entry) => ruleId(entry) !== ruleId(rule)),
                    ).then((ok) => {
                      if (ok && editing === ruleId(rule)) reset();
                    })
                  }
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <details>
        <summary>Paste exclusions</summary>
        <label className="field">
          Hostnames or URL prefixes, one per line
          <textarea
            value={bulk}
            rows={5}
            maxLength={30_000}
            onChange={(event) => {
              setBulk(event.target.value);
              setPreview(undefined);
            }}
          />
        </label>
        <button type="button" disabled={busy} onClick={previewBulk}>
          Preview exclusions
        </button>
        {preview && (
          <div className="playback-import-preview">
            <p>{preview.length} exclusions ready to add.</p>
            <ul>
              {preview.map((rule) => (
                <li key={ruleId(rule)}>{rule.pattern}</li>
              ))}
            </ul>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void apply(mergeRules(rules, preview)).then((ok) => {
                  if (ok) {
                    setPreview(undefined);
                    setBulk("");
                  }
                });
              }}
            >
              Add exclusions
            </button>
          </div>
        )}
      </details>
      {notice && <p role="alert">{notice}</p>}
    </section>
  );
}
