import { useEffect, useState } from "react";
import { Input } from "../../../ui/input";
import { formatShortcut } from "../../../ui/shortcut-labels";
import type { Profile } from "../../../contracts/performance";

const duration = (value: number | null | undefined, pendingZero = false) =>
  value == null || (pendingZero && value === 0)
    ? "—"
    : `${Math.round(value).toLocaleString()} ms`;

export function Profiler({
  profile,
  seconds,
  shortcut,
  busy,
  save,
  stop,
  exportProfile,
}: {
  profile: Profile | undefined;
  seconds: number;
  shortcut: string;
  busy: boolean;
  save: (seconds: number) => void;
  stop: () => void;
  exportProfile: (metrics: object) => void;
}) {
  const [draft, setDraft] = useState(seconds);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    setDraft(seconds);
  }, [seconds]);
  useEffect(() => {
    setExpired(false);
    if (!profile || profile.ended) return;
    const timer = setTimeout(
      () => {
        setExpired(true);
      },
      Math.max(0, profile.started + profile.seconds * 1000 + 3000 - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [profile]);
  const metrics = profile?.metrics;
  const capturing = profile && !profile.ended && !expired;
  const rows = metrics
    ? [
        [
          "Time to first response",
          duration(metrics.navigation?.response, true),
        ],
        ["DOM content loaded", duration(metrics.navigation?.dom, true)],
        ["Load event", duration(metrics.navigation?.load, true)],
        ["First paint", duration(metrics.firstPaint)],
        ["First contentful paint", duration(metrics.firstContentfulPaint)],
        ["Largest contentful paint", duration(metrics.largestContentfulPaint)],
        ["Layout shifts", metrics.layoutShift?.toFixed(3) ?? "—"],
        ["Long tasks", metrics.longTasks?.toLocaleString() ?? "—"],
        ["Total long-task time", duration(metrics.longTaskMs)],
        ["Longest task", duration(metrics.slowestTask)],
        ["Observed interactions", metrics.inputCount?.toLocaleString() ?? "—"],
        ["Slowest observed interaction", duration(metrics.slowestInput)],
      ]
    : [];
  const labels = {
    completed: "Capture completed",
    stopped: "Stopped early",
    navigation: "Capture ended on navigation",
    closed: "Capture ended when the tab closed",
  };
  return (
    <section id="profile" className="perf-section">
      <div className="perf-section-title">
        <div>
          <h2>Tab profiler</h2>
          <p className="muted">
            Measure navigation, paint, layout shifts, long tasks, and input
            timing in one page.
          </p>
        </div>
      </div>
      <p>
        On the page you want to measure, open the Browser Mods toolbar popup,
        choose <strong>Command palette</strong>, and search for{" "}
        <strong>Profile the current tab</strong>
        {shortcut ? (
          <>
            {" "}
            or press <kbd>{formatShortcut(shortcut)}</kbd>.
          </>
        ) : (
          <>
            . You can assign a key in{" "}
            <a href="options.html#Keyboard%20shortcuts">Keyboard shortcuts</a>.
          </>
        )}{" "}
        Keep using the page during capture, then return here.
      </p>
      <form
        className="perf-actions"
        onSubmit={(event) => {
          event.preventDefault();
          save(draft);
        }}
      >
        <label className="perf-threshold">
          Capture duration
          <Input
            type="number"
            min={5}
            max={120}
            required
            value={draft || ""}
            onChange={(event) => {
              setDraft(event.currentTarget.valueAsNumber || 0);
            }}
          />
          seconds
        </label>
        <button disabled={busy || draft === seconds}>Save duration</button>
      </form>
      <div className="perf-actions perf-profile-state">
        <strong role="status">
          {capturing
            ? "Capture running"
            : profile?.ended
              ? labels[profile.ended]
              : expired
                ? "No result received"
                : "No capture this session"}
        </strong>
        {capturing && (
          <button onClick={stop} disabled={busy}>
            Stop capture
          </button>
        )}
        {metrics && (
          <button
            onClick={() => {
              exportProfile({
                started: profile.started,
                ended: profile.ended,
                metrics,
              });
            }}
          >
            Export profile JSON
          </button>
        )}
      </div>
      {profile?.ended && !metrics && (
        <p className="muted">
          Chrome closed or left the page before its measurements could be saved.
        </p>
      )}
      {expired && !metrics && (
        <p className="muted">
          The page may have been suspended or unable to report its result.
        </p>
      )}
      {metrics && (
        <>
          <p className="muted">
            {(metrics.elapsed / 1000).toFixed(1)} seconds captured ·{" "}
            {new Date(profile.started).toLocaleString()}
          </p>
          <dl className="perf-profile-grid">
            {rows.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <p className="muted">
        Navigation and paint come from the current document. Long tasks and
        inputs are observed during capture in the top frame. Input data covers
        interactions Chrome reports at 16 ms or longer. Use Chrome DevTools
        (F12) for call stacks, heap analysis, and network traces.
      </p>
    </section>
  );
}
