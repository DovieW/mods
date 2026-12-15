import {
  chatgptActivityProbeKey,
  conversationId,
} from "../../../contracts/chatgpt-screenshot";
import {
  MAX_SCREENSHOT_MESSAGE,
  PNG_DATA_PREFIX,
} from "../../../contracts/clipboard";
import { scopeKey } from "./access";

const installKey = Symbol.for("browser-mods-chatgpt-screenshot");
const probeKey = Symbol.for(chatgptActivityProbeKey);
const page = window as Window & {
  [installKey]?: (() => void) | undefined;
  [probeKey]?:
    ((conversation: string) => number | "no_composer" | null) | undefined;
};
const composerSelector =
  "[data-composer-input] [contenteditable=true], #prompt-textarea[contenteditable=true]";
const attachmentSelector = "[data-composer-attachments]";
const markerSelector = "[data-above-composer-conversation-id]";
const stableNameAttributes = ["alt", "title", "aria-label", "data-filename"];
const localDraftMarker =
  /^chatgpt:local-chatgpt:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const unsettled =
  '[aria-busy="true"], [role="progressbar"], [data-state="uploading"], [data-state="error"]';

function composer(id: string) {
  if (conversationId(location.href) !== id) return;
  const editors = document.querySelectorAll<HTMLElement>(composerSelector);
  if (editors.length !== 1) return;
  const editor = editors[0];
  const form = editor?.closest("form");
  const renderedId = form
    ?.querySelector(markerSelector)
    ?.getAttribute("data-above-composer-conversation-id");
  if (!editor || !form) return;
  if (!renderedId || renderedId === id || renderedId === `chatgpt:${id}`)
    return { editor, form, localId: undefined };
  // ChatGPT can give the active draft a local ID on an existing conversation.
  if (
    form.hasAttribute("data-chatgpt-composer") &&
    localDraftMarker.test(renderedId)
  )
    return { editor, form, localId: renderedId };
}

type Composer = NonNullable<ReturnType<typeof composer>>;
type BrowserActivity = { conversation: string; at: number; draft: Composer };

function sameDraft(current: Composer, previous: Composer | undefined) {
  if (!current.localId && !previous?.localId) return true;
  return (
    current.localId === previous?.localId && current.form === previous?.form
  );
}

function attach(
  id: string,
  dataUrl: string,
  signal: AbortSignal,
  activityFor: (id: string, draft: Composer) => BrowserActivity | undefined,
) {
  const initial = composer(id);
  if (initial?.localId && !activityFor(id, initial)) return false;
  if (
    !initial ||
    signal.aborted ||
    document.querySelector('[role="dialog"][aria-modal="true"]')
  )
    return false;
  const [mime, base64] = dataUrl.split(",", 2);
  if (mime !== "data:image/png;base64" || !base64) return false;
  const name = `browser-mods-${crypto.randomUUID()}.png`;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let offset = 0; offset < binary.length; offset++)
    bytes[offset] = binary.charCodeAt(offset);
  const file = new File([bytes], name, { type: "image/png" });
  const transfer = new DataTransfer();
  transfer.items.add(file);
  const { form, editor, localId } = initial;
  const previousPreviews = new Set(
    [
      ...form.querySelectorAll<HTMLImageElement>(`${attachmentSelector} img`),
    ].map((img) => img.src),
  );
  return new Promise<boolean>((resolve) => {
    const observer = new MutationObserver(check);
    const checkedPreviews = new Map<string, Promise<boolean>>();
    const observe = new AbortController();
    let done = false;
    const finish = (success: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      observer.disconnect();
      observe.abort();
      signal.removeEventListener("abort", abort);
      resolve(success);
    };
    const abort = () => {
      finish(false);
    };
    function ready(node: Element, tray: Element) {
      let card = node;
      while (card.parentElement && card.parentElement !== tray)
        card = card.parentElement;
      return !node.closest(unsettled) && !card.querySelector(unsettled);
    }
    function check() {
      const current = composer(id);
      if (
        !current ||
        current.form !== form ||
        (localId && current.localId && current.localId !== localId) ||
        signal.aborted
      ) {
        finish(false);
        return;
      }
      const attachments = form.querySelector(attachmentSelector);
      if (!attachments) return;
      const candidates = attachments.querySelectorAll(
        "[alt], [aria-label], [title], [data-filename]",
      );
      for (const node of candidates) {
        if (
          stableNameAttributes.some((attribute) =>
            node.getAttribute(attribute)?.includes(name),
          ) &&
          ready(node, attachments)
        ) {
          finish(true);
          return;
        }
      }
      const nameNode = [...attachments.querySelectorAll("span")].find(
        (node) => node.textContent === name,
      );
      if (nameNode && ready(nameNode, attachments)) {
        finish(true);
        return;
      }
      for (const img of attachments.querySelectorAll("img")) {
        const src = img.src;
        if (
          previousPreviews.has(src) ||
          !img.complete ||
          !img.naturalWidth ||
          !ready(img, attachments)
        )
          continue;
        if (src === dataUrl) {
          finish(true);
          return;
        }
        if (!src.startsWith("blob:" + location.origin + "/")) continue;
        if (!checkedPreviews.has(src)) {
          checkedPreviews.set(
            src,
            fetch(src, { signal: observe.signal })
              .then(async (response) => {
                const blob = await response.blob();
                if (blob.size !== bytes.length) return false;
                const preview = new Uint8Array(await blob.arrayBuffer());
                return bytes.every((byte, offset) => preview[offset] === byte);
              })
              .catch(() => false),
          );
        }
        void checkedPreviews.get(src)?.then((matches) => {
          const live = composer(id);
          if (
            matches &&
            live?.form === form &&
            (!localId || !live.localId || live.localId === localId) &&
            img.src === src &&
            form.querySelector(attachmentSelector) === attachments &&
            attachments.contains(img) &&
            ready(img, attachments)
          )
            finish(true);
        });
      }
    }
    const timer = setTimeout(abort, 6500);
    signal.addEventListener("abort", abort, { once: true });
    form.addEventListener("load", check, {
      capture: true,
      signal: observe.signal,
    });
    observer.observe(form, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    check();
  });
}

export function startChatgptScreenshotContent() {
  try {
    page[installKey]?.();
  } catch {
    // An older content script may still hold invalidated Chrome API bindings.
  }
  let controller: AbortController | undefined;
  let disposed = false;
  let inFlight = false;
  let lastSent = 0;
  let sentChat = "";
  let pending: BrowserActivity | undefined;
  let lastObserved: typeof pending;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function activityFor(conversation: string, draft: Composer) {
    return [pending, lastObserved].find(
      (entry) =>
        entry?.conversation === conversation && sameDraft(draft, entry.draft),
    );
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    const entry = pending;
    pending = undefined;
    if (disposed || !entry) return;
    const current = composer(entry.conversation);
    if (!current || !sameDraft(current, entry.draft)) return;
    lastObserved = entry;
    lastSent = Date.now();
    sentChat = entry.conversation;
    void chrome.runtime
      .sendMessage({
        type: "mods.chatgpt.activity",
        conversation: entry.conversation,
        at: entry.at,
      })
      .catch(() => {});
  }
  function track(event: Event) {
    if (
      !event.isTrusted ||
      document.visibilityState !== "visible" ||
      !document.hasFocus()
    )
      return;
    if (
      event instanceof KeyboardEvent &&
      (event.altKey || event.ctrlKey || event.metaKey || event.key.length === 0)
    )
      return;
    const conversation = conversationId(location.href);
    if (!conversation) return;
    const link =
      event.target instanceof Element
        ? event.target.closest("a[href]")
        : undefined;
    if (
      link instanceof HTMLAnchorElement &&
      conversationId(link.href) !== conversation
    )
      return;
    const draft = composer(conversation);
    if (!draft) return;
    pending = { conversation, at: Date.now(), draft };
    const elapsed = pending.at - lastSent;
    if (sentChat !== conversation || elapsed >= 4000) flush();
    else timer ??= setTimeout(flush, 4000 - elapsed);
  }
  const message: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (
    raw: unknown,
    sender,
    respond,
  ) => {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      raw.type !== "mods.chatgpt.attach" ||
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      sender.url !== chrome.runtime.getURL("background.js") ||
      !("conversation" in raw) ||
      typeof raw.conversation !== "string" ||
      !("dataUrl" in raw) ||
      typeof raw.dataUrl !== "string" ||
      !raw.dataUrl.startsWith(PNG_DATA_PREFIX) ||
      raw.dataUrl.length > MAX_SCREENSHOT_MESSAGE ||
      !("expiresAt" in raw) ||
      typeof raw.expiresAt !== "number" ||
      !Number.isSafeInteger(raw.expiresAt) ||
      raw.expiresAt < Date.now() ||
      inFlight ||
      disposed
    )
      return false;
    inFlight = true;
    controller = new AbortController();
    const signal = controller.signal;
    const { conversation, dataUrl } = raw;
    void Promise.resolve()
      .then(() => attach(conversation, dataUrl, signal, activityFor))
      .then(
        (ok) => {
          respond(ok);
        },
        () => {
          respond(false);
        },
      )
      .finally(() => {
        inFlight = false;
        controller = undefined;
      });
    return true;
  };
  const events = ["pointerdown", "click", "keydown", "wheel", "input"] as const;
  function scopeChanged(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (
      area === "local" &&
      scopeKey in changes &&
      changes[scopeKey].newValue !== true
    )
      dispose();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    controller?.abort();
    for (const event of events)
      document.removeEventListener(event, track, true);
    document.removeEventListener("visibilitychange", flush);
    window.removeEventListener("blur", flush);
    page[installKey] = undefined;
    page[probeKey] = undefined;
    try {
      chrome.runtime.onMessage.removeListener(message);
      chrome.storage.onChanged.removeListener(scopeChanged);
    } catch {
      // Chrome can invalidate the old extension context during an update.
    }
  }
  page[installKey] = dispose;
  chrome.storage.onChanged.addListener(scopeChanged);
  void chrome.storage.local
    .get(scopeKey)
    .then((stored) => {
      if (disposed) return;
      if (stored[scopeKey] !== true) {
        dispose();
        return;
      }
      page[probeKey] = (conversation) => {
        const draft = composer(conversation);
        return draft
          ? (activityFor(conversation, draft)?.at ?? null)
          : "no_composer";
      };
      for (const event of events)
        document.addEventListener(event, track, {
          capture: true,
          passive: true,
        });
      document.addEventListener("visibilitychange", flush);
      window.addEventListener("blur", flush);
      chrome.runtime.onMessage.addListener(message);
    })
    .catch(dispose);
}
