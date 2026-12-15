// Chrome serializes this function into an isolated world. Keep it self-contained.
export function observePage(token: string, seconds: number) {
  const started = performance.now();
  const supported = new Set(PerformanceObserver.supportedEntryTypes);
  const observers: PerformanceObserver[] = [];
  let done = false;
  let largestContentfulPaint: number | null = null;
  let layoutShift = 0;
  let shiftWindow = 0;
  let shiftStart = -Infinity;
  let previousShift = -Infinity;
  let longTasks = 0;
  let longTaskMs = 0;
  let slowestTask = 0;
  let slowestInput = 0;
  const interactions = new Set<number>();
  const supportedCapture = new Set<string>();
  function observe(
    type: string,
    consume: (entry: PerformanceEntry) => void,
    options: PerformanceObserverInit & { durationThreshold?: number } = {},
  ) {
    if (!supported.has(type)) return;
    const observer = new PerformanceObserver((list) => {
      list.getEntries().forEach(consume);
    });
    try {
      observer.observe({ type, ...options });
      supportedCapture.add(type);
    } catch {
      observer.disconnect();
      return;
    }
    observers.push(observer);
    drains.push(() => {
      observer.takeRecords().forEach(consume);
    });
  }
  const drains: (() => void)[] = [];
  observe(
    "largest-contentful-paint",
    (entry) => {
      largestContentfulPaint = entry.startTime;
    },
    { buffered: true },
  );
  observe("layout-shift", (entry) => {
    const shift = entry as PerformanceEntry & {
      value: number;
      hadRecentInput: boolean;
    };
    if (shift.hadRecentInput) return;
    const at = shift.startTime;
    if (at - previousShift >= 1000 || at - shiftStart >= 5000) {
      shiftWindow = 0;
      shiftStart = at;
    }
    previousShift = at;
    shiftWindow += shift.value;
    layoutShift = Math.max(layoutShift, shiftWindow);
  });
  observe("longtask", (entry) => {
    longTasks++;
    longTaskMs += entry.duration;
    slowestTask = Math.max(slowestTask, entry.duration);
  });
  observe(
    "event",
    (entry) => {
      const id = (entry as PerformanceEventTiming).interactionId;
      if (id) {
        interactions.add(id);
        slowestInput = Math.max(slowestInput, entry.duration);
      }
    },
    { durationThreshold: 16 },
  );

  function finish(reason: "completed" | "navigation" | "stopped") {
    if (done) return;
    done = true;
    clearTimeout(timer);
    removeEventListener("pagehide", onHide, true);
    chrome.runtime.onMessage.removeListener(onStop);
    drains.forEach((drain) => {
      drain();
    });
    observers.forEach((observer) => {
      observer.disconnect();
    });
    const paint = (name: string) =>
      performance.getEntriesByName(name, "paint")[0]?.startTime ?? null;
    const nav = performance.getEntriesByType("navigation")[0] as
      PerformanceNavigationTiming | undefined;
    void chrome.runtime
      .sendMessage({
        type: "mods.performance.result",
        token,
        reason,
        metrics: {
          elapsed: Math.min(performance.now() - started, seconds * 1000),
          navigation: nav
            ? {
                response: nav.responseStart,
                dom: nav.domContentLoadedEventEnd,
                load: nav.loadEventEnd,
              }
            : null,
          firstPaint: paint("first-paint"),
          firstContentfulPaint: paint("first-contentful-paint"),
          largestContentfulPaint,
          layoutShift: supportedCapture.has("layout-shift")
            ? layoutShift
            : null,
          longTasks: supportedCapture.has("longtask") ? longTasks : null,
          longTaskMs: supportedCapture.has("longtask") ? longTaskMs : null,
          slowestTask: supportedCapture.has("longtask") ? slowestTask : null,
          inputCount: supportedCapture.has("event") ? interactions.size : null,
          slowestInput: interactions.size ? slowestInput : null,
        },
      })
      .catch(() => {});
  }
  const onHide = () => {
    finish("navigation");
  };
  function onStop(message: unknown, sender: chrome.runtime.MessageSender) {
    if (
      sender.id === chrome.runtime.id &&
      typeof message === "object" &&
      message &&
      "type" in message &&
      message.type === "mods.performance.stop" &&
      "token" in message &&
      message.token === token
    ) {
      finish("stopped");
    }
  }
  const timer = setTimeout(() => {
    finish("completed");
  }, seconds * 1000);
  chrome.runtime.onMessage.addListener(onStop);
  addEventListener("pagehide", onHide, { capture: true, once: true });
}
