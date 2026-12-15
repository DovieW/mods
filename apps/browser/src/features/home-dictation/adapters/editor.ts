import { portName } from "../domain/rules";
import { key } from "./storage";

function eligible() {
  if (
    !document.hasFocus() ||
    document.visibilityState !== "visible" ||
    window.top !== window
  )
    return null;
  const el = document.activeElement;
  if (
    !(el instanceof HTMLElement) ||
    el.matches(
      ":disabled,[readonly],[aria-readonly=true],[aria-disabled=true]",
    ) ||
    el.closest("[inert],[data-private],[data-sensitive]")
  )
    return null;
  if (el instanceof HTMLInputElement && !["text", "search"].includes(el.type))
    return null;
  if (!(
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLInputElement ||
    el.isContentEditable
  ))
    return null;
  const hints = ["autocomplete", "name", "id", "aria-label", "inputmode"]
    .map((k) => el.getAttribute(k) ?? "")
    .join(" ");
  if (
    /password|passcode|passwd|one.time|otp|cc-|credit.card|cvc|cvv|secret|\bpin\b|security.code|numeric/i.test(
      hints,
    ) ||
    getComputedStyle(el).getPropertyValue("-webkit-text-security") !== "none"
  )
    return null;
  return el;
}

export function watchEditor() {
  const scope = globalThis as typeof globalThis & {
    modsFocusStop?: () => void;
  };
  scope.modsFocusStop?.();
  const events = new AbortController();
  const capture = { capture: true, signal: events.signal };
  let port: chrome.runtime.Port | undefined;
  let field: HTMLElement | null = null;
  let armed = false,
    pasted = false;
  function close() {
    const prior = port;
    port = undefined;
    field = null;
    armed = false;
    pasted = false;
    prior?.disconnect();
  }
  function refresh() {
    const current = eligible();
    if (field === current) return;
    close();
    if (!current || !chrome.runtime.id) return;
    const page = location.href;
    field = current;
    const token = crypto.randomUUID();
    const connection = chrome.runtime.connect({ name: portName });
    port = connection;
    connection.onDisconnect.addListener(() => {
      if (chrome.runtime.lastError && port === connection) close();
      if (port === connection) close();
    });
    connection.onMessage.addListener(
      ({ id, phase }: { id: string; phase: string }) => {
        if (
          port !== connection ||
          eligible() !== current ||
          page !== location.href
        ) {
          close();
          return;
        }
        const ok = phase !== "enter" || pasted;
        armed = phase === "paste";
        pasted = false;
        connection.postMessage({ id, field: ok ? token : null });
      },
    );
  }
  function stop() {
    close();
    events.abort();
    chrome.storage.onChanged.removeListener(changed);
  }
  function changed(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (
      area === "local" &&
      key in changes &&
      !(changes[key].newValue as { enabled?: boolean } | undefined)?.enabled
    )
      stop();
  }
  scope.modsFocusStop = stop;
  chrome.storage.onChanged.addListener(changed);
  window.addEventListener("focus", refresh, capture);
  window.addEventListener("blur", close, capture);
  window.addEventListener("pagehide", close, capture);
  window.addEventListener("pageshow", refresh, capture);
  document.addEventListener("visibilitychange", refresh, capture);
  document.addEventListener(
    "input",
    (event) => {
      if (
        armed &&
        event.isTrusted &&
        event.target === field &&
        event instanceof InputEvent &&
        event.inputType === "insertFromPaste"
      ) {
        pasted = true;
        armed = false;
      }
    },
    capture,
  );
  refresh();
}
