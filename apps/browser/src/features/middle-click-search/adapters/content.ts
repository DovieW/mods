import { preferences, settingsForPage, webUrl } from "../domain/search";
import { scopeKey, settingsKey } from "./storage";

const installed = Symbol.for("dovies-browser-mods.middle-click-search");
type Context = typeof globalThis & { [installed]?: (() => void) | undefined };

export function startMiddleClickSearch() {
  const context = globalThis as Context;
  context[installed]?.();
  let disposed = false;
  let settings = preferences(undefined);
  let version = 0;
  let pending = false;

  function selected(event: MouseEvent) {
    if (
      !event.isTrusted ||
      !event.cancelable ||
      event.defaultPrevented ||
      event.button !== 1 ||
      event.altKey ||
      event.shiftKey ||
      event
        .composedPath()
        .some(
          (node) =>
            node instanceof Element && node.matches("a[href],area[href]"),
        )
    )
      return;
    const page = webUrl(location.href) ?? webUrl(location.origin);
    if (page && !settingsForPage(settings, page).enabled) return;
    const field = document.activeElement;
    if (
      field instanceof HTMLInputElement ||
      field instanceof HTMLTextAreaElement
    ) {
      if (
        field instanceof HTMLInputElement &&
        !["text", "search", "url", "tel"].includes(field.type)
      )
        return;
      const start = field.selectionStart ?? 0;
      const end = field.selectionEnd ?? 0;
      const text = field.value.slice(start, end).trim();
      if (!text || text.length > 8000) return;
      return {
        text,
        clear: () => {
          if (
            document.activeElement === field &&
            field.selectionStart === start &&
            field.selectionEnd === end &&
            field.value.slice(start, end).trim() === text
          )
            field.setSelectionRange(end, end);
        },
      };
    }
    const selection = window.getSelection();
    const text = selection?.toString().trim();
    if (!selection || !text || text.length > 8000) return;
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
    return {
      text,
      clear: () => {
        if (
          selection.anchorNode === anchorNode &&
          selection.anchorOffset === anchorOffset &&
          selection.focusNode === focusNode &&
          selection.focusOffset === focusOffset &&
          selection.toString().trim() === text
        )
          selection.removeAllRanges();
      },
    };
  }

  function preventAutoscroll(event: MouseEvent) {
    if (selected(event)) event.preventDefault();
  }
  function activate(event: MouseEvent) {
    const selection = selected(event);
    if (!selection) return;
    event.preventDefault();
    if (pending) return;
    pending = true;
    void chrome.runtime
      .sendMessage({
        type: "middle-click-search",
        text: selection.text,
        reverse: event.ctrlKey || event.metaKey,
      })
      .then((ok: unknown) => {
        if (ok === true && !disposed && settings.clearSelection)
          selection.clear();
      })
      .catch(dispose)
      .finally(() => {
        pending = false;
      });
  }
  function stopOnNavigation(event: PageTransitionEvent) {
    if (!event.persisted) dispose();
  }
  function dispose() {
    disposed = true;
    window.removeEventListener("mousedown", preventAutoscroll);
    window.removeEventListener("auxclick", activate);
    window.removeEventListener("pagehide", stopOnNavigation);
    chrome.storage.onChanged.removeListener(changed);
    if (context[installed] === dispose) context[installed] = undefined;
  }
  async function refresh() {
    const requested = ++version;
    const values = await chrome.storage.local.get([scopeKey, settingsKey]);
    if (disposed || requested !== version) return;
    settings = preferences(values[settingsKey]);
    if (!settings.enabled || values[scopeKey] !== true) {
      dispose();
      return;
    }
    window.addEventListener("mousedown", preventAutoscroll);
    window.addEventListener("auxclick", activate);
  }
  function changed(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (area === "local" && (scopeKey in changes || settingsKey in changes))
      void refresh().catch(dispose);
  }
  context[installed] = dispose;
  window.addEventListener("pagehide", stopOnNavigation);
  chrome.storage.onChanged.addListener(changed);
  void refresh().catch(dispose);
}
