import { useEffect, useState } from "react";
import {
  chunkModel,
  realtimeModel,
  type MeetingPreferences,
} from "../../../contracts/meeting";
import { Input } from "../../../ui/input";
import { Select } from "../../../ui/select";
import {
  readMeetingPreferences,
  saveMeetingPreferences,
  watchMeetingPreferences,
} from "../adapters/storage";

export function MeetingPreferencesPanel({
  onDirty,
  fixedMode,
}: {
  fixedMode?: MeetingPreferences["mode"] | undefined;
  onDirty: (value: boolean) => void;
}) {
  const [prefs, setPrefs] = useState<MeetingPreferences>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    function refresh() {
      void readMeetingPreferences().then(
        (value) => {
          if (alive) setPrefs(value);
        },
        () => {
          if (alive) setError("Couldn’t read transcription settings.");
        },
      );
    }
    refresh();
    const unwatch = watchMeetingPreferences(refresh);
    return () => {
      alive = false;
      unwatch();
    };
  }, []);

  if (!prefs) return error ? <p role="alert">{error}</p> : null;
  const mode = fixedMode ?? prefs.mode;
  const modelField = mode === "chunks" ? "chunkModel" : "realtimeModel";
  const preset = mode === "chunks" ? chunkModel : realtimeModel;
  const model = prefs[modelField];
  function update(change: Partial<MeetingPreferences>) {
    setPrefs((value) => value && { ...value, ...change });
    setStatus("");
    setError("");
    onDirty(true);
  }

  return (
    <form
      className="workflow-settings"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        void saveMeetingPreferences(prefs)
          .then(
            () => {
              onDirty(false);
              setStatus("Transcription settings saved.");
            },
            (failure: unknown) => {
              setError(
                failure instanceof Error
                  ? failure.message
                  : "Couldn’t save transcription settings.",
              );
            },
          )
          .finally(() => {
            setBusy(false);
          });
      }}
    >
      {fixedMode ? (
        <p className="muted">
          {fixedMode === "chunks"
            ? "Groq transcribes successive chunks into a single transcript."
            : "This model streams live text."}
        </p>
      ) : (
        <>
          <label htmlFor="meeting-mode">Transcription mode</label>
          <Select
            id="meeting-mode"
            value={mode}
            options={[
              ["chunks", "Chunks"],
              ["realtime", "Realtime"],
            ]}
            onValueChange={(value) => {
              update({ mode: value === "realtime" ? "realtime" : "chunks" });
            }}
          />
          <label htmlFor="meeting-model">Transcription model</label>
          <Select
            id="meeting-model"
            value={model === preset ? preset : "custom"}
            options={[
              [preset, preset],
              ["custom", "Custom model ID"],
            ]}
            onValueChange={(value) => {
              update({ [modelField]: value === "custom" ? "" : preset });
            }}
          />
          {model !== preset && (
            <label>
              Custom model ID
              <Input
                required
                value={model}
                maxLength={150}
                spellCheck={false}
                onChange={(event) => {
                  update({ [modelField]: event.currentTarget.value });
                }}
              />
            </label>
          )}
        </>
      )}
      {mode === "chunks" && (
        <>
          <p className="muted">
            One transcript per Meeting. Longer batches delay new text and
            Assistant context until the batch finishes. Send a chunk early at
            any time.
          </p>
          <div className="settings-actions">
            {[6, 60, 300, 480].map((n) => (
              <button
                type="button"
                key={n}
                onClick={() => {
                  update({ chunkSeconds: n });
                }}
              >
                {n === 6 ? "Live · 6 s" : String(n / 60) + " min"}
              </button>
            ))}
          </div>
          <label>
            Maximum chunk length (seconds)
            <Input
              type="number"
              min={2}
              max={480}
              step={1}
              required
              value={prefs.chunkSeconds || ""}
              onChange={(event) => {
                update({ chunkSeconds: Number(event.currentTarget.value) });
              }}
            />
          </label>
          <label>
            Chunk overlap (seconds)
            <Input
              type="number"
              min={0}
              max={5}
              step={0.5}
              required
              value={prefs.overlapSeconds}
              onChange={(event) => {
                update({ overlapSeconds: Number(event.currentTarget.value) });
              }}
            />
          </label>
        </>
      )}
      <label>
        Safe Stop · pause after silence (minutes)
        <Input
          type="number"
          min={0}
          max={120}
          step={1}
          required
          value={prefs.silenceMinutes ?? 5}
          onChange={(e) => {
            update({ silenceMinutes: Number(e.currentTarget.value) });
          }}
        />
      </label>
      <p className="muted">
        Set to 0 to disable. Desktop output through Desktop Mods finishes after
        both intervals without transcript activity.
      </p>
      {!!(prefs.silenceMinutes ?? 5) && (
        <label>
          Finish and save after automatic pause (minutes)
          <Input
            type="number"
            min={1}
            max={120}
            step={1}
            required
            value={prefs.pauseMinutes ?? 10}
            onChange={(e) => {
              update({ pauseMinutes: Number(e.currentTarget.value) });
            }}
          />
        </label>
      )}
      <label>
        Meeting time limit (minutes)
        <Input
          type="number"
          min={0}
          max={480}
          step={1}
          value={prefs.meetingMinutes}
          onChange={(event) => {
            update({ meetingMinutes: Number(event.currentTarget.value) });
          }}
        />
      </label>
      <p className="muted">Set to 0 for no fixed time limit.</p>
      <div className="settings-actions">
        <button type="submit" disabled={busy}>
          Save transcription settings
        </button>
      </div>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
