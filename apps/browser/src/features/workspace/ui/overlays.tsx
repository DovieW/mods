import { useState, useEffect } from "react";
import { Input } from "../../../ui/input";
import { noticeLabels } from "../../../platform/storage/overlay-times";
import { loadTimes, saveTimes, type Times } from "../adapters/overlays";
export function OverlaySettings() {
  const [times, setTimes] = useState<Times>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadTimes().then(
      (value) => {
        if (alive) setTimes(value);
      },
      () => {
        if (alive) setMessage("Couldn’t load overlay settings.");
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  return (
    <>
      {times && (
        <form
          key={JSON.stringify(times)}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const next = { ...times };
            for (const key of Object.keys(next) as (keyof Times)[])
              next[key] = Number(data.get(key));
            setBusy(true);
            void saveTimes(next, times)
              .then(
                () => {
                  setTimes(next);
                  setMessage("Overlay settings saved.");
                },
                () => {
                  setMessage("Couldn’t save overlay settings.");
                },
              )
              .finally(() => {
                setBusy(false);
              });
          }}
          onInput={() => {
            setMessage("");
          }}
        >
          <h3>Page notices</h3>
          <p>
            Enter seconds, or 0 to keep a notice until you dismiss it. Hover or
            focus a notice to pause dismissal.
          </p>
          {Object.entries({
            ...noticeLabels,
            duration: "Playback speed",
            seekDuration: "Seek forward or back",
          }).map(([key, label]) => {
            const playback = key === "duration" || key === "seekDuration";
            return (
              <div key={key}>
                {key === "duration" && (
                  <>
                    <h3>Playback indicators</h3>
                    <p>
                      Choose 0.3 to 120 seconds. Customize the look in Playback
                      Speed.
                    </p>
                  </>
                )}
                <label className="field">
                  {label} (seconds)
                  <Input
                    id={"overlay-" + key}
                    name={key}
                    type="number"
                    min={playback ? 0.3 : 0}
                    step={playback ? 0.1 : 1}
                    max={120}
                    required
                    defaultValue={times[key as keyof Times]}
                    disabled={busy}
                  />
                </label>
              </div>
            );
          })}
          <div className="playback-buttons">
            <button type="submit" disabled={busy}>
              Save overlay settings
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={(event) => {
                for (const input of event.currentTarget.form?.querySelectorAll(
                  "input",
                ) ?? [])
                  input.value = "5";
                setMessage("Save to use five seconds for every overlay.");
              }}
            >
              Reset to 5 seconds
            </button>
          </div>
        </form>
      )}
      <p role="status">{message}</p>
    </>
  );
}
