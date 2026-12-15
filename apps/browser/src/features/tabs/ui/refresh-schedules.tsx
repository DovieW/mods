import { useEffect, useState } from "react";
import { Input } from "../../../ui/input";
import type { DiscardTarget } from "../../../contracts/tab-discard";
import {
  maxRefreshSeconds,
  minRefreshSeconds,
  validRefreshSeconds,
  type RefreshJob,
} from "../../../contracts/tab-actions";
import { tabActionsOptions as port } from "../adapters/actions-options";

const time = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

export function RefreshSchedules({ tab }: { tab: DiscardTarget | undefined }) {
  const [seconds, setSeconds] = useState("60");
  const [jobs, setJobs] = useState<RefreshJob[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    let revision = 0;
    function reload() {
      const expected = ++revision;
      void port.schedules().then(
        (items) => {
          if (live && revision === expected) setJobs(items);
        },
        () => {
          if (live && revision === expected)
            setError("Could not load refresh schedules.");
        },
      );
    }
    const unwatch = port.watchSchedules(reload);
    reload();
    return () => {
      live = false;
      unwatch();
    };
  }, []);

  async function update(task: () => Promise<RefreshJob[]>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      setJobs(await task());
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not change the refresh schedule.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="tab-refresh-schedules"
      className="tab-refresh-schedules"
    >
      <h3 id="tab-refresh-schedules" tabIndex={-1}>
        Scheduled refresh
      </h3>
      <p className="muted">
        Select one tab to refresh at an interval. Schedules are tied to its
        current address and stop when Chrome closes.
      </p>
      <form
        aria-label="Schedule a tab refresh"
        className="settings-actions"
        onSubmit={(event) => {
          event.preventDefault();
          if (tab)
            void update(() => {
              const interval = Number(seconds);
              if (!validRefreshSeconds(interval))
                throw Error("Enter an interval from 30 to 86400 seconds.");
              return port.startRefresh(tab, interval);
            });
        }}
      >
        <label className="field">
          Refresh interval (seconds)
          <Input
            name="interval"
            type="number"
            min={minRefreshSeconds}
            max={maxRefreshSeconds}
            step={1}
            required
            value={seconds}
            onChange={(event) => {
              setSeconds(event.target.value);
            }}
          />
        </label>
        <button type="submit" disabled={!tab || busy || !jobs}>
          Schedule selected tab
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {jobs && (
        <p role="status">
          {jobs.length
            ? `${jobs.length} scheduled ${jobs.length === 1 ? "tab" : "tabs"}.`
            : "No scheduled tabs."}
        </p>
      )}
      {jobs?.length ? (
        <ul className="custom-list">
          {jobs.map(({ tab, next, seconds }) => (
            <li className="custom-row" key={tab.id}>
              <span>
                {tab.url}
                <small className="muted">{`Every ${seconds} s · Next at ${time.format(next)}`}</small>
              </span>
              <button
                type="button"
                disabled={busy}
                aria-label={`Stop refreshing ${tab.url}`}
                onClick={() => void update(() => port.stopRefresh(tab))}
              >
                Stop
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => void update(port.schedules)}
      >
        Refresh schedules
      </button>
    </section>
  );
}
