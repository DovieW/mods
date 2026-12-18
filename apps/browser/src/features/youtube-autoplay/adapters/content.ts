import { createPlaybackGate, policy, policyKey } from "../domain/gate";
import { youtubeAutoplay } from "./settings";

const control =
  ".ytp-play-button, .ytp-large-play-button, .ytp-cued-thumbnail-overlay, .html5-video-player video";

export function startYouTubeAutoplay() {
  const events = new AbortController();
  const { signal } = events;
  let config: ReturnType<typeof policy> | undefined;
  let startedAt = 0;
  let startedHidden = document.hidden;
  function watchId() {
    if (config?.all) {
      const video = /^\/(shorts|live|embed)\/([^/]+)/.exec(location.pathname);
      if (video) return video[0];
      if (location.pathname !== "/watch") return location.pathname;
    }
    return location.pathname === "/watch"
      ? new URLSearchParams(location.search).get("v")
      : null;
  }

  let key = watchId();
  let gate = createPlaybackGate(0, true);
  let blocked: HTMLVideoElement | undefined;
  let port: chrome.runtime.Port | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  function settle(cancel = false) {
    document.dispatchEvent(
      new Event(cancel ? "mods-youtube-cancel" : "mods-youtube-settled"),
    );
  }
  function closeGateConnection(cancel = false) {
    clearTimeout(deadline);
    deadline = undefined;
    const previous = port;
    port = undefined;
    previous?.disconnect();
    // Requests may already be waiting while the saved policy is loading.
    if (previous || cancel) settle(cancel);
  }
  function connect() {
    closeGateConnection();
    if (!config) return;
    if (config.all || gate.shouldPlay()) {
      settle();
      return;
    }
    const grace = config.seconds * 1000;
    gate = createPlaybackGate(startedAt, true, grace);
    const connection = chrome.runtime.connect({ name: "mods.youtubePlayback" });

    port = connection;
    connection.onMessage.addListener((report: unknown) => {
      if (
        port !== connection ||
        !report ||
        typeof report !== "object" ||
        !("active" in report) ||
        typeof report.active !== "boolean"
      )
        return;
      if (report.active) {
        if ("initial" in report && report.initial === true && !startedHidden)
          gate.deliberatePlay();
        if (gate.select(performance.now())) resume();
        closeGateConnection();
      } else {
        deadline ??= setTimeout(
          () => {
            closeGateConnection();
          },
          Math.max(0, grace - (performance.now() - startedAt)),
        );
      }
    });
    connection.onDisconnect.addListener(() => {
      if (port !== connection) return;
      port = undefined;
      clearTimeout(deadline);
      deadline = undefined;
      if (
        !document.hidden &&
        (!startedHidden || gate.select(performance.now()))
      ) {
        gate.deliberatePlay();
        resume();
      }
      settle();
    });
  }

  let shield: chrome.runtime.Port | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function releaseSound() {
    clearTimeout(timer);
    shield?.disconnect();
    shield = undefined;
  }
  function verifyPause() {
    if (!key || gate.shouldPlay() || signal.aborted) return;
    shield ??= chrome.runtime.connect({ name: "mods.youtubePause" });
    clearTimeout(timer);
    // Recheck the actual player, including replacements and playlist reuse.
    let quiet = false;
    let checks = 0;
    function check() {
      const playing = Array.from(document.querySelectorAll("video")).filter(
        (video) => !video.paused,
      );
      if (++checks > 25 || (!playing.length && quiet)) {
        releaseSound();
        return;
      }
      quiet = !playing.length;
      for (const video of playing) {
        blocked = video;
        video.pause();
      }
      timer = setTimeout(check, 150);
    }
    timer = setTimeout(check, 100);
  }
  function route() {
    const next = watchId();
    if (key === next) return;
    const continuing =
      !config?.all && key !== null && gate.continuesInBackground();
    releaseSound();
    key = next;
    blocked = undefined;
    closeGateConnection(true);
    if (!continuing) {
      gate = createPlaybackGate(0, true);
      startedAt = performance.now();
      startedHidden = document.hidden;
      if (key && config?.all) {
        // A playlist can reuse a playing element without a fresh play event.
        for (const media of document.querySelectorAll("video")) {
          if (!media.paused) {
            verifyPause();
            media.pause();
          }
        }
      } else if (key) connect();
    }
  }

  function capture(event: Event) {
    route();
    if ((!key && config) || !(event.target instanceof HTMLVideoElement)) return;
    if (gate.shouldPlay()) {
      if (event.type !== "mods-youtube-before-play") gate.startedPlaying();
    } else {
      blocked = event.target;
      verifyPause();
      if (event.type === "mods-youtube-before-play") event.preventDefault();
      event.target.pause();
    }
  }
  function resume() {
    releaseSound();
    const media = blocked;
    blocked = undefined;
    if (media?.isConnected) void media.play().catch(() => {});
  }
  function user(event: Event) {
    if (!event.isTrusted || document.hidden) return;
    route();
    if (!key) return;
    const target = event.target instanceof Element ? event.target : undefined;
    if (target?.closest("input, textarea, [contenteditable], select")) return;
    const valid =
      event.type === "click"
        ? target?.closest(control)
        : event instanceof KeyboardEvent &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          (event.key.toLowerCase() === "k" ||
            ((event.key === " " || event.key === "Enter") &&
              (target?.closest(".html5-video-player") ||
                (event.key === " " && target === document.body))));
    if (valid) {
      releaseSound();
      gate.deliberatePlay();
      blocked = undefined;
      // The user's own play request supersedes any queued autoplay.
      closeGateConnection(true);
    }
  }
  function dispose() {
    releaseSound();
    if (!document.hidden) resume();
    closeGateConnection(true);
    unwatch();
    events.abort();
    document.dispatchEvent(new Event("mods-youtube-stop"));
  }
  const unwatch = youtubeAutoplay.onDisabled(dispose);
  document.addEventListener(
    "mods-youtube-check-pending",
    (event) => {
      route();
      if (
        event.target instanceof HTMLVideoElement &&
        !gate.shouldPlay() &&
        (!config || port)
      )
        event.preventDefault();
    },
    { capture: true, signal },
  );
  document.addEventListener("mods-youtube-before-play", capture, {
    capture: true,
    signal,
  });
  document.addEventListener(
    "loadstart",
    (event) => {
      if (event.target instanceof HTMLVideoElement) {
        route();
        if (config?.all || document.hidden) verifyPause();
      }
    },
    { capture: true, signal },
  );
  document.addEventListener("play", capture, { capture: true, signal });
  document.addEventListener("playing", capture, { capture: true, signal });
  document.addEventListener("click", user, { capture: true, signal });
  document.addEventListener("keydown", user, { capture: true, signal });
  document.addEventListener("yt-navigate-finish", route, { signal });
  navigation.addEventListener("currententrychange", route, { signal });
  window.addEventListener(
    "pagehide",
    (event) => {
      if (!event.persisted) dispose();
    },
    { signal },
  );
  function initialize(values: Record<string, unknown>) {
    if (signal.aborted) return;
    config = policy(values[policyKey]);
    key = watchId();
    if (key) {
      connect();
      if (config.all || document.hidden) verifyPause();
    } else {
      resume();
      settle();
    }
  }
  void chrome.storage.local.get(policyKey).then(initialize, () => {
    initialize({});
  });
}
