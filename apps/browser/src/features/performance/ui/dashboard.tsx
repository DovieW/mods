import { ModIcon } from "../../../ui/mod-icon";
import { createChartCursor } from "@tanstack/charts/cursor";
import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Select } from "../../../ui/select";
import {
  HISTORY_MS,
  type Recorder,
  type RecorderSettings,
  type Sample,
  type TabEvent,
} from "../../../contracts/performance";
import {
  dashboardPort as port,
  openRecorder,
  exportJson,
  type InventoryTab,
} from "../adapters/dashboard";
import { eventTotals, mergeSamples, percent } from "../domain/history";
import { ExtensionComparison } from "./comparison";
import { Graph, colors, type Trace } from "./graph";
import { Profiler } from "./profiler";
import { RecorderControls } from "./recorder";
import { Tabs } from "./tabs";

const date = (time: number) => new Date(time).toLocaleString();
const pct = (value: number) => `${value.toFixed(value % 1 ? 1 : 0)}%`;
function bytes(value: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const unit = Math.min(
    Math.max(0, Math.floor(Math.log2(value || 1) / 10)),
    units.length - 1,
  );
  return `${(value / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: unit > 0 ? 1 : 0 })} ${units[unit]}`;
}
const rate = (value: number) => bytes(value) + "/s";
const ranges = [
  ["900000", "15 minutes"],
  ["3600000", "1 hour"],
  ["21600000", "6 hours"],
  ["86400000", "24 hours"],
  [String(HISTORY_MS), "7 days"],
] as const;
type Connection = ReturnType<typeof openRecorder>;

function trace(label: string, color: number, value: Trace["value"]): Trace {
  return { label, value, color: colors[color] ?? "#58a6ff" };
}
const cpu = [
  trace("System CPU", 0, (sample) => sample.systemCpu),
  trace("Chrome CPU", 1, (sample) => sample.chromeCpu),
];
const availableRam = trace("Available RAM", 0, (sample) =>
  percent(sample.ramAvailable, sample.ramTotal),
);
const memory = [
  availableRam,
  trace("Swap used", 3, (sample) => percent(sample.swapUsed, sample.swapTotal)),
];
const memoryWindows = [
  availableRam,
  trace("Commit used", 3, (sample) =>
    percent(sample.commitUsed, sample.commitLimit),
  ),
  trace("Pagefile used", 1, (sample) => sample.pagefilePercent),
];
const resident = trace(
  "Working set / RSS",
  0,
  (sample) => sample.chromeResident,
);
const linuxChromeRam = [resident];
const chromeRam = [
  resident,
  trace("Private commit", 1, (sample) => sample.chromePrivate),
];
const chromeIo = [
  trace("Read", 0, (sample) => sample.chromeReadPerSec),
  trace("Write", 1, (sample) => sample.chromeWritePerSec),
];
const pressure = [
  trace("CPU pressure", 0, (sample) => sample.cpuPressure),
  trace("Memory pressure", 3, (sample) => sample.memoryPressure),
];

function metricCeiling(samples: Sample[], traces: Trace[], minimum: number) {
  let peak = minimum;
  for (const sample of samples) {
    for (const series of traces)
      peak = Math.max(peak, series.value(sample) ?? 0);
  }
  const step = 2 ** Math.max(0, Math.floor(Math.log2(peak)) - 2);
  return step * Math.ceil(peak / step);
}

function Dashboard() {
  const [access, setAccess] = useState<
    "checking" | "denied" | "missing" | "ready"
  >("checking");
  const [recorder, setRecorder] = useState<Recorder>();
  const [latest, setLatest] = useState<Sample | null>(null);
  const [connection, setConnection] = useState<Connection>();
  const [samples, setSamples] = useState<Sample[]>([]);
  const [events, setEvents] = useState<TabEvent[]>([]);
  const [cursor] = useState(() => createChartCursor<number, number>());
  const [range, setRange] = useState("3600000");
  const [end, setEnd] = useState(Date.now);
  const [loading, setLoading] = useState(false);
  const [tabs, setTabs] = useState<InventoryTab[]>([]);
  const [config, setConfig] =
    useState<Awaited<ReturnType<typeof port.config>>>();
  const [shortcut, setShortcut] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [reconnect, setReconnect] = useState(0);
  const [clear, confirmClear] = useState(false);
  const [stale, setStale] = useState(false);
  const attempt = useRef(false);
  const historyEpoch = useRef(0);
  const rangeMs = Number(range);
  const start = end - rangeMs;
  const rangeRef = useRef(rangeMs);
  rangeRef.current = rangeMs;

  useEffect(() => {
    let disposed = false;
    let identity = 0;
    let client: Connection | undefined;
    let frame = 0;
    let stopTabs: (() => void) | undefined;
    let stopConfig: (() => void) | undefined;

    function reconnectVisible() {
      identity++;
      const generation = identity;
      client?.disconnect();
      client = undefined;
      setConnection(undefined);
      if (document.hidden || disposed) return;
      void port
        .allowed()
        .then((allowed) => {
          if (disposed || generation !== identity) return;
          if (!allowed) {
            setAccess("denied");
            return;
          }
          setAccess("checking");
          client = openRecorder({
            ready: (status) => {
              if (!client || disposed || generation !== identity) return;
              setRecorder(status);
              setLatest(status.latest);
              setAccess("ready");
              setConnection(client);
            },
            state: (status) => {
              if (disposed || generation !== identity) return;
              const sample = status.latest;
              setRecorder(status);
              setLatest(sample);
              if (sample) {
                const at = Date.now();
                setEnd(at);
                setSamples((previous) =>
                  mergeSamples(previous, [sample], at - HISTORY_MS),
                );
              } else setSamples([]);
            },
            disconnected: () => {
              if (disposed || generation !== identity) return;
              setAccess("missing");
              setConnection(undefined);
            },
          });
        })
        .catch(() => {
          if (!disposed && generation === identity) setAccess("missing");
        });
    }

    function visible() {
      reconnectVisible();
      stopTabs?.();
      stopConfig?.();
      cancelAnimationFrame(frame);
      frame = 0;
      if (document.hidden) return;
      setEnd(Date.now());
      let inventoryRequest = 0;
      const own = identity;
      const refresh = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          const id = ++inventoryRequest;
          void port
            .tabs()
            .then((list) => {
              if (!disposed && !document.hidden && id === inventoryRequest)
                setTabs(list);
            })
            .catch(() => {});
        });
      };
      let eventRequest = 0;
      const refreshEvents = () => {
        const id = ++eventRequest;
        const selectedRange = rangeRef.current;
        void port
          .eventHistory(Date.now() - selectedRange - 60_000)
          .then((list) => {
            if (
              !disposed &&
              !document.hidden &&
              id === eventRequest &&
              rangeRef.current === selectedRange
            ) {
              setEvents(list);
              setEnd(Date.now());
            }
          })
          .catch(() => {});
      };
      const refreshConfig = () => {
        void port
          .config()
          .then((value) => {
            if (!disposed && !document.hidden) setConfig(value);
          })
          .catch(() => {});
      };
      stopTabs = port.watchTabs(refresh);
      stopConfig = port.watchConfig(refreshConfig, refreshEvents);
      refresh();
      refreshConfig();
      refreshEvents();
      void port
        .shortcut()
        .then((value) => {
          if (!disposed && own === identity) setShortcut(value);
        })
        .catch(() => {});
    }
    const stopPermission = port.watchPermission(reconnectVisible);
    document.addEventListener("visibilitychange", visible);
    visible();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      client?.disconnect();
      stopPermission();
      stopTabs?.();
      stopConfig?.();
      document.removeEventListener("visibilitychange", visible);
    };
  }, [reconnect]);

  useEffect(() => {
    let active = true;
    void port
      .eventHistory(Date.now() - rangeMs - 60_000)
      .then((list) => {
        if (active) setEvents(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [rangeMs]);

  useEffect(() => {
    if (!connection) return;
    let active = true;
    const since = Date.now() - Number(range);
    const epoch = historyEpoch.current;
    setLoading(true);
    void connection
      .history(since, () => active && epoch === historyEpoch.current)
      .then((loaded) => {
        if (active && epoch === historyEpoch.current)
          setSamples((previous) =>
            mergeSamples(previous, loaded, Date.now() - HISTORY_MS),
          );
      })
      .catch((cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error ? cause.message : "Could not load history.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [connection, range]);

  useEffect(() => {
    setStale(Boolean(latest && Date.now() - latest.at >= 40_000));
    if (!latest || Date.now() - latest.at >= 40_000) return;
    const timer = setTimeout(
      () => {
        setStale(true);
      },
      40_000 - (Date.now() - latest.at),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [latest]);

  const visibleSamples = useMemo(
    () => samples.filter(({ at }) => at >= start && at <= end),
    [samples, start, end],
  );
  const visibleEvents = useMemo(
    () => events.filter(({ at }) => at >= start && at <= end),
    [events, start, end],
  );
  const totals = useMemo(() => eventTotals(visibleEvents), [visibleEvents]);
  const counts = useMemo(
    () => ({
      discarded: tabs.filter((tab) => tab.discarded).length,
      pinned: tabs.filter((tab) => tab.pinned).length,
      audible: tabs.filter((tab) => tab.audible).length,
    }),
    [tabs],
  );
  const memoryMax = useMemo(
    () => metricCeiling(visibleSamples, chromeRam, 2 ** 20),
    [visibleSamples],
  );
  const ioMax = useMemo(
    () => metricCeiling(visibleSamples, chromeIo, 1024),
    [visibleSamples],
  );

  function run(work: () => Promise<void>, success?: string) {
    if (attempt.current) return;
    attempt.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    void work()
      .then(() => {
        if (success) setNotice(success);
      })
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not complete the request.",
        );
      })
      .finally(() => {
        attempt.current = false;
        setBusy(false);
      });
  }
  function updateStatus(next: Recorder) {
    setRecorder(next);
    setLatest(next.latest);
  }
  function configure(settings: RecorderSettings) {
    run(async () => {
      if (connection)
        updateStatus(await connection.ask<Recorder>("configure", { settings }));
    }, "Desktop recorder settings saved.");
  }
  const windows = recorder?.platform === "windows";
  const aboutHelper = access !== "ready";
  const recorderLabel =
    access === "checking"
      ? "Connecting"
      : access === "denied"
        ? "Desktop helper not connected"
        : access === "missing"
          ? "Desktop helper unavailable"
          : recorder?.settings.mode === "off"
            ? "Recorder off"
            : recorder?.settings.mode === "paused"
              ? "Paused"
              : recorder?.running && !stale
                ? "Recording"
                : "No recent samples";
  const metric = (
    label: string,
    value: number | null | undefined,
    format: (value: number) => string,
    detail?: string,
  ) => (
    <div className="perf-metric">
      <dt>{label}</dt>
      <dd>{value == null ? "—" : format(value)}</dd>
      {detail && <small>{detail}</small>}
    </div>
  );

  return (
    <main className="performance">
      <header className="perf-header">
        <a href="options.html#Performance" className="perf-brand">
          <img src="logo48.png" alt="" />
          Dovie’s Browser Mods
        </a>
        <nav aria-label="Performance navigation">
          <a href="#history">History</a>
          <a href="#tabs">Open tabs</a>
          <a href="#profile">Tab profiler</a>
          <a href="options.html">Settings</a>
        </nav>
      </header>
      <section className="perf-hero">
        <div>
          <h1>
            <span className="mod-label">
              <ModIcon name="performance" size={24} />
              Browser performance
            </span>
          </h1>
          <p className="muted">
            See how Chrome and your computer are doing, and catch sustained
            resource pressure.
          </p>
        </div>
        <div className="perf-recorder-state">
          <span data-active={recorderLabel === "Recording"} />
          {recorderLabel}
        </div>
      </section>
      {(error || notice) && (
        <p
          className={error ? "perf-warning perf-banner" : "perf-banner"}
          role={error ? "alert" : "status"}
        >
          {error || notice}
        </p>
      )}
      <dl
        className="perf-metrics"
        aria-label="Latest system and browser metrics"
      >
        {(!aboutHelper || latest) && (
          <>
            {metric(
              "System CPU",
              latest?.systemCpu,
              pct,
              "Total machine capacity",
            )}
            {metric(
              "Chrome CPU",
              latest?.chromeCpu,
              pct,
              latest
                ? `${latest.chromeProcesses} observed processes`
                : "Total machine capacity",
            )}
            {metric(
              "Available RAM",
              latest?.ramAvailable,
              bytes,
              latest
                ? `of ${bytes(latest.ramTotal)} physical memory`
                : undefined,
            )}
            {metric(
              "Chrome resident memory",
              latest?.chromeResident,
              bytes,
              windows ? "Sum of working sets" : "Sum of RSS",
            )}
            {metric(
              windows ? "Pagefile used" : "Swap used",
              windows ? latest?.pagefilePercent : latest?.swapUsed,
              windows ? pct : bytes,
              latest && !windows && latest.swapTotal
                ? `of ${bytes(latest.swapTotal)} configured`
                : undefined,
            )}
          </>
        )}
        {metric(
          "Open tabs",
          tabs.length,
          String,
          `${counts.discarded} discarded · ${counts.pinned} pinned · ${counts.audible} audible`,
        )}
      </dl>
      <section aria-label="Desktop recorder" className="perf-recorder-panel">
        <div className="perf-section-title">
          <div>
            <h2>Desktop recorder</h2>
            <p className="muted">
              {latest
                ? `Last sample ${date(latest.at)}${stale ? " · stale" : ""}. `
                : ""}
              Stores numeric samples on this device for up to seven days or 50
              MB. Once enabled, it starts at sign-in and runs when Chrome is
              closed.
            </p>
          </div>
          {aboutHelper && (
            <div className="perf-actions">
              {access === "denied" && (
                <button
                  disabled={busy}
                  onClick={() => {
                    run(async () => {
                      if (!(await port.allow()))
                        throw Error("Desktop helper access was declined.");
                      setReconnect((count) => count + 1);
                    });
                  }}
                >
                  Connect desktop helper
                </button>
              )}
              {access === "missing" && (
                <button
                  onClick={() => {
                    setReconnect((count) => count + 1);
                  }}
                >
                  Retry connection
                </button>
              )}
              <a
                href="https://github.com/DovieW/browser-mods/releases/tag/helper-v0.3.0"
                target="_blank"
                rel="noreferrer"
              >
                Get the desktop helper
              </a>
            </div>
          )}
        </div>
        {connection && recorder && (
          <RecorderControls
            recorder={recorder}
            busy={busy}
            configure={configure}
            test={() => {
              run(async () => {
                updateStatus(await connection.ask<Recorder>("test-alert"));
              }, "Test notification sent.");
            }}
          />
        )}
        {aboutHelper && (
          <p className="muted">
            The tab inventory and profiler are available without the desktop
            helper. Recording starts when you turn it on.
          </p>
        )}
      </section>

      <section id="history" className="perf-section">
        <div className="perf-section-title">
          <div>
            <h2>Resource history</h2>
            <p className="muted">
              {loading && connection
                ? "Loading samples…"
                : `${visibleSamples.length.toLocaleString()} samples in view`}{" "}
              · Breaks indicate missing data.
            </p>
          </div>
          <div className="perf-actions">
            <Select
              aria-label="Time range"
              value={range}
              options={ranges}
              onValueChange={(value) => {
                setEnd(Date.now());
                setRange(value);
              }}
            />
            <button
              disabled={busy || (!connection && !events.length)}
              onClick={() => {
                run(async () => {
                  const since = Date.now() - HISTORY_MS;
                  const current = connection;
                  const [history, tabEvents] = await Promise.all([
                    current?.history(since, () => true) ?? Promise.resolve([]),
                    port.eventHistory(),
                  ]);
                  exportJson("history", {
                    version: 1,
                    exportedAt: Date.now(),
                    platform: recorder?.platform,
                    samples: history,
                    tabEvents,
                  });
                }, "History JSON exported.");
              }}
            >
              {connection ? "Export history JSON" : "Export tab events JSON"}
            </button>
            <button
              disabled={busy || (!connection && !events.length)}
              onClick={() => {
                confirmClear(true);
              }}
            >
              {connection ? "Clear history" : "Clear tab events"}
            </button>
          </div>
        </div>
        {clear && (
          <div
            className="perf-banner perf-actions"
            role="group"
            aria-label="Confirm clear history"
          >
            <span>
              {connection
                ? "Delete desktop samples and tab event counts? Active recording will continue."
                : "Delete the browser’s stored tab event counts?"}
            </span>
            <button
              disabled={busy}
              onClick={() => {
                run(async () => {
                  historyEpoch.current++;
                  if (connection)
                    updateStatus(await connection.ask<Recorder>("clear"));
                  setSamples([]);
                  await port.command("clear-events");
                  confirmClear(false);
                  const [history] = await Promise.all([
                    connection?.history(
                      Date.now() - Number(range),
                      () => true,
                    ) ?? Promise.resolve([]),
                    port.eventHistory().then(setEvents),
                  ]);
                  setSamples((previous) =>
                    mergeSamples(previous, history, Date.now() - HISTORY_MS),
                  );
                }, "History cleared.");
              }}
            >
              Delete history
            </button>
            <button
              onClick={() => {
                confirmClear(false);
              }}
            >
              Cancel
            </button>
          </div>
        )}
        <div className="perf-actions perf-events">
          <label className="perf-check">
            <Checkbox
              checked={config?.trackTabs ?? false}
              disabled={busy || !config}
              onCheckedChange={(value) => {
                run(() => port.trackTabs(value === true));
              }}
            />
            Record tab discard events
          </label>
          <span className="muted">
            {totals.discarded} discard transitions · {totals.reactivated}{" "}
            reloads after discard · {totals.confirmed} confirmed Browser Mods
            discards
          </span>
        </div>
        <div className="perf-charts">
          <article>
            <h3>CPU utilization</h3>
            <Graph
              label="CPU utilization"
              cursor={cursor}
              samples={visibleSamples}
              events={visibleEvents}
              traces={cpu}
              start={start}
              end={end}
              max={100}
              format={pct}
            />
          </article>
          <article>
            <h3>System memory {windows ? "and pagefile" : "and swap"}</h3>
            <Graph
              label="System memory"
              cursor={cursor}
              samples={visibleSamples}
              traces={windows ? memoryWindows : memory}
              start={start}
              end={end}
              max={100}
              format={pct}
            />
          </article>
          <article>
            <h3>Chrome process memory</h3>
            <Graph
              label="Chrome process memory"
              cursor={cursor}
              samples={visibleSamples}
              traces={windows ? chromeRam : linuxChromeRam}
              start={start}
              end={end}
              max={memoryMax}
              format={bytes}
            />
          </article>
          <article>
            <h3>Chrome process I/O</h3>
            <Graph
              label="Chrome process I/O"
              cursor={cursor}
              samples={visibleSamples}
              traces={chromeIo}
              start={start}
              end={end}
              max={ioMax}
              format={rate}
            />
          </article>
          {!windows &&
            visibleSamples.some(
              (sample) =>
                sample.cpuPressure !== null || sample.memoryPressure !== null,
            ) && (
              <article>
                <h3>Linux pressure stall information</h3>
                <Graph
                  label="Linux pressure stall information"
                  cursor={cursor}
                  samples={visibleSamples}
                  traces={pressure}
                  start={start}
                  end={end}
                  max={100}
                  format={pct}
                />
              </article>
            )}
        </div>
        <details className="perf-notes">
          <summary>How these measurements are collected</summary>
          <p>
            Chrome statistics sum observed processes in the current OS user
            session, including private windows in the totals. CPU and I/O use
            counters from processes observed in two successive samples.
            Short-lived processes may be missed. Resident memory can count
            shared pages more than once.{" "}
            {windows
              ? "Windows I/O includes more than disk transfers."
              : "Linux I/O may be unavailable for some processes. Pressure shows the 10-second share of time with tasks stalled."}
          </p>
          <p>
            Chrome reports transitions into and out of the discarded state.
            Reloads after discard count only the transition out of that state.
            Confirmed Browser Mods discards can overlap the Chrome discard
            count. Tab event history stores minute totals without URLs, titles,
            or incognito tab events.
          </p>
          <p>
            Last measured Chrome I/O{" "}
            {latest?.chromeReadPerSec == null
              ? "unavailable"
              : `${rate(latest.chromeReadPerSec)} read · ${latest.chromeWritePerSec == null ? "—" : rate(latest.chromeWritePerSec)} written`}
            .
            {windows && latest?.chromePrivate != null
              ? ` Private commit ${bytes(latest.chromePrivate)}.`
              : ""}
          </p>
        </details>
      </section>
      <Tabs
        tabs={tabs}
        focus={(id) => {
          run(() => port.focus(id));
        }}
      />
      <ExtensionComparison samples={samples} profile={config?.profile} />
      <Profiler
        profile={config?.profile}
        seconds={config?.seconds ?? 30}
        shortcut={shortcut}
        busy={busy}
        save={(seconds) => {
          run(() => port.duration(seconds), "Capture duration saved.");
        }}
        stop={() => {
          run(() => port.command("stop"));
        }}
        exportProfile={(value) => {
          exportJson("tab-profile", { version: 1, ...value });
        }}
      />
    </main>
  );
}

export function mountPerformance() {
  const container = document.getElementById("app");
  if (!container) return;
  createRoot(container).render(
    port.privateMode() ? (
      <main className="performance">
        <h1>
          <span className="mod-label">
            <ModIcon name="performance" size={24} />
            Browser performance
          </span>
        </h1>
        <p>Open this dashboard in a regular Chrome window.</p>
      </main>
    ) : (
      <Dashboard />
    ),
  );
}
