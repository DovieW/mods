import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { domainWarningRequest } from "../adapters/client";
import {
  changeWarningEnabled,
  readWarningOptions,
  watchWarningOptions,
} from "../adapters/options";

type Settings = Awaited<ReturnType<typeof readWarningOptions>>;

export function DomainWarningSettings() {
  const [settings, setSettings] = useState<Settings>();
  const [host, setHost] = useState("");
  const [characters, setCharacters] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const refresh = () => {
      void readWarningOptions().then(
        (current) => {
          if (active) setSettings(current);
        },
        () => {
          if (active) setError("Could not load domain warning settings.");
        },
      );
    };
    refresh();
    const detach = watchWarningOptions(refresh);
    return () => {
      active = false;
      detach();
    };
  }, []);

  async function change(operation: () => Promise<unknown>) {
    setPending(true);
    setError("");
    try {
      await operation();
      setSettings(await readWarningOptions());
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not save this setting.",
      );
      return false;
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="domain-warning-settings">
      <p className="muted">
        Show a warning page for hostnames that contain Unicode. The warning can
        appear after the site starts loading.
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {settings && (
        <>
          <label className="check">
            <Checkbox
              checked={settings.enabled && settings.granted}
              disabled={pending}
              onCheckedChange={(checked) => {
                void change(() => changeWarningEnabled(checked === true));
              }}
            />
            Enable Unicode domain warnings
          </label>
          {settings.enabled && !settings.granted && (
            <p className="muted">
              Enable warnings again to restore site access.
            </p>
          )}
          <section>
            <h3>Allowed hostnames</h3>
            <p className="muted">
              Allow a specific hostname. Subdomains have their own entries.
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void change(() =>
                  domainWarningRequest("allow", { value: host }),
                ).then((saved) => {
                  if (saved) setHost("");
                });
              }}
            >
              <label htmlFor="domain-warning-host">Hostname</label>
              <div className="inline-actions">
                <Input
                  id="domain-warning-host"
                  value={host}
                  placeholder="münchen.example"
                  maxLength={253}
                  onChange={(event) => {
                    setHost(event.target.value);
                  }}
                />
                <button disabled={pending || !host.trim()}>Add hostname</button>
              </div>
            </form>
            <ul className="domain-warning-allowlist">
              {settings.allowedHosts.map((value) => (
                <li key={value} className="custom-row">
                  <bdi>{value}</bdi>
                  <button
                    type="button"
                    disabled={pending}
                    aria-label={"Remove " + value}
                    onClick={() => {
                      void change(() =>
                        domainWarningRequest("remove", { value }),
                      );
                    }}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (characters !== undefined)
                void change(() =>
                  domainWarningRequest("ignore", { value: characters }),
                ).then((saved) => {
                  if (saved) setCharacters(undefined);
                });
            }}
          >
            <label htmlFor="domain-warning-characters">
              Ignored Unicode characters
            </label>
            <div className="inline-actions">
              <Input
                id="domain-warning-characters"
                maxLength={192}
                value={characters ?? settings.ignoredCharacters}
                aria-describedby="domain-warning-characters-help"
                onChange={(event) => {
                  setCharacters(event.target.value);
                }}
              />
              <button disabled={pending || characters === undefined}>
                Save characters
              </button>
            </div>
            <p className="muted" id="domain-warning-characters-help">
              A hostname is skipped when all of its non-ASCII characters are on
              this list.
            </p>
          </form>
        </>
      )}
    </div>
  );
}
