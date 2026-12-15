import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { managerOptions as port } from "../adapters/options";
import {
  mayChange,
  planChanges,
  type Change,
  type Installed,
} from "../domain/profiles";

type State = Awaited<ReturnType<typeof port.read>>;
type Preview = ReturnType<typeof planChanges> & { name: string; undo: boolean };

export function ExtensionManagerSettings() {
  const [access, setAccess] = useState<boolean>();
  const [state, setState] = useState<State>();
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void port.access().then(
      (allowed) => {
        if (current) setAccess(allowed);
      },
      () => {
        if (current) setError("Could not read extension manager access.");
      },
    );
    return () => {
      current = false;
    };
  }, []);
  useEffect(() => {
    if (!access) return;
    let current = true;
    let revision = 0;
    function refresh() {
      const request = ++revision;
      void port
        .access()
        .then(async (allowed) => {
          if (!allowed) {
            if (current) setAccess(false);
            return;
          }
          const value = await port.read();
          if (current && request === revision) setState(value);
        })
        .catch(() => {
          if (current) setError("Could not read installed extensions.");
        });
    }
    refresh();
    const dispose = port.watch(refresh);
    return () => {
      current = false;
      dispose();
    };
  }, [access]);
  async function run(task: () => Promise<unknown>, status?: string) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await task();
      if (status) {
        setState(await port.read());
        setMessage(status);
      }
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not make the change.",
      );
    } finally {
      setBusy(false);
    }
  }
  function plan(name: string, desired: Record<string, boolean>, undo: boolean) {
    if (!state) return;
    setPreview({
      ...planChanges(state.items, desired, state.protectedIds, true),
      name,
      undo,
    });
    setError("");
    setMessage("");
  }
  async function apply(changes: Change[], undo: boolean, bulk: boolean) {
    const failed = await port.apply(changes, undo, bulk);
    setPreview(undefined);
    const done = changes.length - failed.length;
    if (failed.length)
      setError(`Changed ${done}. Chrome declined ${failed.join(", ")}.`);
    else setMessage(`Changed ${done} extension${done === 1 ? "" : "s"}.`);
  }

  const snapshot = (items: Installed[], self: string) =>
    Object.fromEntries(
      items
        .filter((item) => item.id !== self)
        .map((item) => [item.id, item.enabled]),
    );
  const results = state?.items
    .filter((item) =>
      `${item.name} ${item.id}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <section className="workflow-settings" id="extension-manager" tabIndex={-1}>
      <p>
        Manage installed extensions, save named profiles, and preview changes
        before applying a profile.
      </p>
      <p>
        <a href="#Extension%20ZIP%20export">Export a versioned extension ZIP</a>
      </p>
      {access === false && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            void run(async () => {
              if (!(await port.allow()))
                throw Error("Allow extension management access to continue.");
              setAccess(true);
            });
          }}
        >
          Allow extension management
        </button>
      )}
      {access && !state && <p role="status">Reading installed extensions…</p>}
      {access && state && (
        <>
          <fieldset disabled={busy}>
            <legend>Profiles</legend>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const title = name.trim();
                if (!title) return;
                void run(async () => {
                  await port.saveProfile({
                    name: title,
                    states: snapshot(state.items, state.self),
                  });
                  setName("");
                }, "Profile saved.");
              }}
            >
              <label className="field">
                Profile name
                <Input
                  required
                  value={name}
                  maxLength={80}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                />
              </label>
              <button type="submit">Save current profile</button>
            </form>
            {state.profiles.map((profile) => (
              <div className="custom-row" key={profile.key}>
                <strong>{profile.name}</strong>
                <div className="settings-actions">
                  <button
                    type="button"
                    onClick={() => {
                      plan(profile.name, profile.states, false);
                    }}
                  >
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void run(
                        () =>
                          port.saveProfile(
                            {
                              name: profile.name,
                              states: snapshot(state.items, state.self),
                            },
                            profile.key,
                          ),
                        "Profile updated.",
                      );
                    }}
                  >
                    Use current setup
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void run(
                        () => port.removeProfile(profile.key),
                        "Profile removed.",
                      );
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
            {state.undo && (
              <button
                type="button"
                onClick={() => {
                  plan("Undo last change", state.undo ?? {}, true);
                }}
              >
                Undo last change
              </button>
            )}
          </fieldset>
          {preview && (
            <fieldset disabled={busy}>
              <legend>{preview.name}</legend>
              {preview.changes.length ? (
                <ul>
                  {preview.changes.map((change) => (
                    <li key={change.id}>
                      {change.after ? "Enable" : "Disable"} {change.name}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>Your extensions already match this profile.</p>
              )}
              {preview.skipped.length > 0 && (
                <p>Unavailable or protected: {preview.skipped.join(", ")}</p>
              )}
              <div className="settings-actions">
                <button
                  type="button"
                  disabled={!preview.changes.length}
                  onClick={() => {
                    void run(() => apply(preview.changes, preview.undo, true));
                  }}
                >
                  {preview.undo ? "Restore extensions" : "Apply changes"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreview(undefined);
                  }}
                >
                  Close preview
                </button>
              </div>
            </fieldset>
          )}
          <label className="field">
            Search installed extensions
            <Input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </label>
          {results?.map((item) => (
            <div className="custom-row" key={item.id}>
              <div>
                <strong>{item.name}</strong>
                <div className="muted">
                  {item.enabled ? "Enabled" : "Disabled"}
                </div>
              </div>
              <div className="settings-actions">
                <label className="check">
                  <Checkbox
                    checked={state.protectedIds.has(item.id)}
                    disabled={busy || item.id === state.self}
                    aria-label={`Keep ${item.name} on`}
                    onCheckedChange={(value) => {
                      void run(
                        () => port.protect(item.id, value === true),
                        "Protection updated.",
                      );
                    }}
                  />
                  Keep on
                </label>
                <button
                  type="button"
                  aria-label={`${item.enabled ? "Disable" : "Enable"} ${item.name}`}
                  disabled={
                    busy || !mayChange(item, !item.enabled, state.protectedIds)
                  }
                  onClick={() => {
                    void run(() =>
                      apply(
                        [
                          {
                            id: item.id,
                            name: item.name,
                            before: item.enabled,
                            after: !item.enabled,
                          },
                        ],
                        false,
                        false,
                      ),
                    );
                  }}
                >
                  {item.enabled ? "Disable" : "Enable"}
                </button>
              </div>
            </div>
          ))}
          {!results?.length && <p>No extensions match your search.</p>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
