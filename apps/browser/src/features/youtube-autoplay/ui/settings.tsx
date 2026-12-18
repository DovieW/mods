import { useState, useEffect } from "react";
import { Select } from "../../../ui/select";
import { Input } from "../../../ui/input";
import { readAutoplay, saveAutoplay } from "../adapters/settings";

export function YoutubeAutoplaySettings() {
  const [state, setState] =
    useState<Awaited<ReturnType<typeof readAutoplay>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void readAutoplay().then(setState, () => {
      setError("Could not load YouTube autoplay preferences.");
    });
  }, []);
  const mode = !state?.enabled ? "allow" : state.all ? "all" : "background";
  async function save(next: string, seconds = state?.seconds ?? 3) {
    setBusy(true);
    setError("");
    try {
      await saveAutoplay(next, seconds, next !== "allow" && !state?.allowed);
      setState(await readAutoplay());
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not save autoplay preferences.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div id="youtube-background-autoplay" tabIndex={-1}>
      <h3>YouTube autoplay</h3>
      <Select
        aria-label="YouTube autoplay"
        value={mode}
        disabled={!state || busy}
        options={[
          ["allow", "Allow autoplay"],
          ["background", "Block background autoplay"],
          ["all", "Block all autoplay"],
        ]}
        onValueChange={(value) => void save(value)}
      />
      {state && mode === "background" && (
        <>
          <p className="muted">
            Videos opened in the active tab can autoplay immediately. A new
            background tab can autoplay if you select it within the grace
            period. Set zero to require Play for background tabs. Switching tabs
            won’t pause a video that’s already playing.
          </p>
          <label>
            Grace period (seconds)
            <Input
              key={state.seconds}
              type="number"
              min={0}
              max={60}
              step={1}
              required
              defaultValue={state.seconds}
              disabled={busy}
              style={{ width: "7em", marginInlineStart: "0.75em" }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (e.currentTarget.reportValidity()) e.currentTarget.blur();
                }
              }}
              onBlur={(e) => {
                const input = e.currentTarget;
                if (!input.validity.valid) {
                  input.value = String(state.seconds);
                  setError("Enter a whole number from 0 to 60 seconds.");
                } else if (input.valueAsNumber !== state.seconds)
                  void save(mode, input.valueAsNumber);
              }}
            />
          </label>
        </>
      )}
      {mode === "all" && (
        <p className="muted">
          Wait for Play on each new video, even in the foreground or a playlist.
          Switching tabs won’t pause a video you started.
        </p>
      )}
      {state?.enabled && !state.allowed && (
        <button type="button" disabled={busy} onClick={() => void save(mode)}>
          Allow site access
        </button>
      )}
      <p className="muted">
        Reload existing YouTube tabs after changing these settings.
      </p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
