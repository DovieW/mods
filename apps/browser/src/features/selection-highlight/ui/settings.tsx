import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { highlightOptions as port } from "../adapters/options";
import {
  highlightPatterns,
  parseHighlightSettings,
  readHighlightSettings,
  type HighlightSettings,
} from "../domain/settings";

const split = (value: string) => value.split(/[\s,]+/).filter(Boolean);

export function SelectionHighlightSettings() {
  const [settings, setSettings] = useState<HighlightSettings>(() =>
    readHighlightSettings(undefined),
  );
  const [hosts, setHosts] = useState("");
  const [excluded, setExcluded] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    void port.read().then(
      (value) => {
        if (!mounted) return;
        setSettings(value.settings);
        setHosts(value.settings.hosts.join(", "));
        setExcluded(value.settings.excluded.join(", "));
        setReady(true);
        if (
          highlightPatterns(value.settings).some(
            (origin) => !value.grants.includes(origin),
          )
        )
          setStatus(
            "Save and allow access to enable highlighting on the remaining sites.",
          );
      },
      () => {
        if (mounted)
          setError("Could not load selection highlighting settings.");
      },
    );
    return () => {
      mounted = false;
    };
  }, []);

  async function save() {
    if (busy) return;
    setError("");
    setStatus("");
    const next = parseHighlightSettings({
      ...settings,
      hosts: split(hosts),
      excluded: split(excluded),
    });
    if (!next) {
      setError(
        "Enter up to 32 hostnames in each list. Enable all websites or add at least one site to highlight text.",
      );
      return;
    }
    setBusy(true);
    try {
      const value = await port.save(next);
      const missing = highlightPatterns(value.settings).some(
        (origin) => !value.grants.includes(origin),
      );
      setStatus(
        missing
          ? "Settings saved. Save again and allow access to the missing sites."
          : next.enabled
            ? "Settings saved. Selection highlighting applies on newly opened and reloaded pages."
            : "Selection highlighting disabled.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not save selection highlighting.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="selection-highlight-settings">
      <h3 id="selection-highlight-settings" tabIndex={-1}>
        Selection highlighting
      </h3>
      <p>
        Select text on an allowed page to highlight matching text on that page.
      </p>
      <form
        aria-label="Selection highlighting options"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={!ready || busy}>
          <legend>Highlight matches</legend>
          <label className="check">
            <Checkbox
              disabled={!ready || busy}
              checked={settings.enabled}
              onCheckedChange={(checked) => {
                setSettings({ ...settings, enabled: checked === true });
              }}
            />
            Enable selection highlighting
          </label>
          <label className="check">
            <Checkbox
              disabled={!ready || busy}
              checked={settings.allSites}
              onCheckedChange={(checked) => {
                setSettings({ ...settings, allSites: checked === true });
              }}
            />
            Enable on all websites
          </label>
          {!settings.allSites && (
            <label className="field">
              Sites to highlight on
              <Input
                name="hosts"
                placeholder="example.com, docs.example.net"
                value={hosts}
                onChange={(event) => {
                  setHosts(event.target.value);
                }}
              />
            </label>
          )}
          <label className="field">
            Sites to skip
            <Input
              name="excluded"
              value={excluded}
              onChange={(event) => {
                setExcluded(event.target.value);
              }}
            />
          </label>
          <label className="check">
            <Checkbox
              disabled={!ready || busy}
              checked={settings.caseSensitive}
              onCheckedChange={(checked) => {
                setSettings({ ...settings, caseSensitive: checked === true });
              }}
            />
            Match case
          </label>
          <label className="check">
            <Checkbox
              disabled={!ready || busy}
              checked={settings.wholeWord}
              onCheckedChange={(checked) => {
                setSettings({ ...settings, wholeWord: checked === true });
              }}
            />
            Match whole words
          </label>
          <button type="submit">Save highlighting settings</button>
        </fieldset>
      </form>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
