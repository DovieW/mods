import { portableLabels } from "../../../contracts/shared-models";
import { useEffect, useState } from "react";
import { readAiProviderProfile } from "../adapters/settings";
import {
  acceptSettings,
  checkDesktop,
  forgetDesktop,
  localSettings,
  previewSettings,
} from "../adapters/desktop-preferences";
import { saveTextChoice } from "../adapters/desktop-text";
import {
  availableModels,
  localSuggestions,
  type PreferenceRecord,
} from "../domain/portable";

type Controls = {
  explanations?: boolean;
  popupItems: readonly string[];
  addItems: (items: string[]) => Promise<void>;
};

function Preview({ record }: { record: PreferenceRecord }) {
  const { settings } = record;
  const models = availableModels(record);
  return (
    <div className="desktop-preview">
      {settings.appearance && (
        <p>
          Desktop appearance · {settings.appearance}. Browser Mods keeps its
          Chrome theme.
        </p>
      )}
      {settings.favorites && (
        <p>
          Desktop favorites ·{" "}
          {settings.favorites.map((id) => portableLabels[id]).join(", ") ||
            "None"}
        </p>
      )}
      {models.length > 0 && (
        <dl>
          {models.map(({ task, model, provider }) => (
            <div key={task}>
              <dt>{task}</dt>
              <dd>
                {provider} · {model}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export function DesktopConnection({
  explanations = false,
  popupItems,
  addItems,
}: Controls) {
  const [profile, setProfile] = useState("");
  const [local, setLocal] =
    useState<Awaited<ReturnType<typeof localSettings>>>();
  const [status, setStatus] =
    useState<Awaited<ReturnType<typeof checkDesktop>>>();
  const [preview, setPreview] =
    useState<Awaited<ReturnType<typeof previewSettings>>>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    const scope = new AbortController();
    void readAiProviderProfile()
      .then(async ({ id }) => {
        scope.signal.throwIfAborted();
        setProfile(id);
        const values = await localSettings(id);
        if (!scope.signal.aborted) setLocal(values);
      })
      .catch(() => {
        if (!scope.signal.aborted)
          setNotice(
            "Could not read the local connection. You can forget it here.",
          );
      });
    return () => {
      scope.abort();
    };
  }, []);

  async function run(operation: () => Promise<string>, failure: string) {
    if (busy || !profile) return;
    setBusy(true);
    setNotice("");
    try {
      const message = await operation();
      setLocal(await localSettings(profile));
      setNotice(message);
    } catch {
      setNotice(failure);
    } finally {
      setBusy(false);
    }
  }

  const provider = status?.provider;
  const [selection, pick] = useState("");
  const [options, configure] = useState<Record<string, string>>({});
  const choices = provider?.choices ?? [];
  const active = choices.find((c) => c.selection === selection);

  const record = local?.accepted?.record;
  const additions = record
    ? localSuggestions(record).filter(({ id }) => !popupItems.includes(id))
    : [];
  return (
    <section
      id="desktop-connection"
      className="workflow-settings desktop-connection"
      tabIndex={-1}
      aria-label="Desktop connection"
    >
      <p>
        Connect this profile to Desktop Mods on this computer. Chrome asks for
        permission to talk to installed applications. The connection and its
        approvals stay on this device.
      </p>
      <div className="settings-actions">
        <button
          type="button"
          disabled={!profile || busy}
          onClick={() => {
            setPreview(undefined);
            setStatus(undefined);
            void run(async () => {
              const next = await checkDesktop(profile);
              setStatus(next);
              return !next.scopes && !next.provider
                ? "Desktop Mods is unavailable. Check installation and Browser integration."
                : "Connection checked. Review each feature below.";
            }, "Access declined or unavailable. Allow native messaging and check the Desktop Mods installation.");
          }}
        >
          {status ? "Check again" : "Check Desktop Mods"}
        </button>
        <a href="#AI%20provider">Standalone AI provider</a>
      </div>
      <p role="status" aria-live="polite">
        {busy ? "Checking…" : notice}
      </p>
      {explanations ? (
        <fieldset id="desktop-explanations" tabIndex={-1}>
          <legend>Page Scripts explanations</legend>
          <p>
            When you choose Explain, the selected script code goes through
            Desktop Mods to its approved text provider. Your key stays in
            Desktop Mods. AI Search and Assistant use the standalone connection.
          </p>
          {choices.length > 0 && (
            <>
              <label>
                Provider and model
                <select
                  value={selection}
                  onChange={(e) => {
                    pick(e.target.value);
                    configure({});
                  }}
                >
                  <option value="">Choose an approved model</option>
                  {choices.map((c) => (
                    <option value={c.selection} key={c.selection}>
                      {c.name} · {c.model}
                    </option>
                  ))}
                </select>
              </label>
              {active &&
                (["reasoning", "serviceTier"] as const).map((key) => {
                  const list =
                    key === "reasoning" ? active.reasoning : active.tiers;
                  return (
                    list.length > 1 && (
                      <label key={key}>
                        {key === "reasoning"
                          ? "Reasoning effort"
                          : "Service tier"}
                        <select
                          value={options[key] ?? ""}
                          onChange={(e) => {
                            configure({ ...options, [key]: e.target.value });
                          }}
                        >
                          <option value="">Inherit</option>
                          {list.map((value) => (
                            <option key={value}>{value}</option>
                          ))}
                        </select>
                      </label>
                    )
                  );
                })}
              {active && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await saveTextChoice(profile, {
                        provider: active.provider,
                        model: active.model,
                        selection: active.selection,
                        options: Object.fromEntries(
                          Object.entries(options).filter(([, value]) => value),
                        ),
                      });
                      return "Saved for this profile.";
                    }, "Check Desktop Mods access.")
                  }
                >
                  Use selected model
                </button>
              )}
            </>
          )}
          {local?.text ? (
            <>
              <p>
                Using {local.text.provider} · {local.text.model}. A changed or
                unavailable connection stops the request.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void run(async () => {
                    await saveTextChoice(profile);
                    return "Future explanations use your standalone provider.";
                  }, "Could not turn off desktop explanations.");
                }}
              >
                Use standalone provider
              </button>
            </>
          ) : provider?.allowed && provider.configured ? (
            <>
              <p>
                Available · {provider.provider} · {provider.model}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void run(async () => {
                    await saveTextChoice(profile, {
                      provider: provider.provider,
                      model: provider.model,
                    });
                    return "Desktop explanations enabled for this profile.";
                  }, "Check the current provider and Chrome permission.");
                }}
              >
                Use Desktop for explanations
              </button>
            </>
          ) : (
            <p className="muted">
              {!status
                ? "Check Desktop Mods to see available models."
                : !provider
                  ? "Turn on AI providers and Browser integration in Desktop Mods."
                  : !provider.configured
                    ? "Set up the selected text provider in Desktop Mods."
                    : "Allow Browser Mods · Text in the desktop provider settings, then check again."}
            </p>
          )}
        </fieldset>
      ) : (
        <>
          {" "}
          <a href="#Page%20rules%7Cdesktop-explanations">
            Page Scripts explanations
          </a>
          <fieldset id="desktop-preferences" tabIndex={-1}>
            <legend>Shared preferences</legend>
            <p>
              Review suggestions from this computer. This connection cannot
              transfer keys, instructions, site permissions or files.
            </p>
            {status &&
              (status.scopes ? (
                <>
                  <p>Browser profile ID</p>
                  <code className="desktop-profile-id">{status.id}</code>
                  {status.scopes.length ? (
                    <>
                      <p>Approved · {status.scopes.join(", ")}</p>
                      {!preview && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            void run(async () => {
                              setPreview(await previewSettings(profile));
                              return "Review the suggestions before saving.";
                            }, "Could not verify new preferences. Check approval and try again.");
                          }}
                        >
                          Review preferences
                        </button>
                      )}
                    </>
                  ) : (
                    <p>
                      Open Devices in Desktop Mods. Enter the profile ID and a
                      label, choose what to share, approve the browser profile
                      and check again here.
                    </p>
                  )}
                </>
              ) : (
                <p className="muted">
                  Enable Remote Send in Desktop Mods to review preferences.
                </p>
              ))}
            {preview && (
              <>
                <h3>Incoming suggestions</h3>
                <Preview record={preview.record} />
                <p>
                  Replace the previous suggestions on this device. Your toolbar,
                  models and active profiles stay unchanged.
                </p>
                <div className="settings-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void run(async () => {
                        await acceptSettings(profile, preview);
                        setPreview(undefined);
                        return "Suggestions saved on this device.";
                      }, "These suggestions are stale or access changed. Check again.");
                    }}
                  >
                    Save suggestions
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setPreview(undefined);
                      setNotice("Suggestions discarded.");
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </>
            )}
            {record && !preview && (
              <>
                <h3>Saved on this device</h3>
                <Preview record={record} />
                {additions.length > 0 && (
                  <>
                    <p>
                      Add {additions.map(({ label }) => label).join(", ")} to
                      the end of this profile’s toolbar. This edit follows your
                      profile’s sync settings.
                    </p>
                    <button
                      type="button"
                      disabled={
                        busy || popupItems.length + additions.length > 200
                      }
                      onClick={() => {
                        void run(async () => {
                          await addItems(additions.map(({ id }) => id));
                          return "Added to the toolbar. You can reorder items under Toolbar popup.";
                        }, "Could not update the toolbar. Review this profile and try again.");
                      }}
                    >
                      Add to toolbar
                    </button>
                  </>
                )}
                {record.settings.models && (
                  <p>
                    Choose supported models in{" "}
                    <a href="#AI%20provider">AI provider</a> under Manage
                    models.
                  </p>
                )}
              </>
            )}
          </fieldset>
          <fieldset>
            <legend>Disconnect this profile</legend>
            <p>
              Forget the local key, suggestions and desktop text choice. Other
              Browser Mods features keep their Chrome permissions. To withdraw
              Desktop approval too, revoke the profile ID in Devices.
            </p>
            {confirm ? (
              <div className="settings-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void run(async () => {
                      await forgetDesktop(profile);
                      setConfirm(false);
                      setStatus(undefined);
                      setPreview(undefined);
                      return "Connection forgotten. A new connection needs new approval.";
                    }, "Could not forget the connection.");
                  }}
                >
                  Confirm removal
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirm(false);
                  }}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={!profile || busy}
                onClick={() => {
                  setConfirm(true);
                }}
              >
                Forget connection
              </button>
            )}
          </fieldset>
        </>
      )}{" "}
    </section>
  );
}
