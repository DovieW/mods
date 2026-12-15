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
}: {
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
  const mode = prefs.mode;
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
      {mode === "chunks" && (
        <>
          <label>
            Maximum chunk length (seconds)
            <Input
              type="number"
              min={2}
              max={60}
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
      <p className="muted">
        Set the meeting limit to 0 to record until you stop.
      </p>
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
