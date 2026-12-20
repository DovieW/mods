import { useEffect, useState } from "react";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import {
  describeStep,
  type Values,
  type Publication,
  type Routine,
} from "@doview/mods-shared/actions/typescript";
import type { SavedGroupSummary } from "../../../contracts/worker-messages";
import { readLibrary, updateLibrary, watchLibrary } from "../adapters/store";
import { requestRoutine } from "../adapters/client";
import {
  register,
  shortcuts,
  allowSites,
  hasSites,
  newId,
} from "../adapters/options";
import { candidate, refreshPublisher } from "../adapters/publisher";
import {
  browserLibrary,
  resources,
  validAddress,
  inspect,
  specs,
  type Saved,
} from "../domain/library";

const check =
  "Check your Desktop connection and the Routines grant. The previous library is unchanged.";
const none = ":none";
function error(e: unknown) {
  return e instanceof Error
    ? e.message
    : "Could not save changes. Check local storage.";
}
function BindAddress({
  value,
  save,
}: {
  value: string;
  save: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  return (
    <div className="routine-actions">
      <Input
        aria-label="HTTPS address"
        type="url"
        value={draft}
        placeholder="https://example.org/"
        onChange={(e) => {
          setDraft(e.currentTarget.value);
        }}
      />
      <button
        type="button"
        onClick={() => {
          save(draft.trim());
        }}
      >
        Save address
      </button>
    </div>
  );
}
export function RoutineSettings({
  disabled,
  control,
}: {
  disabled: boolean;
  control: string;
}) {
  const [data, setData] = useState<Saved>();
  const [selected, choose] = useState("");
  const [inputs, setInputs] = useState<Values>({});
  const [groups, setGroups] = useState<SavedGroupSummary[]>([]);
  const [siteAccess, access] = useState(false);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState("");
  const [name, setName] = useState("");
  const [action, setAction] = useState("tabs.open-group");
  const [notice, setNotice] = useState("");
  const [deliveryError, setDeliveryError] = useState("");
  const [connection, connect] = useState<{ id: string; profile: string }>();
  const [review, setReview] = useState<{
    bundle: Publication;
    profile?: string;
  }>();
  useEffect(() => {
    let current = true;
    const fail = () => {
      if (current)
        setNotice(
          "Use a regular browser window. Check local storage and try reopening Routines.",
        );
    };
    const refresh = () => {
      void readLibrary()
        .then((next) => {
          if (current) setData(next);
        })
        .catch(fail);
    };
    const unwatch = watchLibrary(refresh);
    refresh();
    void requestRoutine("groups")
      .then((reply) => {
        if (current) setGroups(reply.groups ?? []);
      })
      .catch(fail);
    void requestRoutine("status")
      .then((reply) => {
        if (current) setActive(reply.active ?? "");
      })
      .catch(fail);
    void hasSites()
      .then((granted) => {
        if (current) access(granted);
      })
      .catch(fail);
    if (!disabled)
      void refreshPublisher().catch(() => {
        if (current) setDeliveryError(check);
      });
    return () => {
      current = false;
      unwatch();
    };
  }, [disabled]);
  useEffect(() => {
    if (control.startsWith("pick-")) choose(control.slice(5));
  }, [control]);
  useEffect(() => {
    setInputs({});
  }, [selected]);
  const book = data ? browserLibrary(data) : undefined;
  const items = book?.list() ?? [];
  const item = items.find((entry) => entry.id === selected) ?? items[0];
  async function change(operation: () => Promise<unknown>, publisher = false) {
    if (busy) return;
    setBusy(true);
    if (publisher) setDeliveryError("");
    else setNotice("");
    try {
      await operation();
    } catch (e) {
      if (publisher) setDeliveryError(error(e));
      else setNotice(error(e));
    } finally {
      setBusy(false);
    }
  }
  function delivery(operation: () => Promise<unknown>) {
    return change(operation, true);
  }
  function save(edit: (next: Saved) => void) {
    void change(() => updateLibrary(edit));
  }
  if (!data || !book || !item)
    return <p role="status">{notice || "Loading routines…"}</p>;
  const id = item.id;
  const enabled = book.enabled(id);
  const requirements = resources(data, id, inputs, book);
  const entries = Object.entries(item.inputs ?? {});
  const missing = requirements.needed.filter((k) =>
    k.startsWith("group/")
      ? !groups.some((g) => g.id === data.bindings[k])
      : !data.bindings[k],
  );
  const canRun =
    !disabled &&
    enabled &&
    !busy &&
    !active &&
    !missing.length &&
    !requirements.site &&
    entries.every(([k]) => Object.hasOwn(inputs, k)) &&
    (siteAccess || !requirements.permissions.length);
  function bind(key: string, value: string) {
    save((next) => {
      if (!value || value === none) Reflect.deleteProperty(next.bindings, key);
      else
        next.bindings[key] = key.startsWith("url/")
          ? validAddress(value)
          : value;
    });
  }
  function add() {
    const key = newId();
    const step =
      action === "tabs.open-group"
        ? { action, parameters: { group: key } }
        : action === "tabs.open-url"
          ? { action, parameters: { url: key } }
          : action === "dark.set" || action === "dark.off"
            ? {
                action: "dark.set",
                parameters: { enabled: action === "dark.set" },
              }
            : { action };
    const local: Routine = {
      id: key,
      name: name.trim(),
      version: 1,
      platform: "browser",
      steps: [step],
    };
    void change(async () => {
      await updateLibrary((next) => {
        next.local.push(local);
      });
      choose(key);
      setName("");
    });
  }
  async function run() {
    setActive(id);
    try {
      await requestRoutine("run", id, inputs);
    } finally {
      setActive("");
    }
  }
  const shortcutsReady = items.filter(
    (it) => book.enabled(it.id) && !Object.keys(it.inputs ?? {}).length,
  );
  return (
    <div className="routine-panel">
      <section aria-labelledby="routines">
        <h3 id="routines" tabIndex={-1}>
          Run a routine
        </h3>
        <label className="field">
          Routine
          <Select
            value={id}
            onValueChange={choose}
            options={items.map((it) => [it.id, it.name])}
          />
        </label>
        {item.description && <p>{item.description}</p>}
        <ol className="routine-steps">
          {book.preview(id).map((line, n) => (
            <li key={n}>{describeStep(line)}</li>
          ))}
        </ol>
        {entries.map(([key, kind]) => (
          <label className="field" key={id + "/" + key}>
            {key} · {kind}
            {kind === "bool" ? (
              <Select
                value={String(inputs[key] ?? "")}
                placeholder="Choose"
                options={[
                  ["true", "Yes"],
                  ["false", "No"],
                ]}
                onValueChange={(value) => {
                  setInputs({ ...inputs, [key]: value === "true" });
                }}
              />
            ) : (
              <Input
                value={String(inputs[key] ?? "")}
                onChange={(e) => {
                  const text = e.currentTarget.value;
                  setInputs({
                    ...inputs,
                    [key]: ["minutes", "seconds", "percent"].includes(kind)
                      ? Number(text)
                      : text,
                  });
                }}
              />
            )}
          </label>
        ))}
        {missing.length > 0 && (
          <p role="status">
            Setup needed. Choose the destinations for this browser.
          </p>
        )}
        {requirements.needed.map((key) => (
          <div key={key}>
            {key.startsWith("group/") ? (
              <label className="field">
                Saved group ·{" "}
                {key.slice(6).startsWith("local-")
                  ? "this routine"
                  : key.slice(6)}
                <Select
                  value={
                    missing.includes(key) ? none : (data.bindings[key] ?? none)
                  }
                  onValueChange={(value) => {
                    bind(key, value);
                  }}
                  options={[
                    [none, "Choose a saved group"],
                    ...groups.map(
                      (g) =>
                        [
                          g.id,
                          (g.title || "Untitled") +
                            " · " +
                            String(g.count) +
                            " tabs",
                        ] as const,
                    ),
                  ]}
                />
              </label>
            ) : (
              <div>
                Saved address ·{" "}
                {key.slice(4).startsWith("local-")
                  ? "this routine"
                  : key.slice(4)}
                <BindAddress
                  key={key + String(data.bindings[key])}
                  value={data.bindings[key] ?? ""}
                  save={(value) => {
                    bind(key, value);
                  }}
                />
              </div>
            )}
            {key.startsWith("group/") && !groups.length && (
              <p className="muted">
                Save a group from the command palette, then reopen Routines.
                Make sure Tabs is enabled.
              </p>
            )}
          </div>
        ))}
        {requirements.site && (
          <p>
            Use the palette or a shortcut on the target page. Allow access to
            that site first.
          </p>
        )}
        {requirements.permissions.length > 0 &&
          !requirements.site &&
          !siteAccess && (
            <p>
              Pausing media needs access to regular web pages.{" "}
              <button
                type="button"
                onClick={() =>
                  void change(async () => {
                    const allowed = await allowSites();
                    access(allowed);
                    if (!allowed)
                      setNotice("Site access declined. Media stays unchanged.");
                  })
                }
              >
                Allow access to all sites
              </button>
            </p>
          )}
        {!enabled && !data.disabled.includes(id) && (
          <p>Enable the routines called by these steps first.</p>
        )}
        <div className="routine-actions">
          {!requirements.site && (
            <button
              className="primary"
              disabled={!canRun}
              type="button"
              onClick={() => void change(run)}
            >
              Run
            </button>
          )}
          {active && (
            <button
              type="button"
              onClick={() =>
                void requestRoutine("cancel", active)
                  .then(() => {
                    setActive("");
                  })
                  .catch(() => {
                    setNotice("Check Recent runs.");
                  })
              }
            >
              Cancel run
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              save((next) => {
                next.disabled = next.disabled.includes(id)
                  ? next.disabled.filter((k) => k !== id)
                  : [...next.disabled, id];
              });
            }}
          >
            {data.disabled.includes(id) ? "Enable routine" : "Disable routine"}
          </button>
          {data.local.some((it) => it.id === id) && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                save((next) => {
                  next.local = next.local.filter((it) => it.id !== id);
                  next.disabled = next.disabled.filter((k) => k !== id);
                  next.slots = next.slots.map((k) => (k === id ? "" : k));
                  Reflect.deleteProperty(next.bindings, "url/" + id);
                  Reflect.deleteProperty(next.bindings, "group/" + id);
                });
              }}
            >
              Remove routine
            </button>
          )}
        </div>
        <p role="status" aria-live="polite">
          {active ? "Running…" : notice}
        </p>
        <details>
          <summary>New routine</summary>
          <label className="field">
            Name
            <Input
              value={name}
              onChange={(e) => {
                setName(e.currentTarget.value);
              }}
              maxLength={80}
            />
          </label>
          <label className="field">
            Action
            <Select
              value={action}
              onValueChange={setAction}
              options={[
                ...specs.map(
                  (spec) =>
                    [
                      spec.id,
                      spec.id === "dark.set"
                        ? "Always darken this site"
                        : spec.title,
                    ] as const,
                ),
                ["dark.off", "Never darken this site"],
              ]}
            />
          </label>
          <button type="button" disabled={busy || !name.trim()} onClick={add}>
            Create routine
          </button>
        </details>
      </section>
      <section aria-labelledby="routine-shortcuts">
        <h3 id="routine-shortcuts" tabIndex={-1}>
          Keyboard shortcuts
        </h3>
        <p>Select a routine for each slot, then assign its keys in Chrome.</p>
        {data.slots.map((key, n) => (
          <label key={n} className="field">
            Slot {n + 1}
            <Select
              value={shortcutsReady.some((it) => it.id === key) ? key : none}
              onValueChange={(value) => {
                save((next) => {
                  next.slots[n] = value === none ? "" : value;
                });
              }}
              options={[
                [none, "Unassigned"],
                ...shortcutsReady.map((it) => [it.id, it.name] as const),
              ]}
            />
          </label>
        ))}
        <button type="button" onClick={() => void change(shortcuts)}>
          Open Chrome shortcuts
        </button>
      </section>
      <section aria-labelledby="routine-publisher">
        <h3 id="routine-publisher" tabIndex={-1}>
          Signed configuration
        </h3>
        <p>
          Keep local routines here. Optionally receive signed updates from
          Desktop Mods for this browser. Updates never start a run.
        </p>
        <p role="status" aria-live="polite">
          {deliveryError}
        </p>
        {data.managed ? (
          <>
            <p>
              Revision {data.managed.revision} ·{" "}
              {data.connection
                ? "Updates on startup and when Routines opens"
                : "File import"}
            </p>
            <code>{data.managed.publisher}</code>
            <div className="routine-actions">
              {data.connection && (
                <button
                  type="button"
                  onClick={() =>
                    void delivery(() =>
                      refreshPublisher().catch(() => {
                        throw Error(check);
                      }),
                    )
                  }
                >
                  Refresh
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setReview(undefined);
                  setDeliveryError("");
                  save((next) => {
                    delete next.connection;
                    delete next.managed;
                  });
                }}
              >
                Disconnect and remove managed routines
              </button>
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void delivery(async () => {
                  connect(await register());
                })
              }
            >
              Connect Desktop Mods
            </button>
            {connection && (
              <>
                <p>
                  Approve this browser in Desktop Mods under Remote Send and
                  Routines.
                </p>
                <code>{connection.id}</code>
                <button
                  type="button"
                  onClick={() =>
                    void delivery(async () => {
                      const bundle = await candidate(connection.profile).catch(
                        () => {
                          throw Error(check);
                        },
                      );
                      setReview({ bundle, profile: connection.profile });
                    })
                  }
                >
                  Check for routines
                </button>
              </>
            )}
          </>
        )}
        {!data.connection && (
          <label className="field">
            Import a signed browser bundle
            <Input
              type="file"
              accept=".json"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                setReview(undefined);
                if (file)
                  void delivery(async () => {
                    if (file.size > 393216)
                      throw Error("Choose a smaller signed bundle.");
                    setReview({
                      bundle: await inspect(await file.text(), data),
                    });
                  });
              }}
            />
          </label>
        )}
        {review && (
          <>
            <p>
              Check this publisher against Desktop Mods. Revision{" "}
              {review.bundle.revision} contains {review.bundle.routines.length}{" "}
              routines.
            </p>
            <code>{review.bundle.publisher}</code>
            <div className="routine-actions">
              <button
                type="button"
                onClick={() =>
                  void delivery(async () => {
                    await updateLibrary((next) => {
                      if (
                        next.managed?.revision !== data.managed?.revision ||
                        next.managed?.publisher !== data.managed?.publisher ||
                        (next.managed &&
                          next.managed.publisher !== review.bundle.publisher)
                      )
                        throw Error(
                          "Connection changed. Review the file again.",
                        );
                      next.managed = review.bundle;
                      if (review.profile) next.connection = review.profile;
                    });
                    setReview(undefined);
                    connect(undefined);
                  })
                }
              >
                {data.managed ? "Apply revision" : "Trust publisher"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setReview(undefined);
                }}
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </section>
      <section aria-labelledby="routine-history">
        <h3 id="routine-history" tabIndex={-1}>
          Recent runs
        </h3>
        <p>
          Up to 200 runs stay in this browser. Inputs and output values are
          omitted.
        </p>
        {data.history.slice(0, 10).map((report, i) => (
          <details key={i}>
            <summary>
              {items.find((it) => it.id === report.id)?.name ?? report.id} ·{" "}
              {report.code} · {new Date(report.at).toLocaleString()}
            </summary>
            <p>
              {report.source} · {report.ms} ms
            </p>
            <ul>
              {report.steps.map((step, index) => (
                <li key={index}>
                  {step.action} · {step.code} · {step.ms} ms
                </li>
              ))}
            </ul>
          </details>
        ))}
        {!data.history.length ? (
          <p className="muted">No runs yet.</p>
        ) : (
          <button
            type="button"
            onClick={() => {
              save((next) => {
                next.history = [];
              });
            }}
          >
            Clear run history
          </button>
        )}
      </section>
    </div>
  );
}
