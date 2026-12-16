import { useEffect, useState } from "react";
import {
  policies,
  configure,
  useKol,
  useDesktop,
  workflows,
  type Policy,
  type Workflow,
  type Policies,
} from "../adapters/policy";
import { requestDesktopStatus, batchRoute } from "../adapters/desktop";
import { notify } from "../adapters/local";
import type { Run } from "./setup";

export function Saving({
  profile,
  run,
  refresh,
}: {
  profile: string;
  run: Run;
  refresh: () => void;
}) {
  const [kind, choose] = useState<Workflow>("meeting");
  const [settings, set] = useState<Policies>();
  const [available, show] =
    useState<Awaited<ReturnType<typeof requestDesktopStatus>>>();
  const [waiting, wait] = useState(false);
  useEffect(() => {
    let active = true;
    void policies(profile).then((current) => {
      if (active) set(current);
    });
    return () => {
      active = false;
    };
  }, [profile]);
  if (!settings) return null;
  const value = settings[kind];
  const preferred = available?.default;
  function change(patch: Partial<Policy>) {
    persist(() => configure(profile, kind, { ...value, ...patch }));
  }
  function persist(save: () => Promise<Policies>) {
    wait(true);
    run(async () => {
      try {
        set(await save());
        notify("library");
        refresh();
      } finally {
        wait(false);
      }
    });
  }
  return (
    <details>
      <summary>Transcription accounts and history</summary>
      <div className="column">
        <label>
          Save settings for
          <select
            value={kind}
            onChange={(e) => {
              choose(e.currentTarget.value as Workflow);
            }}
          >
            {Object.entries(workflows).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            run(async () => {
              show(await requestDesktopStatus());
            });
          }}
        >
          Load Desktop Mods accounts
        </button>
        {preferred && (
          <button
            type="button"
            disabled={waiting}
            onClick={() => {
              persist(() => useDesktop(profile, preferred));
            }}
          >
            Use {preferred.name} · {preferred.model} for{" "}
            {batchRoute(preferred)
              ? "all four workflows"
              : "Meetings (live only)"}
          </button>
        )}
        <button
          type="button"
          disabled={waiting}
          onClick={() => {
            persist(() => useKol(profile));
          }}
        >
          Send all new saved transcripts to Kol
        </button>
        {(kind !== "meeting" || available || value.route) && (
          <label>
            Transcription account
            <select
              disabled={waiting}
              value={
                value.route
                  ? JSON.stringify(value.route)
                  : (value.browserModel ?? "")
              }
              onChange={(e) => {
                const choice = e.currentTarget.value;
                const route = available?.choices.find(
                  (r) => JSON.stringify(r) === choice,
                );
                change({
                  route,
                  browserModel: route ? undefined : choice || undefined,
                });
              }}
            >
              <option value="">
                {kind === "meeting"
                  ? "Use the meeting selector"
                  : kind === "voice"
                    ? "Existing desktop helper"
                    : "Browser AI provider"}
              </option>
              {kind === "voice" && (
                <option value="openai">Browser AI provider</option>
              )}
              {kind !== "meeting" && (
                <>
                  <option value="whisper-large-v3-turbo">
                    Browser · Groq Whisper Large v3 Turbo
                  </option>
                  <option value="whisper-large-v3">
                    Browser · Groq Whisper Large v3
                  </option>
                </>
              )}
              {value.route &&
                !available?.choices.some(
                  (r) => JSON.stringify(r) === JSON.stringify(value.route),
                ) && (
                  <option value={JSON.stringify(value.route)}>
                    {value.route.name} · {value.route.model}
                  </option>
                )}
              {available?.choices
                .filter((r) => kind === "meeting" || batchRoute(r))
                .map((r) => (
                  <option key={r.account + r.model} value={JSON.stringify(r)}>
                    {r.name} · {r.model}
                    {r.account === available.default?.account &&
                    r.model === available.default.model
                      ? " · Desktop default"
                      : ""}
                  </option>
                ))}
            </select>
          </label>
        )}
        {available && !available.choices.length && (
          <small>
            Approve an account for Meeting and voice tools in Desktop Mods → AI
            Providers.
          </small>
        )}
        <label>
          Save new transcripts to
          <select
            disabled={waiting}
            value={value.save ? value.destination : "none"}
            onChange={(e) => {
              const target = e.currentTarget.value;
              change(
                target === "none"
                  ? { save: false }
                  : {
                      save: true,
                      destination: target === "kol" ? "kol" : "local",
                    },
              );
            }}
          >
            <option value="local">Browser Mods on this device</option>
            <option value="kol">Kol library</option>
            {kind !== "meeting" && <option value="none">Don’t save</option>}
          </select>
        </label>
        {kind === "meeting" ? (
          <small>
            Only the transcript, notes and visuals you capture are saved. Audio
            is used for transcription.
          </small>
        ) : (
          value.save && (
            <label className="row">
              <input
                type="checkbox"
                disabled={waiting}
                checked={value.audio}
                onChange={(e) => {
                  change({ audio: e.currentTarget.checked });
                }}
              />{" "}
              Keep original audio
            </label>
          )
        )}
        <small>
          Applies to future {workflows[kind].toLowerCase()}. Saved entries stay
          until you delete them. If Kol is unavailable, a recovery draft stays
          here until you retry or delete it.
        </small>
      </div>
    </details>
  );
}
