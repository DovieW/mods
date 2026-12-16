import { unruledSites } from "../domain/learned";
import { loadRepairs, saveRepairs } from "../adapters/repairs";
import { Appearance } from "./appearance";
import type { Preferences } from "../domain/theme";
import { readAppearance } from "../adapters/automatic-settings";
import { useEffect, useState } from "react";
import { OptionalSetting } from "../../../ui/optional-setting";
import { darkReaderMenuEnabled, setDarkReaderMenu } from "../adapters/menu";
import {
  automaticRules,
  forcedSites,
  automaticDarkExclusions,
  automaticDarkReaderEnabled,
  resetDarkSite,
  setAutomaticDarkReader,
  watchDarkExclusions,
} from "../adapters/automatic-settings";

export function DarkReaderSettings() {
  const [saved, save] = useState<Preferences>();
  const [revision, bump] = useState(0);
  const [repairs, setRepairs] = useState<string[]>([]);
  const [learned, setLearned] = useState<string[]>([]);
  const [forced, setForced] = useState<string[]>([]);
  const [sites, setSites] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    async function refresh() {
      try {
        const [current, always, custom, automatic] = await Promise.all([
          automaticDarkExclusions(),
          forcedSites(),
          loadRepairs(),
          automaticRules(),
        ]);
        if (alive) setRepairs(Object.keys(custom));
        if (alive) setForced(always);
        if (alive) setLearned(automatic);
        if (alive) setSites(current);
      } catch {
        if (alive) setError("Couldn’t read the Dark Reader exclusions.");
      }
    }
    void readAppearance().then(
      (v) => {
        if (alive) save(v);
      },
      () => {
        setError("Couldn’t load appearance.");
      },
    );
    void refresh();
    const stop = watchDarkExclusions(() => void refresh());
    return () => {
      alive = false;
      stop();
    };
  }, []);
  return (
    <section aria-labelledby="dark-reader-heading">
      <h3 id="dark-reader-heading">Page darkening</h3>
      <h4>Site styles</h4>
      <p>
        On Amazon or Gmail, choose “Repair dark mode with AI” in the command
        palette. Approved changes override the built-in colors for that hostname
        and sync with your profile.
      </p>
      {repairs.map((host) => (
        <p key={host}>
          {host}{" "}
          <button
            type="button"
            onClick={() => {
              void saveRepairs(host, []).then(
                () => {
                  setRepairs((prev) => prev.filter((h) => h !== host));
                },
                () => {
                  setError("Couldn’t restore the built-in style.");
                },
              );
            }}
          >
            Restore built-in style
          </button>
        </p>
      ))}
      <OptionalSetting
        key={revision}
        id="dark-reader-automatic"
        label="Automatically darken bright pages"
        description="Try the site’s own dark theme first. When Browser Mods darkens a site for the first time, you can exclude it from the page notice."
        read={automaticDarkReaderEnabled}
        write={setAutomaticDarkReader}
      />
      <p id="toggle-site-dark">
        Assign Alt+Shift+E to “Toggle dark mode for this site” in Keyboard
        shortcuts. The choice is saved for the exact hostname, even when
        automatic mode is off.
      </p>
      {saved && (
        <Appearance
          saved={saved}
          learned={unruledSites(learned, [...forced, ...sites], saved.rules)}
          onSave={(v, imported) => {
            save(v);
            if (imported) bump(revision + 1);
          }}
        />
      )}
      {forced.length > 0 && (
        <>
          <h4>Always darken · Manual</h4>
          <ul>
            {forced.map((site) => (
              <li key={site}>
                {site}{" "}
                <button
                  type="button"
                  aria-label={"Reset dark mode for " + site}
                  onClick={() => {
                    setError("");
                    void resetDarkSite(site).catch(() => {
                      setError("Couldn’t reset this site.");
                    });
                  }}
                >
                  Reset
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {sites.length > 0 && (
        <>
          <h4>Excluded sites · Manual</h4>
          <ul>
            {sites.map((site) => (
              <li key={site}>
                {site}{" "}
                <button
                  type="button"
                  aria-label={`Remove exclusion for ${site}`}
                  onClick={() => {
                    setError("");
                    void resetDarkSite(site).catch(() => {
                      setError("Couldn’t remove the site exclusion.");
                    });
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <OptionalSetting
        id="dark-reader-menu"
        label="Show a shortcut to the separate Dark Reader extension"
        description="Requires the desktop helper and Dark Reader’s Toggle current site shortcut set to Alt+Shift+E. Browser Mods measures page brightness when you choose this action."
        read={darkReaderMenuEnabled}
        write={setDarkReaderMenu}
      />
    </section>
  );
}
