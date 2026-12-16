import { useState } from "react";
import { manageAutomaticRule } from "../adapters/automatic-settings";

export function AutomaticRules({
  sites,
  disabled,
}: {
  sites: string[];
  disabled: boolean;
}) {
  const [query, search] = useState("");
  const [count, show] = useState(20);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const matches = query
    ? sites.filter((site) => site.includes(query.toLowerCase().trim()))
    : sites;
  async function change(site: string, action: "always" | "never" | "forget") {
    wait(true);
    fail("");
    try {
      await manageAutomaticRule(site, action);
    } catch {
      fail(
        "Couldn’t update this rule. Check the manual site lists and try again.",
      );
    } finally {
      wait(false);
    }
  }
  return (
    <fieldset id="dark-automatic" disabled={disabled || busy}>
      <legend>Automatic rules ({sites.length})</legend>
      <p className="muted">
        Browser Mods learns exact hostnames on this device after darkening a
        page. Always and Never save a manual choice in this profile. Forget lets
        the next visit decide again.
      </p>
      {sites.length > 0 && (
        <>
          <input
            type="search"
            aria-label="Find an automatic rule"
            placeholder="Find a hostname"
            value={query}
            onChange={(e) => {
              search(e.currentTarget.value);
              show(20);
            }}
          />
          <div className="shade-list">
            {matches.slice(0, count).map((site) => (
              <div className="shade-row" key={site}>
                <span>
                  {site}
                  <small>Automatic · On this device</small>
                </span>
                <button
                  aria-label={"Always darken " + site}
                  onClick={() => void change(site, "always")}
                >
                  Always
                </button>
                <button
                  aria-label={"Never darken " + site}
                  onClick={() => void change(site, "never")}
                >
                  Never
                </button>
                <button
                  aria-label={"Forget " + site}
                  onClick={() => void change(site, "forget")}
                >
                  Forget
                </button>
              </div>
            ))}
            {!matches.length && <p>No matching hostnames.</p>}
            {matches.length > count && (
              <button
                onClick={() => {
                  show(count + 20);
                }}
              >
                Show more
              </button>
            )}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
