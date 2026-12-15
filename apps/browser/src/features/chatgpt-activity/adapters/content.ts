import { CHATGPT_ORIGIN } from "../../../contracts/chatgpt-screenshot";
import { activeKey, activityKey, activityOptions } from "./settings";

import { setTitleDecoration } from "../../../platform/chrome/document-title";
const slot = Symbol.for("dovies-browser-mods.chatgpt-activity");
const composerForms =
  'form[data-chatgpt-composer], form[data-thread-find-composer="true"]';
const legacyStop =
  'button[data-testid="stop-button"], button[data-testid="stop-generating-button"], button[aria-label="Stop generating"]';
const stop = `${legacyStop}, :is(${composerForms}) button[type="button"][aria-label="Stop"]`;
const idle = `button[data-testid="send-button"], :is(${composerForms}) button:is([type="submit"][aria-label="Send"], [data-composer-voice-start])`;
const controls = `${stop}, ${idle}`;
const composerElements = `${composerForms}, [data-composer-input], #prompt-textarea, #composer-background`;
const discovery = `${composerElements}, ${legacyStop}`;
const hidden = '[hidden], [inert], [aria-hidden="true"]';
const visibilityAttributes = [
  "hidden",
  "inert",
  "aria-hidden",
  "class",
  "style",
];
const composerAttributes = [
  "id",
  "data-chatgpt-composer",
  "data-thread-find-composer",
  "data-composer-input",
];
const remountGraceMs = 200;

function findComposers(selector: string) {
  const found = new Set<Element>();
  for (const anchor of document.querySelectorAll(selector)) {
    const root =
      anchor.closest("form") ?? anchor.closest("#composer-background");
    if (root) found.add(root);
  }
  return found;
}

function hasVisibleControl(composers: Set<Element>, selector: string) {
  for (const composer of composers) {
    for (const control of composer.querySelectorAll(selector)) {
      if (
        !control.closest(hidden) &&
        control.checkVisibility({ visibilityProperty: true })
      )
        return true;
    }
  }
  return false;
}

function composerAppeared({ type, target, addedNodes }: MutationRecord) {
  if (type === "attributes")
    return target instanceof Element && target.matches(discovery);
  return [...addedNodes].some(
    (node) =>
      node instanceof Element &&
      (node.matches(discovery) || node.querySelector(discovery) !== null),
  );
}

export function startChatgptActivity() {
  if (location.origin !== CHATGPT_ORIGIN) return;
  const context = globalThis as typeof globalThis & {
    [slot]?: (() => void) | undefined;
  };
  context[slot]?.();
  context[slot] = dispose;
  let composers = new Set<Element>();
  const ancestors = new Set<Node>();
  let findOnUpdate = true;
  let remountTimer: number | undefined;
  let marked = false;
  let enabled = false;
  let queued = false;
  let revision = 0;

  const dom = new MutationObserver((changes) => {
    if (!composers.size && !changes.some(composerAppeared)) return;
    if (
      !composers.size ||
      changes.some(
        ({ attributeName, target }) =>
          ancestors.has(target) ||
          (attributeName && target instanceof Element && composers.has(target)),
      )
    )
      findOnUpdate = true;
    if (findOnUpdate || changes.some(affectsControls)) schedule();
  });
  const title = new MutationObserver(schedule);

  function affectsControls({ attributeName, target }: MutationRecord) {
    if (attributeName !== "class" && attributeName !== "style") return true;
    if (!(target instanceof HTMLElement)) return false;
    return target.matches(controls) || target.querySelector(controls) !== null;
  }

  function cancelRemountTimer() {
    window.clearTimeout(remountTimer);
    remountTimer = undefined;
  }

  function clearTitle() {
    cancelRemountTimer();
    if (marked) setTitleDecoration({ responding: false });
    marked = false;
  }

  function observeComposers() {
    dom.disconnect();
    ancestors.clear();
    findOnUpdate = false;
    composers = findComposers(composerElements);
    if (!composers.size) composers = findComposers(legacyStop);
    if (!composers.size) {
      dom.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [...composerAttributes, "data-testid", "aria-label"],
      });
      return;
    }
    for (const composer of composers) {
      dom.observe(composer, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          ...composerAttributes,
          ...visibilityAttributes,
          "data-testid",
          "type",
          "aria-label",
          "data-composer-voice-start",
        ],
      });
      for (
        let parent = composer.parentElement;
        parent;
        parent = parent.parentElement
      )
        if (!composers.has(parent)) ancestors.add(parent);
    }
    for (const ancestor of ancestors)
      dom.observe(ancestor, {
        childList: true,
        attributes: true,
        attributeFilter: visibilityAttributes,
      });
  }

  function update(afterRemountGrace = false) {
    queued = false;
    if (!enabled) return;
    if (findOnUpdate) observeComposers();
    if (!hasVisibleControl(composers, stop)) {
      if (!marked) return;
      if (afterRemountGrace || hasVisibleControl(composers, idle)) clearTitle();
      else
        remountTimer ??= window.setTimeout(() => {
          update(true);
        }, remountGraceMs);
      return;
    }
    cancelRemountTimer();
    marked = true;
    setTitleDecoration({ responding: true });
  }

  function schedule() {
    if (queued || !enabled) return;
    queued = true;
    queueMicrotask(update);
  }

  function stopObserving() {
    enabled = false;
    dom.disconnect();
    title.disconnect();
    composers.clear();
    ancestors.clear();
    findOnUpdate = true;
    clearTitle();
  }

  async function reconcile() {
    const latest = ++revision;
    const value = await activityOptions.read();
    if (latest !== revision) return;
    if (!value.active || !value.enabled) {
      dispose();
      return;
    }
    if (!enabled) {
      enabled = true;
      title.observe(document.head, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      schedule();
    }
  }

  function settings(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (area === "local" && (activeKey in changes || activityKey in changes))
      void reconcile().catch(dispose);
  }

  function hide(event: PageTransitionEvent) {
    if (!event.persisted) dispose();
    else {
      revision++;
      stopObserving();
    }
  }
  function show(event: PageTransitionEvent) {
    if (event.persisted) void reconcile().catch(dispose);
  }
  function dispose() {
    revision++;
    stopObserving();
    chrome.storage.onChanged.removeListener(settings);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
    if (context[slot] === dispose) context[slot] = undefined;
  }

  chrome.storage.onChanged.addListener(settings);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  void reconcile().catch(dispose);
}
