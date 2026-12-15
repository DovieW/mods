import { useState } from "react";
import type { Profile, Sample } from "../../../contracts/performance";

const labels = ["Extension on", "Extension off"] as const;
type Label = (typeof labels)[number];
type Run = {
  duration: number;
  samples: number;
  cpu: number | undefined;
  memory: number | undefined;
  interaction: number | null;
};

function average(values: (number | null)[]) {
  const measured = values.filter((value) => value !== null);
  if (measured.length)
    return measured.reduce((sum, value) => sum + value, 0) / measured.length;
}

const rows: [string, (run: Run) => string][] = [
  ["Run time", (run) => `${Math.round(run.duration / 1000)} s`],
  ["Recorder samples", (run) => String(run.samples)],
  [
    "Mean Chrome CPU",
    (run) => (run.cpu === undefined ? "—" : `${run.cpu.toFixed(1)}%`),
  ],
  [
    "Mean resident memory",
    (run) =>
      run.memory === undefined
        ? "—"
        : `${(run.memory / 1024 ** 2).toFixed(0)} MiB`,
  ],
  [
    "Slowest tab interaction",
    (run) =>
      run.interaction === null ? "—" : `${Math.round(run.interaction)} ms`,
  ],
];

export function ExtensionComparison({
  samples,
  profile,
}: {
  samples: Sample[];
  profile: Profile | undefined;
}) {
  const [active, setActive] = useState<{ label: Label; from: number }>();
  const [runs, setRuns] = useState<Partial<Record<Label, Run>>>({});

  function finish() {
    if (!active) return;
    const until = Date.now();
    const during = samples.filter(({ at }) => at >= active.from && at <= until);
    setRuns({
      ...runs,
      [active.label]: {
        duration: until - active.from,
        samples: during.length,
        // CPU is measured between consecutive samples. The first sample can
        // include activity before the run began.
        cpu: average(during.slice(1).map((sample) => sample.chromeCpu)),
        memory: average(during.map((sample) => sample.chromeResident)),
        interaction:
          profile?.ended && profile.started >= active.from
            ? (profile.metrics?.slowestInput ?? null)
            : null,
      },
    });
    setActive(undefined);
  }

  return (
    <details className="perf-section perf-comparison">
      <summary>Compare Chrome with an extension on and off</summary>
      <p className="muted">
        Change the extension’s state in Chrome and repeat the same task for the
        same amount of time. Use the desktop recorder for CPU and memory, and
        the tab profiler for interaction timing.
      </p>
      <div className="perf-actions">
        {labels.map((label) => (
          <button
            key={label}
            type="button"
            disabled={Boolean(active)}
            onClick={() => {
              setActive({ label, from: Date.now() });
            }}
          >
            Start with {label.toLowerCase()}
          </button>
        ))}
        {active && (
          <button type="button" onClick={finish}>
            Finish run
          </button>
        )}
        <span role="status">{active && `Measuring · ${active.label}`}</span>
      </div>
      {labels.some((label) => runs[label]) && (
        <>
          <table>
            <thead>
              <tr>
                <th scope="col">Metric</th>
                {labels.map((label) => (
                  <th scope="col" key={label}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([name, value]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  {labels.map((label) => {
                    const run = runs[label];
                    return <td key={label}>{run ? value(run) : "—"}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">
            Resource use covers all Chrome processes. Collect two or more
            recorder samples per run to compare CPU. Results are available until
            this page closes.
          </p>
        </>
      )}
    </details>
  );
}
