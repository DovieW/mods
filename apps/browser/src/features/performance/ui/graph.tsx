import { defineChart, type ChartCursorController } from "@tanstack/charts";
import {
  mountCanvasChart,
  type CanvasChartHost,
} from "@tanstack/charts/canvas";
import { cursorHost } from "@tanstack/charts/cursor";
import { dot } from "@tanstack/charts/dot";
import { focusGroupX } from "@tanstack/charts/focus";
import { lineY } from "@tanstack/charts/line";
import { ruleX } from "@tanstack/charts/rule";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Sample, TabEvent } from "../../../contracts/performance";
import { nearest } from "../domain/history";

export const colors = ["#58a6ff", "#5ed6a1", "#eab869", "#bda0ff"];

export type Trace = {
  label: string;
  color: string;
  value: (sample: Sample) => number | null;
};

type PlotPoint = { at: number; value: number | null };
const noEvents: TabEvent[] = [];
const eventColor = "#eab869";

function plotPoints(
  samples: Sample[],
  trace: Trace,
  start: number,
  end: number,
) {
  const points: PlotPoint[] = [];
  const bucketWidth = samples.length > 1600 ? (end - start) / 600 : 1;
  let bucket = -1;
  let low: { at: number; value: number } | undefined;
  let high: typeof low;
  let previous: number | undefined;
  function flush() {
    if (low && high) {
      if (low.at <= high.at) {
        points.push(low);
        if (low !== high) points.push(high);
      } else points.push(high, low);
    }
    low = high = undefined;
  }
  for (const sample of samples) {
    const value = trace.value(sample);
    const nextBucket = Math.floor((sample.at - start) / bucketWidth);
    if (nextBucket !== bucket) flush();
    if (
      previous !== undefined &&
      (value === null || sample.at - previous > 22_500)
    ) {
      flush();
      points.push({
        at: value === null ? sample.at : previous + 1,
        value: null,
      });
    }
    bucket = nextBucket;
    if (value === null) {
      previous = undefined;
      continue;
    }
    const point = { at: sample.at, value };
    if (low === undefined || value < low.value) low = point;
    if (high === undefined || value > high.value) high = point;
    previous = sample.at;
  }
  flush();
  return points;
}

export function Graph({
  samples,
  events = noEvents,
  cursor,
  label,
  traces,
  start,
  end,
  max,
  format,
}: {
  samples: Sample[];
  events?: TabEvent[];
  cursor: ChartCursorController<number, number>;
  label: string;
  traces: Trace[];
  start: number;
  end: number;
  max: number;
  format: (value: number) => string;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const chart = useRef<CanvasChartHost<PlotPoint, number, number> | null>(null);
  const options = useMemo(() => {
    const dateFormat = new Intl.DateTimeFormat(
      undefined,
      end - start > 86_400_000
        ? { month: "short", day: "numeric", hour: "numeric" }
        : { hour: "numeric", minute: "2-digit" },
    );
    return {
      height: 154,
      ariaLabel: label,
      ariaDescription: "Use Left and Right Arrow to inspect samples.",
      definition: defineChart({
        marks: [
          ruleX(events, {
            x: (event) => event.at,
            stroke: eventColor,
            strokeOpacity: 0.4,
          }),
          dot(
            events.map(({ at }) => ({ at, value: 0 })),
            {
              id: "tab-events",
              x: (point) => point.at,
              y: (point) => point.value,
              fill: eventColor,
              r: 2,
            },
          ),
          ...traces.flatMap((trace) => {
            const points = plotPoints(samples, trace, start, end);
            const isolated = points.filter(
              (point, index) =>
                point.value !== null &&
                points[index - 1]?.value == null &&
                points[index + 1]?.value == null,
            );
            const line = lineY(points, {
              id: trace.label,
              x: (point) => point.at,
              y: (point) => point.value,
              stroke: trace.color,
              strokeWidth: 1.4,
            });
            if (!isolated.length) return [line];
            return [
              line,
              dot(isolated, {
                id: trace.label + "-isolated",
                x: (point) => point.at,
                y: (point) => point.value,
                fill: trace.color,
                r: 1.6,
              }),
            ];
          }),
        ],
        margin: { left: 58, right: 20, top: 10, bottom: 25 },
        theme: {
          foreground: "#c9d1d9",
          muted: "#8b949e",
          grid: "#30363d",
          background: "transparent",
        },
        scales: {
          x: {
            scale: scaleLinear().domain([start, end]),
            axis: {
              ticks: {
                count: 3,
                format: (at: number) => dateFormat.format(at),
              },
            },
          },
          y: {
            scale: scaleLinear().domain([0, max]).clamp(true),
            grid: true,
            axis: { ticks: { values: [0, max / 2, max], format } },
          },
        },
        cursor: {
          use: cursorHost,
          controller: cursor,
          mode: "focus",
          match: "x",
        },
        keyboard: true,
        focus: focusGroupX,
        motion: false,
        tooltip: false,
      }),
    };
  }, [samples, events, traces, start, end, max, format, cursor, label]);
  useEffect(() => {
    const target = surface.current;
    if (!target) return;
    if (chart.current) chart.current.update(options);
    else chart.current = mountCanvasChart(target, options);
  }, [options]);
  useEffect(
    () => () => {
      chart.current?.destroy();
      chart.current = null;
    },
    [],
  );
  const at = useSyncExternalStore(cursor.subscribe, cursor.getState)?.value?.x;
  const picked = at === undefined ? undefined : nearest(samples, at);
  const event = at === undefined ? undefined : nearest(events, at);
  const nearby =
    event && at !== undefined && Math.abs(event.at - at) <= (end - start) / 100
      ? event
      : undefined;
  const sample =
    picked && at !== undefined && Math.abs(picked.at - at) <= 10_000
      ? picked
      : undefined;
  return (
    <div className="perf-graph">
      <div ref={surface} className="perf-chart-surface" />
      <div className="perf-legend">
        {traces.map((trace) => (
          <span key={trace.label}>
            <i style={{ background: trace.color }} />
            {trace.label}
          </span>
        ))}
        {events.length > 0 && (
          <span>
            <i style={{ background: eventColor }} />
            Tab events
          </span>
        )}
      </div>
      {at !== undefined && (
        <div className="perf-chart-readout">
          <b>{new Date(sample?.at ?? at).toLocaleString()}</b>
          {sample ? (
            traces.map((trace) => {
              const value = trace.value(sample);
              return (
                <span key={trace.label}>
                  {trace.label} {value === null ? "Unavailable" : format(value)}
                </span>
              );
            })
          ) : (
            <span>No sample at this time</span>
          )}
          {nearby && (
            <span>
              {nearby.discarded} discard transitions · {nearby.reactivated}{" "}
              reloads after discard · {nearby.confirmed} confirmed discards
            </span>
          )}
        </div>
      )}
    </div>
  );
}
