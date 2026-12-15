import { succeeded } from "../../../contracts/action-messages";
import { pageNotice } from "../../../ui/page-notice";
import { pagePerformance } from "./page-alert-settings";

export function watchPagePerformance() {
  if (
    chrome.extension.inIncognitoContext ||
    !PerformanceObserver.supportedEntryTypes.includes("longtask")
  )
    return;
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let recent: { at: number; duration: number }[] = [];
  let seenAt = -Infinity;
  let dismiss: (() => void) | undefined;
  function close() {
    dismiss?.();
    dismiss = undefined;
  }
  async function act(action: "details" | "unload") {
    const result: unknown = await chrome.runtime.sendMessage({
      type: "mods.performance.alertAction",
      action,
    });
    if (!succeeded(result))
      throw Error(
        action === "unload"
          ? "Could not open Tab Discarder."
          : "Could not open the performance dashboard.",
      );
    close();
  }
  const observer = new PerformanceObserver((list) => {
    if (document.hidden || dismiss) return;
    const now = performance.now();
    if (now - seenAt < 90_000) return;
    const tasks = list.getEntries().filter((entry) => entry.duration >= 150);
    recent = [
      ...recent,
      ...tasks.map((entry) => ({
        at: entry.startTime,
        duration: entry.duration,
      })),
    ]
      .filter(({ at }) => now - at <= 8000)
      .slice(-20);
    const longest = Math.max(0, ...recent.map(({ duration }) => duration));
    const total = recent.reduce((sum, task) => sum + task.duration, 0);
    if (longest < 450 && (recent.length < 3 || total < 600)) return;
    seenAt = now;
    dismiss = pageNotice(
      "slow",
      "This tab is slow",
      longest >= 450
        ? `A page task held the main thread for ${Math.round(longest)} ms.`
        : `${recent.length} page tasks held the main thread for ${Math.round(total)} ms over the last eight seconds.`,
      [
        { label: "View details", run: () => act("details") },
        { label: "Review tab to discard", run: () => act("unload") },
      ],
      close,
    );
    recent = [];
  });
  function visibility() {
    if (document.hidden) {
      observer.disconnect();
      recent = [];
    } else observer.observe({ type: "longtask" });
  }
  function dispose() {
    observer.disconnect();
    close();
    lifecycle.abort();
    unwatch();
  }
  const unwatch = pagePerformance.onDisabled(dispose);
  document.addEventListener("visibilitychange", visibility, { signal });
  window.addEventListener(
    "pagehide",
    (event) => {
      if (!event.persisted) dispose();
    },
    { signal },
  );
  visibility();
}
