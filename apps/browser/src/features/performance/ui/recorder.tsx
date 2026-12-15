import { useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import type {
  Recorder,
  RecorderSettings,
} from "../../../contracts/performance";

export function RecorderControls({
  recorder,
  busy,
  configure,
  test,
}: {
  recorder: Recorder;
  busy: boolean;
  configure: (settings: RecorderSettings) => void;
  test: () => void;
}) {
  const settings = recorder.settings;
  const [draft, setDraft] = useState(settings);
  const flags = [
    ["systemCpu", "systemThreshold", "High system CPU", "At or above"],
    ["chromeCpu", "chromeThreshold", "High Chrome CPU", "At or above"],
    ["lowRam", "ramThreshold", "Low available RAM", "Below"],
  ] as const;
  const mode = settings.mode;
  return (
    <div className="perf-recorder">
      <div className="perf-actions">
        {mode !== "recording" && (
          <button
            disabled={busy}
            onClick={() => {
              configure({ ...settings, mode: "recording" });
            }}
          >
            {mode === "paused" ? "Resume recording" : "Start desktop recorder"}
          </button>
        )}
        {mode === "recording" && (
          <button
            disabled={busy}
            onClick={() => {
              configure({ ...settings, mode: "paused" });
            }}
          >
            Pause recording
          </button>
        )}
        {mode !== "off" && (
          <button
            disabled={busy}
            onClick={() => {
              configure({ ...settings, mode: "off" });
            }}
          >
            Stop and turn off at login
          </button>
        )}
        {mode === "recording" && !recorder.running && (
          <button
            disabled={busy}
            onClick={() => {
              configure(settings);
            }}
          >
            Restart recorder
          </button>
        )}
      </div>
      <details>
        <summary>Desktop alert rules</summary>
        <p className="muted">
          Each alert needs three consecutive 15-second samples, a recovery
          before it can repeat, and at least ten minutes between alerts of the
          same kind.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            configure({ ...draft, mode });
          }}
        >
          <fieldset disabled={busy}>
            <label className="perf-check">
              <Checkbox
                checked={draft.mute}
                onCheckedChange={(value) => {
                  setDraft({ ...draft, mute: value === true });
                }}
              />
              Mute all performance alerts
            </label>
            <div className="perf-thresholds">
              {flags.map(([key, field, label, condition]) => (
                <div key={key}>
                  <label className="perf-check">
                    <Checkbox
                      checked={draft[key]}
                      onCheckedChange={(value) => {
                        setDraft({ ...draft, [key]: value === true });
                      }}
                    />
                    {label}
                  </label>
                  <label className="perf-threshold">
                    {condition}
                    <Input
                      type="number"
                      min={1}
                      max={100}
                      required
                      aria-label={label + " threshold"}
                      value={draft[field] || ""}
                      onChange={(event) => {
                        setDraft({
                          ...draft,
                          [field]: event.currentTarget.valueAsNumber || 0,
                        });
                      }}
                    />
                    %
                  </label>
                </div>
              ))}
            </div>
            <div className="perf-actions">
              <button type="submit">Save alert rules</button>
              <button type="button" onClick={test}>
                Send test notification
              </button>
              {recorder.notification && !recorder.notification.ok && (
                <span className="perf-warning">
                  The last notification could not be sent.
                </span>
              )}
            </div>
          </fieldset>
        </form>
      </details>
    </div>
  );
}
