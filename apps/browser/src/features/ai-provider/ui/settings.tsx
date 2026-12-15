import { localSettings } from "../adapters/desktop-preferences";
import { availableModels } from "../domain/portable";
import { portableModels } from "../../../contracts/shared-models";
import { useEffect, useState } from "react";
import { providerTests, testProvider } from "../adapters/diagnostics";
import { Checkbox } from "../../../ui/checkbox";
import { Select } from "../../../ui/select";
import { Input } from "../../../ui/input";
import {
  readAiProviderPreferences,
  readProviderKey,
  removeProviderKey,
  saveAiProviderSettings,
  saveProviderKey,
  unlockProviderKey,
} from "../adapters/settings";
import {
  defaults,
  efforts,
  maxProviderModels,
  modelCatalogKey,
  validModelId,
  tiers,
  type AiProviderSettings,
  type ModelCatalog,
} from "../domain/settings";

const modelPresets = ["gpt-6.2-sol", "gpt-6.2-astra"];
const emptyModels = { model: "", models: [] };

export function AiProviderPreferences() {
  const [suggested, setSuggested] = useState<string[]>([]);
  const [profile, setProfile] =
    useState<Awaited<ReturnType<typeof readAiProviderPreferences>>>();
  const [settings, setSettings] = useState<AiProviderSettings>(defaults);
  const [secret, setSecret] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [sync, setSync] = useState(false);
  const [keyStatus, setKeyStatus] = useState("");
  const [catalog, setCatalog] = useState<ModelCatalog>({});
  const [modelInput, setModelInput] = useState("");
  const [testing, setTesting] = useState("");
  const [testResult, setTestResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function status(id: string, configured: AiProviderSettings) {
    const key = await readProviderKey(id, configured);
    setKeyStatus(
      key.synced
        ? key.key
          ? "Synced key unlocked"
          : "Synced key locked"
        : key.key
          ? "Key saved on this device"
          : "No key saved",
    );
    setSync(key.synced);
  }

  useEffect(() => {
    let live = true;
    void readAiProviderPreferences()
      .then((result) => {
        if (!live) return;
        setProfile(result);
        void localSettings(result.id)
          .then(({ accepted }) => {
            if (live && accepted)
              setSuggested([
                ...new Set(
                  availableModels(accepted.record)
                    .filter(
                      (item) =>
                        item.provider === "openai" &&
                        ["general", "fast"].includes(item.task),
                    )
                    .map((item) => item.model),
                ),
              ]);
          })
          .catch(() => undefined);
        setSettings(result.settings);
        setCatalog(result.catalog);
        return status(result.id, result.settings);
      })
      .catch(() => {
        if (live) setError("Could not load AI provider settings.");
      });
    return () => {
      live = false;
    };
  }, []);

  async function act(task: () => Promise<void>, success: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
      setNotice(success);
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

  const modelKey = modelCatalogKey(settings);
  const selection =
    catalog[modelKey] ??
    (settings.provider === "openai" ? defaults : emptyModels);
  function addModel() {
    const model = modelInput.trim();
    if (
      !validModelId(model) ||
      selection.models.includes(model) ||
      selection.models.length >= maxProviderModels
    )
      return;
    setCatalog({
      ...catalog,
      [modelKey]: {
        model: selection.model || model,
        models: [...selection.models, model],
      },
    });
    setModelInput("");
  }

  return (
    <section
      className="workflow-settings"
      id="ai-provider"
      tabIndex={-1}
      aria-label="AI provider settings"
    >
      <p>
        Configure a provider and its models for this profile. The AI Assistant
        sidebar has its own model picker. For optional Page Scripts
        explanations, see{" "}
        <a href="#Page%20rules%7Cdesktop-explanations">Page rules</a>.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!profile || !selection.model || modelInput.trim()) return;
          void act(async () => {
            await saveAiProviderSettings(profile.id, {
              ...settings,
              model: selection.model,
              models: selection.models,
            });
            const saved = await readAiProviderPreferences();
            setSettings(saved.settings);
            setProfile(saved);
            setCatalog(saved.catalog);
            await status(saved.id, saved.settings);
          }, "Provider settings saved.");
        }}
      >
        <label className="field">
          Provider
          <Select
            aria-label="Provider"
            value={settings.provider}
            onValueChange={(value) => {
              const provider = value === "custom" ? "custom" : "openai";
              setSettings(
                provider === "custom"
                  ? {
                      ...defaults,
                      provider,
                      base:
                        Object.keys(catalog)
                          .find((key) => key.startsWith("custom "))
                          ?.slice(7) ?? "",
                      api: "chat",
                      tier: "provider",
                      effort: "provider",
                    }
                  : defaults,
              );
              setModelInput("");
            }}

            options={[
              ["openai", "OpenAI"],
              ["custom", "OpenAI-compatible provider"],
            ]}
            disabled={busy}
          />
        </label>
        {settings.provider === "custom" && (
          <>
            <label className="field">
              API base URL
              <Input
                value={settings.base}
                placeholder="https://example.com/v1"
                onChange={(event) => {
                  setSettings({ ...settings, base: event.currentTarget.value });
                }}
              />
            </label>
            <label className="field">
              Conversations base URL (optional)
              <Input
                id="ai-provider-conversations"
                value={settings.conversationBase ?? ""}
                placeholder="Use API base URL"
                aria-describedby="ai-provider-conversations-help"
                onChange={(event) => {
                  setSettings({
                    ...settings,
                    conversationBase: event.currentTarget.value,
                  });
                }}
              />
            </label>
            <p className="muted" id="ai-provider-conversations-help">
              On this device, AI Assistant sends its saved API key, chats, and
              replies to this URL. Leave it blank to use the API base URL.
            </p>
            <label className="field">
              API format
              <Select
                aria-label="API format"
                value={settings.api}
                onValueChange={(value) => {
                  setSettings({
                    ...settings,
                    api: value === "chat" ? "chat" : "responses",
                  });
                }}

                options={[
                  ["chat", "Chat Completions"],
                  ["responses", "Responses"],
                ]}
                disabled={busy}
              />
            </label>
          </>
        )}
        <label className="field">
          Task model
          <Select
            aria-label="Task model"
            aria-describedby="ai-provider-model-help"
            id="ai-provider-model"
            value={selection.model}
            placeholder="Add a model below"
            onValueChange={(model) => {
              setCatalog({ ...catalog, [modelKey]: { ...selection, model } });
            }}
            options={selection.models.map((model) => [model, model])}
            disabled={busy || !selection.models.length}
          />
        </label>
        <p className="muted" id="ai-provider-model-help">
          Used for Page Scripts search, standalone explanations and other AI
          tasks.
        </p>
        <details>
          <summary>Manage models</summary>
          {settings.provider === "openai" && suggested.length > 0 && (
            <p className="muted">
              Suggested on this device · {suggested.join(", ")}. Add a model and
              save to change this profile.
            </p>
          )}
          <label className="field">
            Model ID
            <Input
              value={modelInput}
              maxLength={180}
              list={
                settings.provider === "openai"
                  ? "openai-model-presets"
                  : undefined
              }
              placeholder="Enter a model ID"
              disabled={busy}
              onChange={(event) => {
                setModelInput(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                addModel();
              }}
            />
          </label>
          {settings.provider === "openai" && (
            <datalist id="openai-model-presets">
              {[
                ...new Set([
                  ...suggested,
                  ...modelPresets,
                  ...portableModels
                    .filter(
                      (item) =>
                        item.provider === "openai" &&
                        item.tasks.some((task) => task === "general"),
                    )
                    .map(({ model }) => model),
                ]),
              ]
                .filter((id) => !selection.models.includes(id))
                .map((id) => (
                  <option value={id} key={id} />
                ))}
            </datalist>
          )}
          <button
            type="button"
            onClick={addModel}
            disabled={
              busy ||
              !validModelId(modelInput.trim()) ||
              selection.models.includes(modelInput.trim()) ||
              selection.models.length >= maxProviderModels
            }
          >
            Add model
          </button>
          {selection.models.length === maxProviderModels && (
            <p className="muted">Remove a model to add another.</p>
          )}
          <ul>
            {selection.models.map((model) => (
              <li key={model} className="custom-row">
                <span>{model}</span>
                {model !== selection.model && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Remove model ${model}`}
                    onClick={() => {
                      setCatalog({
                        ...catalog,
                        [modelKey]: {
                          ...selection,
                          models: selection.models.filter((id) => id !== model),
                        },
                      });
                    }}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
        <label className="field">
          Default service tier
          <Select
            aria-label="Default service tier"
            aria-describedby="ai-provider-generation-help"
            id="ai-provider-tier"
            value={settings.tier}
            onValueChange={(value) => {
              setSettings({
                ...settings,
                tier: tiers.find((item) => item === value) ?? "provider",
              });
            }}

            options={tiers.map((tier) => [
              tier,
              tier === "provider"
                ? "Provider default"
                : tier === "default"
                  ? "Standard"
                  : tier === "priority"
                    ? "Fast"
                    : tier,
            ])}
            disabled={busy}
          />
        </label>
        <label className="field">
          Default reasoning effort
          <Select
            aria-label="Default reasoning effort"
            aria-describedby="ai-provider-generation-help"
            id="ai-provider-effort"
            value={settings.effort}
            onValueChange={(value) => {
              setSettings({
                ...settings,
                effort: efforts.find((item) => item === value) ?? "provider",
              });
            }}

            options={efforts
              .filter(
                (effort) =>
                  settings.provider !== "openai" ||
                  !modelPresets.includes(selection.model) ||
                  (effort !== "none" && effort !== "minimal"),
              )
              .map((effort) => [
                effort,
                effort === "provider" ? "Provider default" : effort,
              ])}
            disabled={busy}
          />
        </label>
        <p className="muted" id="ai-provider-generation-help">
          The task model uses these settings for Page Scripts and other AI
          tasks. AI Assistant follows them when its sidebar pickers are set to
          Default.
        </p>
        <label className="check">
          <Checkbox
            checked={settings.localChats === true}
            onCheckedChange={(checked) => {
              setSettings({ ...settings, localChats: checked === true });
            }}
          />
          Use local chat instead of the Conversations API
        </label>
        <p className="muted">
          Recent messages use Chrome Sync. The assistant sends prompts and
          requested tool results to the provider as needed.
        </p>
        <button
          type="submit"
          disabled={
            busy || !profile || !selection.model || Boolean(modelInput.trim())
          }
        >
          Save provider
        </button>
      </form>
      {profile && (
        <fieldset>
          <legend>API tests</legend>
          <p className="muted">
            Uses the saved provider and task model with small test prompts.
          </p>
          <div className="settings-actions">
            {providerTests.map(([id, label]) => (
              <button
                key={id}
                type="button"
                disabled={busy || Boolean(testing)}
                onClick={() => {
                  setTesting(id);
                  setTestResult(`${label} running…`);
                  void testProvider(profile, id)
                    .then(
                      () => {
                        setTestResult(`${label} passed.`);
                      },
                      (error: unknown) => {
                        setTestResult(
                          `${label} failed. ${error instanceof Error ? error.message : "Request failed."}`,
                        );
                      },
                    )
                    .finally(() => {
                      setTesting("");
                    });
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <p role="status">{testResult}</p>
        </fieldset>
      )}
      {profile && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void act(
              async () => {
                if (secret.trim())
                  await saveProviderKey(
                    profile.id,
                    profile.settings,
                    secret.trim(),
                    sync ? passphrase : undefined,
                  );
                else if (sync && passphrase)
                  await unlockProviderKey(
                    profile.id,
                    profile.settings,
                    passphrase,
                  );
                else throw Error("Enter an API key or unlock the synced key.");
                setSecret("");
                setPassphrase("");
                await status(profile.id, profile.settings);
              },
              secret ? "API key saved." : "Synced key unlocked.",
            );
          }}
        >
          <p className="muted">
            {keyStatus} for {new URL(profile.settings.base).host}.
          </p>
          <label className="field">
            API key
            <Input
              id="ai-provider-key"
              type="password"
              autoComplete="new-password"
              value={secret}
              onChange={(event) => {
                setSecret(event.currentTarget.value);
              }}
            />
          </label>
          <label className="check">
            <Checkbox
              aria-label="Sync this key with a passphrase"
              checked={sync}
              disabled={!profile.shared && !sync}
              onCheckedChange={(checked) => {
                setSync(checked === true);
              }}
            />
            Sync this key with a passphrase
          </label>
          {!profile.shared && (
            <p className="muted">
              Key sync is available for profiles with Chrome Sync enabled.
            </p>
          )}
          {sync && (
            <label className="field">
              Sync passphrase
              <Input
                type="password"
                autoComplete={secret ? "new-password" : "current-password"}
                value={passphrase}
                onChange={(event) => {
                  setPassphrase(event.currentTarget.value);
                }}
              />
            </label>
          )}
          <div className="settings-actions">
            <button
              type="submit"
              disabled={busy || (!secret && !(sync && passphrase))}
            >
              {!secret && sync ? "Unlock synced key" : "Save API key"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await removeProviderKey(profile.id, profile.settings);
                  setSecret("");
                  setPassphrase("");
                  await status(profile.id, profile.settings);
                }, "API key removed.")
              }
            >
              Remove key
            </button>
          </div>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
