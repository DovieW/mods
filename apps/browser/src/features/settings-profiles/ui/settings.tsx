import { useEffect, useRef, useState } from "react";
import type {
  Profile,
  ProfileState,
} from "../../../core/settings-profiles/model";
import { Input } from "../../../ui/input";
import { Checkbox } from "../../../ui/checkbox";
import { profileOptions, profileSources } from "../adapters/options";
import { ProfileRecovery } from "./recovery";

export function useEditingProfile() {
  const [profile, setProfile] = useState<Profile>();
  useEffect(() => {
    let active = true;
    const update = () => {
      void profileOptions.context().then(
        (value) => {
          if (active) setProfile(value);
        },
        () => {
          if (active) setProfile(undefined);
        },
      );
    };
    update();
    const dispose = profileOptions.watch(update);
    return () => {
      active = false;
      dispose();
    };
  }, []);
  return profile;
}

export function ProfileEditorNotice({
  profile,
}: {
  profile: Profile | undefined;
}) {
  if (!profile) return null;
  return (
    <p className="muted profile-context">
      Editing <strong>{profile.name}</strong> ·{" "}
      {profile.shared ? "Chrome Sync" : "Device only"} ·{" "}
      <a href="#Profiles">Manage profiles</a>
    </p>
  );
}

export function ProfilesSettings() {
  const [state, setState] = useState<ProfileState>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [confirm, setConfirm] = useState<string>();
  const importInput = useRef<HTMLInputElement>(null);
  function failure(reason: unknown) {
    setError(
      reason instanceof Error ? reason.message : "Could not update profiles.",
    );
  }
  useEffect(() => {
    let active = true;
    const refresh = () =>
      void profileOptions.read().then(
        (value) => {
          if (active) setState(value);
        },
        (reason: unknown) => {
          if (active) failure(reason);
        },
      );
    refresh();
    const stop = profileOptions.watch(refresh);
    return () => {
      active = false;
      stop();
    };
  }, []);
  async function act(task: () => Promise<ProfileState>) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      setState(await task());
    } catch (reason) {
      failure(reason);
    } finally {
      setBusy(false);
    }
  }

  const profiles = state
    ? [
        ...state.enabled.flatMap(
          (id) => state.profiles.find((profile) => profile.id === id) ?? [],
        ),
        ...state.profiles.filter(
          (profile) => !state.enabled.includes(profile.id),
        ),
      ]
    : [];
  return (
    <section
      className="workflow-settings"
      id="settings-profiles"
      aria-label="Manage settings profiles"
    >
      <p>
        Choose which profiles apply in this browser. The override wins
        conflicts, then the remaining enabled profiles apply in the order shown.
        Use Edit to change a specific profile. Use Apply on this browser to
        enable a synced profile and give it priority here.
      </p>
      <form
        aria-labelledby="create-profile"
        onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            const updated = await profileOptions.create(name);
            setName("");
            return updated;
          });
        }}
      >
        <fieldset disabled={busy || !state}>
          <legend id="create-profile">Create a profile</legend>
          <label className="field">
            Profile name
            <Input
              name="profileName"
              required
              maxLength={60}
              value={name}
              onChange={(event) => {
                setName(event.currentTarget.value);
              }}
            />
          </label>
          <div className="settings-actions">
            <button type="submit">Create profile</button>
            <button type="button" onClick={() => importInput.current?.click()}>
              Import profile
            </button>
            <input
              ref={importInput}
              hidden
              type="file"
              aria-label="Profile file"
              accept=".json,application/json"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void act(() => profileOptions.import(file));
              }}
            />
          </div>
        </fieldset>
      </form>
      {state && (
        <fieldset disabled={busy}>
          <legend>Profiles on this browser</legend>
          <label className="check">
            <input
              type="radio"
              name="profileOverride"
              checked={!state.override}
              onChange={() => void act(() => profileOptions.override(null))}
            />
            Use enabled profile order
          </label>
          <ul className="custom-list">
            {profiles.map((profile) => {
              const index = state.enabled.indexOf(profile.id);
              const enabled = index >= 0;
              return (
                <li className="custom-row" key={profile.id}>
                  <div>
                    <strong>{profile.name}</strong>
                    <small className="profile-sharing">
                      {profile.shared ? "Chrome Sync" : "Device only"}
                    </small>
                    <label className="check">
                      <Checkbox
                        checked={enabled}
                        onCheckedChange={(checked) =>
                          void act(() =>
                            profileOptions.toggle(profile.id, checked === true),
                          )
                        }
                      />{" "}
                      Enable {profile.name}
                    </label>
                    <label className="check">
                      <input
                        type="radio"
                        name="profileOverride"
                        disabled={!enabled}
                        checked={state.override === profile.id}
                        onChange={() =>
                          void act(() => profileOptions.override(profile.id))
                        }
                      />{" "}
                      Use {profile.name} as override
                    </label>
                  </div>
                  <div className="settings-actions">
                    {profile.shared && state.override !== profile.id && (
                      <button
                        type="button"
                        onClick={() =>
                          void act(() => profileOptions.applyHere(profile.id))
                        }
                      >
                        Apply {profile.name} on this browser
                      </button>
                    )}
                    <a href={profileOptions.url(profile.id)}>
                      Edit {profile.name}
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        profileOptions.export(profile);
                      }}
                    >
                      Export
                    </button>
                    {enabled && state.enabled.length > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={index <= 0}
                          aria-label={`Move ${profile.name} up`}
                          onClick={() =>
                            void act(() => profileOptions.move(profile.id, -1))
                          }
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          disabled={index + 1 >= state.enabled.length}
                          aria-label={`Move ${profile.name} down`}
                          onClick={() =>
                            void act(() => profileOptions.move(profile.id, 1))
                          }
                        >
                          ↓
                        </button>
                      </>
                    )}
                    {profile.shared ? (
                      <button
                        type="button"
                        onClick={() =>
                          void act(() =>
                            profileOptions.share(profile.id, false),
                          )
                        }
                      >
                        Keep on this device
                      </button>
                    ) : confirm === profile.id ? (
                      <>
                        <span>
                          Share this profile’s settings and rules through Chrome
                          Sync.
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirm(undefined);
                            void act(() =>
                              profileOptions.share(profile.id, true),
                            );
                          }}
                        >
                          Share profile
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirm(undefined);
                          }}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setConfirm(profile.id);
                        }}
                      >
                        Sync profile
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      {state && (
        <details>
          <summary>Effective settings sources</summary>
          <dl>
            {profileSources(state).map(({ key, label, names }) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{names.join(", ")}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      <ProfileRecovery
        busy={busy}
        recover={(id) => {
          void act(async () => {
            const next = await profileOptions.recover(id);
            setStatus(
              `Recovered ${next.profiles.at(-1)?.name} as a disabled profile.`,
            );
            return next;
          });
        }}
      />
      {status && <p role="status">{status}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
