import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import {
  activityOptions as port,
  readActivityOptions,
} from "../adapters/settings";

export function ChatgptActivitySettings() {
  const [data, setData] = useState<Awaited<ReturnType<typeof port.read>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void readActivityOptions().then(
      (value) => {
        if (live) setData(value);
      },
      () => {
        if (live) setError("Could not load the activity indicator setting.");
      },
    );
    return () => {
      live = false;
    };
  }, []);
  async function save(enabled: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      setData(await port.save(enabled));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not save the activity indicator.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-labelledby="chatgpt-activity-settings">
      <h3 id="chatgpt-activity-settings" tabIndex={-1}>
        Responding indicator
      </h3>
      <p>
        Show a small ◌ before the title while ChatGPT is responding. It clears
        when the response finishes or is stopped.
      </p>
      <label className="check">
        <Checkbox
          checked={data?.enabled === true}
          disabled={!data || busy}
          onCheckedChange={(checked) => void save(checked === true)}
        />
        Show when ChatGPT is responding
      </label>
      {data?.enabled && !data.active && (
        <button type="button" disabled={busy} onClick={() => void save(true)}>
          Allow access to ChatGPT
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
