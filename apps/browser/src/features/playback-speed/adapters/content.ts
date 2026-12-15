import type {
  PlaybackAction,
  PlaybackPlayer,
} from "../../../contracts/playback-speed";
import {
  grantedAt,
  shortcutPolicy,
  settingsFrom,
  isExcluded,
  pagePolicy,
  seekPosition,
  stepRate,
  validRate,
} from "../domain/settings";
import {
  configKey,
  playerSymbol,
  rememberedKey,
  tabNavigatedMessage,
  tabUrlMessage,
  topNavigatedMessage,
  type PlaybackConfig,
} from "./config";
import { playbackIndicator } from "./hud";

type Policy = NonNullable<ReturnType<typeof pagePolicy>>;
type MediaState = {
  id: number;
  source: string;
  applied: boolean;
  usedAt: number;
  chosen?: number | undefined;
  expected?: number | undefined;
  commandedAt?: number | undefined;
  retries: number;
};

type PageController = {
  list: () => PlaybackPlayer[];
  act: (id: number, action: PlaybackAction, address: string) => boolean;
  dispose: () => void;
};

const controllerKey = Symbol.for(playerSymbol);
type Context = typeof globalThis & {
  [controllerKey]?: PageController | undefined;
};

const mediaEvents = [
  "loadedmetadata",
  "durationchange",
  "play",
  "pause",
  "emptied",
  "ratechange",
];
const editable =
  "input,textarea,select,button,summary,a[href],[role=button],[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],[role=slider],[role=spinbutton],[role=listbox],[role=option],[role=menu],[role=menubar],[role=menuitem],[role=tab],[role=tablist],[role=tree],[role=treeitem],[role=grid],[role=scrollbar]";

function areaOf(media: HTMLMediaElement) {
  if (!(media instanceof HTMLVideoElement)) return 0;
  const { left, right, top, bottom } = media.getBoundingClientRect();
  return (
    Math.max(0, Math.min(right, innerWidth) - Math.max(left, 0)) *
    Math.max(0, Math.min(bottom, innerHeight) - Math.max(top, 0))
  );
}

export function startPlaybackSpeed() {
  const realm = globalThis as Context;
  // Dynamic registration and live adoption can reach the same document.
  if (realm[controllerKey]) return;

  const topFrame = window === window.top;
  const privateWindow = chrome.extension.inIncognitoContext;
  let config: PlaybackConfig | undefined;
  let topAddress = topFrame ? location.href : "";
  let remembered: unknown;
  let shortcuts: ReturnType<typeof shortcutPolicy> | undefined;
  const held = new Set<string>();
  let policy: Policy | undefined;
  let disposed = false;
  let generation = 0;
  let serial = 0;
  let lastInteraction = -Infinity;
  let reminder: ReturnType<typeof setTimeout> | undefined;
  let observer: MutationObserver | undefined;
  let listeners: AbortController | undefined;
  let hud: ReturnType<typeof playbackIndicator> | undefined;
  const players = new Map<HTMLMediaElement, MediaState>();
  const roots = new Set<Node>();
  const popups = new Set<chrome.runtime.Port>();

  function notifyPopup() {
    for (const port of popups) {
      try {
        port.postMessage("changed");
      } catch {
        popups.delete(port);
      }
    }
  }

  function connectPopup(port: chrome.runtime.Port) {
    if (
      port.name !== "mods.playbackSpeed.popup" ||
      port.sender?.id !== chrome.runtime.id ||
      port.sender.url !== chrome.runtime.getURL("popup.html")
    )
      return;
    popups.add(port);
    port.onDisconnect.addListener(() => {
      popups.delete(port);
    });
  }

  function applyRate(media: HTMLMediaElement, state: MediaState, rate: number) {
    if (media.playbackRate === rate) return true;
    try {
      state.expected = rate;
      media.playbackRate = rate;
      if (media.playbackRate === rate) return true;
      state.expected = undefined;
      return false;
    } catch {
      state.expected = undefined;
      return false;
    }
  }

  function initialize(media: HTMLMediaElement, state: MediaState) {
    if (
      state.source !== media.currentSrc ||
      (state.applied && !media.readyState)
    ) {
      state.source = media.currentSrc;
      state.applied = false;
      state.chosen = undefined;
      state.expected = undefined;
      state.retries = 0;
      state.usedAt = 0;
      state.commandedAt = undefined;
      hud?.forget(state.id);
    }
    if (!config || !policy || state.applied || !media.readyState) return;
    state.applied = true;
    const rate =
      policy.rate ??
      (config.settings.remember && validRate(remembered)
        ? remembered
        : config.settings.rate);
    state.chosen = rate;
    applyRate(media, state, rate);
  }

  function eligible(media: HTMLMediaElement) {
    return (
      media.isConnected &&
      media.readyState > 0 &&
      (media instanceof HTMLVideoElement || config?.settings.audio === true)
    );
  }

  function track(media: HTMLMediaElement) {
    if (media instanceof HTMLAudioElement && config?.settings.audio !== true)
      return;
    let state = players.get(media);
    if (!state) {
      state = {
        id: ++serial,
        source: media.currentSrc,
        applied: false,
        usedAt: 0,
        retries: 0,
      };
      players.set(media, state);
    }
    initialize(media, state);
    return state;
  }

  function remember(rate: number) {
    if (!config?.settings.remember || privateWindow || !validRate(rate)) return;
    remembered = rate;
    clearTimeout(reminder);
    reminder = setTimeout(() => {
      void chrome.storage.local.set({ [rememberedKey]: rate }).catch(dispose);
    }, 400);
  }

  function onMedia(event: Event) {
    const media = event.target;
    if (!(media instanceof HTMLMediaElement) || !media.isConnected) return;
    const state = track(media);
    notifyPopup();
    if (!state || event.type !== "ratechange" || !state.applied) return;
    const actual = media.playbackRate;
    const expected = state.expected;
    state.expected = undefined;
    if (actual === expected) return;
    // Players may restore 1× asynchronously during startup. Only defend
    // the explicit command briefly, yielding to subsequent user input.
    const now = performance.now();
    const recentCommand =
      state.commandedAt !== undefined &&
      state.commandedAt >= lastInteraction &&
      now - state.commandedAt <= 750;
    if (
      (recentCommand || (policy?.lock && now - lastInteraction > 750)) &&
      state.chosen !== undefined &&
      actual === 1 &&
      state.chosen !== actual &&
      state.retries < 3
    ) {
      ++state.retries;
      if (applyRate(media, state, state.chosen)) return;
    }
    if (actual !== state.chosen) {
      state.commandedAt = undefined;
      hud?.updateRate(state.id, actual);
      state.chosen = actual;
      remember(actual);
    }
  }

  function addRoot(root: Document | ShadowRoot) {
    if (!listeners || roots.has(root)) return;
    roots.add(root);
    observer?.observe(root, { childList: true, subtree: true });
    for (const event of mediaEvents)
      root.addEventListener(event, onMedia, {
        capture: true,
        signal: listeners.signal,
      });
    scan(root);
  }

  function inspect(element: Element) {
    if (element instanceof HTMLMediaElement) track(element);
    if (element.shadowRoot) addRoot(element.shadowRoot);
  }

  function scan(node: ParentNode) {
    if (node instanceof Element) inspect(node);
    // TreeWalker avoids allocating a full-document querySelectorAll snapshot.
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
    for (let item = walker.nextNode(); item; item = walker.nextNode())
      if (item instanceof Element) inspect(item);
  }

  function handleChanges(records: MutationRecord[]) {
    const added = new Set<Element>();
    let removed = false;
    for (const record of records) {
      if (record.removedNodes.length) removed = true;
      for (const node of record.addedNodes)
        if (node instanceof Element && node.isConnected) added.add(node);
    }
    for (const node of added) {
      let covered = false;
      for (
        let parent = node.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        if (added.has(parent)) {
          covered = true;
          break;
        }
      }
      if (!covered) scan(node);
    }
    if (!removed) return;
    for (const [media, state] of players) {
      if (!media.isConnected) {
        hud?.forget(state.id);
        players.delete(media);
        notifyPopup();
      }
    }
    // MutationObserver has no per-root unobserve. Reattach only when a
    // previously observed shadow host has left the document.
    const detachedRoots = [...roots].filter(
      (root) => root instanceof ShadowRoot && !root.host.isConnected,
    );
    if (!detachedRoots.length) return;
    for (const root of detachedRoots) {
      for (const event of mediaEvents)
        root.removeEventListener(event, onMedia, true);
      roots.delete(root);
    }
    observer?.disconnect();
    for (const root of roots)
      observer?.observe(root, { childList: true, subtree: true });
  }

  function collect() {
    if (!policy) return [];
    return [...players].flatMap(([media, state]) => {
      if (!eligible(media)) return [];
      const kind = media instanceof HTMLVideoElement ? "Video" : "Audio";
      const area = areaOf(media);
      const playing = !media.paused && !media.ended;
      if (kind === "Video" && !area && !playing && !state.usedAt) return [];
      return [
        {
          media,
          state,
          player: {
            id: state.id,
            kind,
            area,
            playing,
            rate: media.playbackRate,
            usedAt: state.usedAt,
            seekable: media.seekable.length > 0,
            rateAdjustable: !(media.srcObject instanceof MediaStream),
          } satisfies PlaybackPlayer,
        },
      ];
    });
  }

  function operate(
    media: HTMLMediaElement,
    state: MediaState,
    action: PlaybackAction,
  ) {
    if (!config || !policy || !eligible(media)) return false;
    const { preferred, rateStep, seekStep } = config.settings;
    let description: string;
    if (action === "rewind" || action === "advance") {
      const current = media.currentTime;
      const ranges = Array.from(
        { length: media.seekable.length },
        (_, index) =>
          [media.seekable.start(index), media.seekable.end(index)] as const,
      );
      const next = seekPosition(
        current,
        action === "rewind" ? -seekStep : seekStep,
        ranges,
      );
      if (next === undefined) return false;
      try {
        media.currentTime = next;
      } catch {
        return false;
      }
      description = `${next < current ? "−" : "+"}${Math.round(Math.abs(next - current) * 10) / 10} s`;
    } else {
      if (media.srcObject instanceof MediaStream) return false;
      const current = media.playbackRate;
      const rate =
        typeof action === "object"
          ? action.rate
          : action === "preferred"
            ? current === preferred
              ? 1
              : preferred
            : action === "reset"
              ? 1
              : stepRate(current, action === "faster" ? rateStep : -rateStep);
      if (rate === current) return false;
      if (!applyRate(media, state, rate)) return false;
      state.chosen = rate;
      state.commandedAt = performance.now();
      state.retries = 0;
      remember(rate);
      description = `${media.playbackRate}×`;
    }
    state.usedAt = Date.now();
    const overlay = config.settings.overlay;
    if (overlay.enabled)
      (hud ??= playbackIndicator()).show(
        description,
        action === "advance" || action === "rewind"
          ? { ...overlay, duration: overlay.seekDuration }
          : overlay,
        description.endsWith("×") ? state.id : undefined,
      );
    return true;
  }

  function sorted() {
    return collect().sort((a, b) => comparePlayers(a.player, b.player));
  }

  function release() {
    held.clear();
  }
  function consume(event: KeyboardEvent) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function onRelease(event: KeyboardEvent) {
    if (event.isTrusted && held.delete(event.code)) consume(event);
  }
  function onKey(event: KeyboardEvent) {
    if (!shortcuts || shortcuts.mode === "page") return;
    if (
      !policy ||
      !config ||
      (topFrame && location.href !== topAddress) ||
      !event.isTrusted ||
      !event.cancelable ||
      (event.defaultPrevented && shortcuts.mode !== "both") ||
      event.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      document.designMode === "on" ||
      event
        .composedPath()
        .some((node) => node instanceof Element && node.matches(editable))
    )
      return;
    const action = playbackActions.find(
      (action) => shortcuts?.keys[action] === event.code,
    );
    if (!action) return;
    const target = sorted()[0];
    if (!target) return;
    const seeking = action === "advance" || action === "rewind";
    if (seeking ? !target.player.seekable : !target.player.rateAdjustable)
      return;
    if (shortcuts.mode === "override") {
      held.add(event.code);
      consume(event);
    }
    lastInteraction = performance.now();
    operate(target.media, target.state, action);
  }

  function interaction(event: Event) {
    if (!event.isTrusted) return;
    lastInteraction = performance.now();
    // Discover a shadow root attached after its host was inserted.
    for (const node of event.composedPath())
      if (node instanceof Element && node.shadowRoot) addRoot(node.shadowRoot);
  }

  function startWatching() {
    if (listeners) return;
    listeners = new AbortController();
    observer = new MutationObserver(handleChanges);
    addRoot(document);
    window.addEventListener("keydown", interaction, {
      capture: true,
      signal: listeners.signal,
    });
    window.addEventListener("pointerdown", interaction, {
      capture: true,
      signal: listeners.signal,
    });
  }

  function stopWatching() {
    shortcuts = undefined;
    release();
    listeners?.abort();
    observer?.disconnect();
    hud?.clear();
    clearTimeout(reminder);
    listeners = undefined;
    observer = undefined;
    players.clear();
    roots.clear();
  }

  function updatePolicy() {
    policy =
      config &&
      grantedAt(config.origins, topAddress) &&
      grantedAt(config.origins, location.href) &&
      !isExcluded(config.rules, location.href)
        ? pagePolicy(config.settings, config.rules, topAddress)
        : undefined;
    shortcuts =
      policy && config
        ? shortcutPolicy(config.settings, topAddress, location.href)
        : undefined;
    if (policy) startWatching();
    else stopWatching();
  }

  async function refreshAddress() {
    const requested = ++generation;
    let url: unknown = location.href;
    if (!topFrame) {
      try {
        url = window.top?.location.href;
      } catch {
        url = await chrome.runtime.sendMessage({ type: tabUrlMessage });
      }
    }
    if (disposed || requested !== generation) return;
    topAddress = typeof url === "string" ? url : "";
    updatePolicy();
  }

  function navigate() {
    void refreshAddress().catch(dispose);
  }

  function onNavigation() {
    const changed = topFrame && location.href !== topAddress;
    navigate();
    if (changed && window.length > 0)
      void chrome.runtime
        .sendMessage({ type: topNavigatedMessage })
        .catch(() => {});
  }

  function message(raw: unknown, sender: chrome.runtime.MessageSender) {
    if (
      !topFrame &&
      sender.id === chrome.runtime.id &&
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      raw.type === tabNavigatedMessage
    )
      navigate();
  }

  function changed(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (area !== "local") return;
    if (rememberedKey in changes)
      remembered = privateWindow ? undefined : changes[rememberedKey].newValue;
    if (configKey in changes)
      refreshConfig(changes[configKey].newValue as PlaybackConfig | undefined);
  }

  function refreshConfig(next?: PlaybackConfig) {
    const audioChanged = config?.settings.audio !== next?.settings.audio;
    config = next
      ? { ...next, settings: settingsFrom(next.settings) }
      : undefined;
    if (!next?.settings.enabled || !grantedAt(next.origins, location.href)) {
      dispose();
      return;
    }
    if (audioChanged && listeners) {
      stopWatching();
    }
    navigate();
  }

  function restore(event: PageTransitionEvent) {
    if (event.persisted) navigate();
  }

  function hide(event: PageTransitionEvent) {
    if (event.persisted) stopWatching();
    else dispose();
  }

  function dispose() {
    disposed = true;
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onRelease, true);
    window.removeEventListener("blur", release);
    policy = undefined;
    stopWatching();
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", restore);
    window.navigation.removeEventListener("currententrychange", onNavigation);
    chrome.storage.onChanged.removeListener(changed);
    chrome.runtime.onMessage.removeListener(message);
    chrome.runtime.onConnect.removeListener(connectPopup);
    for (const port of popups) port.disconnect();
    popups.clear();
    if (realm[controllerKey] === controller) realm[controllerKey] = undefined;
  }

  const controller: PageController = {
    list: () => sorted().map(({ player }) => player),
    act: (id, action, address) => {
      if (address !== topAddress || (topFrame && address !== location.href))
        return false;
      for (const [media, state] of players)
        if (state.id === id) return operate(media, state, action);
      return false;
    },
    dispose,
  };
  realm[controllerKey] = controller;
  // Register before the page installs capture handlers. Stay inert until policy and media are ready.
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onRelease, true);
  window.addEventListener("blur", release);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", restore);
  window.navigation.addEventListener("currententrychange", onNavigation);
  if (!topFrame) chrome.runtime.onMessage.addListener(message);
  chrome.storage.onChanged.addListener(changed);
  chrome.runtime.onConnect.addListener(connectPopup);
  void chrome.storage.local
    .get(privateWindow ? [configKey] : [configKey, rememberedKey])
    .then((values) => {
      if (disposed || config) return;
      remembered = values[rememberedKey];
      refreshConfig(values[configKey] as PlaybackConfig | undefined);
    })
    .catch(dispose);
}
import { playbackActions } from "../../../contracts/playback-speed";
import { comparePlayers } from "../domain/settings";
