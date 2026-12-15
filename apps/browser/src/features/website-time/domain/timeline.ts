const checkpointMs = 60_000;
const alarmGraceMs = 5_000;

export function websiteHostname(url: string | undefined) {
  const parsed = url && URL.parse(url);
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) return;
  return parsed.hostname;
}

type Website = { hostname: string; tabId: number; windowId: number };

export type Visit = Website & { started: number; deadline: number };

export function beginVisit(website: Website, at: number): Visit {
  return { ...website, started: at, deadline: at + checkpointMs };
}

export function finishedVisit(visit: Visit | undefined, at: number) {
  if (!visit || at <= visit.started || at > visit.deadline + alarmGraceMs)
    return;
  return {
    hostname: visit.hostname,
    timestamp: new Date(visit.started).toISOString(),
    durationMs: Math.min(at, visit.deadline) - visit.started,
  };
}
