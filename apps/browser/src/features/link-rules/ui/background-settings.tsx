import { useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import { linkRulesOptions as port } from "../adapters/options";
import {
  backgroundHost,
  backgroundSitePattern,
  type BackgroundOpening,
} from "../domain/background";
import { allWebsites } from "../domain/rules";

export function BackgroundOpeningSettings({
  settings,
  grants,
}: {
  settings: BackgroundOpening;
  grants: ReadonlySet<string>;
}) {
  const [site, setSite] = useState("");
  const [mode, setMode] = useState("background");
  const [returnFocus, setReturnFocus] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function save(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not save the setting.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function allow(pattern: string) {
    if (
      !grants.has(pattern) &&
      !grants.has(allWebsites) &&
      !(await port.requestBackgroundAccess(pattern))
    )
      setNotice("Allow site access to apply this setting.");
  }

  return (
    <section aria-labelledby="background-opening-settings">
      <h3 id="background-opening-settings" tabIndex={-1}>
        Background tabs
      </h3>
      <p>
        Keep the current tab selected when a link on a website opens a new tab.
        Explicit link rules still take priority.
      </p>
      <label className="check">
        <Checkbox
          disabled={busy}
          checked={settings.enabled}
          onCheckedChange={(checked) =>
            void save(async () => {
              const enabled = checked === true;
              if (enabled) await allow(allWebsites);
              await port.saveBackground({ enabled });
            })
          }
        />
        Always open new-tab links in the background
      </label>
      {settings.enabled && !grants.has(allWebsites) && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void save(() => allow(allWebsites))}
        >
          Allow access to all sites
        </button>
      )}
      <form
        aria-label="Background tab site override"
        onSubmit={(event) => {
          event.preventDefault();
          void save(async () => {
            const host = backgroundHost(site);
            if (!host) throw Error("Enter a hostname such as example.com.");
            const background = mode === "background";
            if (background) await allow(backgroundSitePattern(host));
            await port.saveBackground({
              host,
              mode: background,
              returnFocus: background && returnFocus,
            });
            setSite("");
            setReturnFocus(false);
          });
        }}
      >
        <fieldset disabled={busy}>
          <legend>Site overrides</legend>
          <label className="field">
            Source site hostname
            <Input
              name="site"
              required
              maxLength={253}
              value={site}
              onChange={(event) => {
                setSite(event.target.value);
              }}
            />
          </label>
          <label className="field">
            Tab behavior
            <Select
              aria-label="Site tab behavior"
              value={mode}
              disabled={busy}
              options={[
                ["background", "Keep new tabs in the background"],
                ["normal", "Follow Chrome"],
              ]}
              onValueChange={setMode}
            />
          </label>
          {mode === "background" && (
            <>
              <label className="check">
                <Checkbox
                  checked={returnFocus}
                  onCheckedChange={(checked) => {
                    setReturnFocus(checked === true);
                  }}
                />
                Also return to this site after it opens a tab
              </label>
              <p className="muted">
                For sites that open tabs through JavaScript. The new tab may
                flash briefly before Chrome switches back.
              </p>
            </>
          )}
          <button type="submit">Save site override</button>
        </fieldset>
      </form>
      <ul className="custom-list">
        {settings.sites.map(({ host, background, returnFocus }) => (
          <li className="custom-row" key={host}>
            <span>
              {host} · {background ? "Background" : "Follow Chrome"}
              {returnFocus && " · Returns focus after opening"}
            </span>
            {background &&
              !grants.has(allWebsites) &&
              !grants.has(backgroundSitePattern(host)) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void save(() => allow(backgroundSitePattern(host)))
                  }
                >
                  Allow access to {host}
                </button>
              )}
            <button
              type="button"
              disabled={busy}
              aria-label={`Remove override for ${host}`}
              onClick={() =>
                void save(() => port.saveBackground({ host, mode: null }))
              }
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
