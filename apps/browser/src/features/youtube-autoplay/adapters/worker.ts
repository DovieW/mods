import { youtubeAutoplay } from "./settings";

// Overlapping documents can briefly share the same tab during navigation.
const guards = new Map<
  number,
  { count: number; owned: boolean; queue: Promise<void> }
>();
function protectAudio(tabId: number, port: chrome.runtime.Port) {
  const guard = guards.get(tabId) ?? {
    count: 0,
    owned: false,
    queue: Promise.resolve(),
  };
  guards.set(tabId, guard);
  if (++guard.count === 1) {
    guard.queue = guard.queue
      .then(async () => {
        const info = (await chrome.tabs.get(tabId)).mutedInfo;
        if (!guard.count || !info || info.muted) return;
        await chrome.tabs.update(tabId, { muted: true });
        guard.owned = true;
      })
      .catch(() => {});
  }
  let released = false;
  function release() {
    if (released) return;
    released = true;
    clearTimeout(limit);
    if (--guard.count) return;
    guard.queue = guard.queue
      .then(async () => {
        if (!guard.owned || guard.count) return;
        const state = (await chrome.tabs.get(tabId)).mutedInfo;
        if (guard.count) return;
        if (state?.muted && state.extensionId === chrome.runtime.id)
          await chrome.tabs.update(tabId, { muted: false });
        guard.owned = false;
      })
      .catch(() => {})
      .finally(() => {
        if (!guard.count && guards.get(tabId) === guard) guards.delete(tabId);
      });
  }
  const limit = setTimeout(release, 5000);
  port.onDisconnect.addListener(release);
}
export function registerYouTubeAutoplay() {
  youtubeAutoplay.register();
  chrome.runtime.onConnect.addListener((port) => {
    const sender = port.sender;
    const tabId = sender?.tab?.id;
    if (
      (port.name !== "mods.youtubePlayback" &&
        port.name !== "mods.youtubePause") ||
      sender?.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      tabId === undefined ||
      !/^https?:/.test(sender.url ?? "")
    )
      return;
    if (port.name === "mods.youtubePause") {
      protectAudio(tabId, port);
      return;
    }
    const send = (active: boolean, initial: boolean) => {
      try {
        port.postMessage({ active, initial });
      } catch {
        /* The page or gate already closed. */
      }
    };
    const select = ({ tabId: selected }: { tabId: number }) => {
      if (selected === tabId) send(true, false);
    };
    chrome.tabs.onActivated.addListener(select);
    port.onDisconnect.addListener(() => {
      chrome.tabs.onActivated.removeListener(select);
    });
    send(sender.tab?.active === true, true);
  });
}
