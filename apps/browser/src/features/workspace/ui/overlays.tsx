import { useState, useEffect } from "react";
import { Input } from "../../../ui/input";
import { defaultOverlaySeconds } from "../../../contracts/overlay";
import { noticeLabels } from "../../../platform/storage/overlay-times";
import { loadTimes, saveTimes, type Times } from "../adapters/overlays";
import { optionsHash } from "../domain/settings-catalog";
const labels = {
  ...noticeLabels,
  duration: "Playback speed",
  seekDuration: "Seek forward or back",
};
type Key = keyof typeof labels;
const owners: Record<Key, string> = {
  markdown: "Page Markdown",
  dark: "Dark mode",
  slow: "Performance",
  tools: "WebMCP inspector",
  duration: "Playback Speed",
  seekDuration: "Playback Speed",
  capture: "Screenshots",
  captureError: "Screenshots",
};
const keys = Object.keys(owners) as Key[];
export function OverlaySettings({ page = "Overlays" }: { page?: string }) {
  const all = page === "Overlays";
  const rows = keys.filter((key) => all || owners[key] === page);
  if (!rows.length || page === "Playback Speed") return null;
  return <OverlayForm key={page} rows={rows} all={all} />;
}
function OverlayForm({ rows, all }: { rows: Key[]; all: boolean }) {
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
  function apply(form: HTMLFormElement | null, value: string, targets = rows) {
    if (!form) return;
    for (const key of targets) {
      const field = form.elements.namedItem(key);
      if (field instanceof HTMLInputElement) field.value = value;
    }
    const progress = form.elements.namedItem("progress");
    if (targets === rows && progress instanceof HTMLInputElement)
      progress.checked = Number(value) > 0;
    setMessage("Save to apply changes.");
  }
  return (
    <section className="overlay-times">
      {!all && <h3>Overlays</h3>}
      <p>
        Choose up to 120 seconds. Set 0 to turn an overlay off.{" "}
        {!all && <a href={optionsHash("Overlays")}>Manage all overlays</a>}
      </p>
      {times && (
        <form
          key={JSON.stringify(times)}
          onInput={() => {
            setMessage("Save to apply changes.");
          }}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const next = { ...times };
            for (const key of rows) next[key] = Number(data.get(key));
            if (rows.includes("capture")) next.progress = data.has("progress");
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
        >
          <fieldset disabled={busy}>
            {all && (
              <div className="settings-actions">
                <label>
                  All timers{" "}
                  <Input
                    type="number"
                    aria-label="All timers (seconds)"
                    name="bulk"
                    min={0}
                    max={120}
                    step="any"
                    defaultValue={defaultOverlaySeconds}
                  />
                </label>
                <button
                  type="button"
                  onClick={(e) => {
                    const form = e.currentTarget.form;
                    const field = form?.elements.namedItem("bulk");
                    if (
                      field instanceof HTMLInputElement &&
                      field.value &&
                      field.reportValidity()
                    )
                      apply(form, field.value);
                  }}
                >
                  Apply to all
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    apply(e.currentTarget.form, "0");
                  }}
                >
                  Turn all off
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    apply(e.currentTarget.form, String(defaultOverlaySeconds));
                  }}
                >
                  Reset to {defaultOverlaySeconds} seconds
                </button>
              </div>
            )}
            {rows.map((key) => (
              <div className="overlay-row" key={key}>
                <div>
                  <label htmlFor={"overlay-" + key}>{labels[key]}</label>
                  {all && <a href={optionsHash(owners[key])}>{owners[key]}</a>}
                </div>
                <Input
                  id={"overlay-" + key}
                  aria-label={labels[key] + " (seconds)"}
                  name={key}
                  type="number"
                  min={0}
                  max={120}
                  step="any"
                  required
                  defaultValue={times[key]}
                />
                <span>sec</span>
                <button
                  type="button"
                  aria-label={"Turn off " + labels[key]}
                  onClick={(e) => {
                    apply(e.currentTarget.form, "0", [key]);
                  }}
                >
                  Off
                </button>
              </div>
            ))}
            {rows.includes("capture") && (
              <label className="check">
                <input
                  type="checkbox"
                  name="progress"
                  defaultChecked={times.progress}
                />
                Show capture progress and Cancel while scrolling
              </label>
            )}
            <p className="muted">
              Hover or focus a notice to keep it open. Timers only affect
              features enabled in this profile.
            </p>
            <button type="submit">Save overlay settings</button>
          </fieldset>
        </form>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
