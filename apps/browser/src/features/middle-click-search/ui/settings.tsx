import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import {
  loadSettings,
  requestSiteAccess,
  saveSettings,
} from "../adapters/options";
import { defaults, engines, validTemplate } from "../domain/search";
import { MiddleClickSiteRules } from "./site-rules";

export function MiddleClickSearchSettings() {
  const [settings, setSettings] = useState<typeof defaults>();
  const [access, setAccess] = useState(false);
  const [custom, setCustom] = useState("");
  const [customSelected, selectCustom] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void loadSettings()
      .then(({ settings, access }) => {
        if (!active) return;
        setSettings(settings);
        setAccess(access);
        if (!Object.values(engines).some((url) => url === settings.template)) {
          setCustom(settings.template);
          selectCustom(true);
        }
      })
      .catch(() => {
        if (active) setError("Could not read middle-click search settings.");
      });
    return () => {
      active = false;
    };
  }, []);

  async function update(next: NonNullable<typeof settings>, grant = false) {
    setBusy(true);
    setError("");
    try {
      if (grant) {
        if (!(await requestSiteAccess()))
          throw Error("Website access was declined.");
        setAccess(true);
      }
      await saveSettings(next);
      setSettings(next);
      return true;
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not save settings.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Middle-click search settings">
      <p>
        Highlight text on a webpage and middle-click to search. Hold Ctrl or ⌘
        to reverse whether the new tab takes focus.
      </p>
      {settings && (
        <>
          <label className="check">
            <Checkbox
              checked={settings.enabled}
              disabled={busy}
              onCheckedChange={(checked) => {
                void update(
                  { ...settings, enabled: checked === true },
                  checked === true && !access,
                );
              }}
            />
            Enable middle-click search
          </label>
          {settings.enabled && !access && (
            <button disabled={busy} onClick={() => void update(settings, true)}>
              Allow website access
            </button>
          )}
          <label className="field">
            Search engine
            <Select
              aria-label="Search engine"
              disabled={busy}
              options={[
                ...Object.entries(engines).map(
                  ([name, url]) => [url, name] as const,
                ),
                ["custom", "Custom search URL"],
              ]}
              value={customSelected ? "custom" : settings.template}
              onValueChange={(template) => {
                selectCustom(template === "custom");
                if (template !== "custom")
                  void update({ ...settings, template });
              }}
            />
          </label>
          {customSelected && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (validTemplate(custom.trim()))
                  void update({ ...settings, template: custom.trim() });
              }}
            >
              <label className="field">
                Custom search URL
                <Input
                  value={custom}
                  placeholder="https://example.com/search?q=%s"
                  maxLength={1000}
                  onChange={(event) => {
                    setCustom(event.target.value);
                  }}
                />
              </label>
              <p className="muted">Use %s where the search terms should go.</p>
              <button disabled={busy || !validTemplate(custom.trim())}>
                Save search URL
              </button>
            </form>
          )}
          <label className="check">
            <Checkbox
              checked={settings.foreground}
              disabled={busy}
              onCheckedChange={(checked) => {
                void update({ ...settings, foreground: checked === true });
              }}
            />
            Switch to the search result tab
          </label>
          <label className="check">
            <Checkbox
              checked={settings.alwaysSearch}
              disabled={busy}
              onCheckedChange={(checked) => {
                void update({ ...settings, alwaysSearch: checked === true });
              }}
            />
            Search selected web addresses instead of opening them
          </label>
          <label className="check">
            <Checkbox
              checked={!settings.clearSelection}
              disabled={busy}
              onCheckedChange={(checked) => {
                void update({ ...settings, clearSelection: checked !== true });
              }}
            />
            Keep text highlighted after searching
          </label>
          <MiddleClickSiteRules
            rules={settings.rules}
            disabled={busy}
            save={(rules) => update({ ...settings, rules })}
          />
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
