import {
  toolbarPopupPort,
  toolbarPopupClosed,
} from "../../contracts/toolbar-popup";
import { commandErrorCode } from "../../core/actions/errors";
import type { BrowserPort } from "./browser";
import type { listenerScope } from "./listeners";

const errorKey = "lastError";
const visibleFor = 10_000;

export function createCommandFeedback(chrome: BrowserPort) {
  const open = new Map<
    chrome.runtime.Port,
    {
      documentId: string | undefined;
      disconnect: () => void;
    }
  >();
  const popupUrl = chrome.runtime.getURL("popup.html");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  let disposed = false;

  function enqueue(task: () => Promise<void>) {
    const result = queue.then(() => {
      if (!disposed) return task();
    });
    queue = result.catch(() => {});
    return result;
  }

  async function clearStored() {
    if (disposed) return;
    clearTimeout(timer);
    timer = undefined;
    await chrome.storage.session.remove(errorKey);
    await chrome.action.setBadgeText({ text: "" });
  }

  async function schedule(closingDocumentId?: string) {
    clearTimeout(timer);
    timer = undefined;
    const error: unknown = (await chrome.storage.session.get(errorKey))[
      errorKey
    ];
    if (disposed || !error) return;
    const time =
      typeof error === "object" &&
      "at" in error &&
      typeof error.at === "number" &&
      Number.isFinite(error.at)
        ? error.at
        : 0;
    const now = Date.now();
    const delay = time > now ? 0 : time + visibleFor - now;
    if (delay > 0) {
      timer = setTimeout(() => {
        void enqueue(schedule).catch(() => {});
      }, delay);
      return;
    }

    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["POPUP"],
      documentUrls: [popupUrl],
    });
    if (
      [...open.values()].some(
        ({ documentId }) =>
          !closingDocumentId || documentId !== closingDocumentId,
      ) ||
      contexts.some(
        (context) =>
          !closingDocumentId || context.documentId !== closingDocumentId,
      )
    )
      return;
    await clearStored();
  }

  function isPopup(sender: chrome.runtime.MessageSender | undefined) {
    return sender?.id === chrome.runtime.id && sender.url === popupUrl;
  }

  function register(scope: ReturnType<typeof listenerScope>) {
    scope.listen(chrome.runtime.onConnect, (port) => {
      if (port.name !== toolbarPopupPort || !isPopup(port.sender)) return;
      const disconnect = () => {
        port.onDisconnect.removeListener(disconnect);
        open.delete(port);
        void enqueue(schedule).catch(() => {});
      };
      open.set(port, { documentId: port.sender?.documentId, disconnect });
      port.onDisconnect.addListener(disconnect);
    });
    scope.listen(chrome.runtime.onMessage, (message: unknown, sender) => {
      if (
        !message ||
        typeof message !== "object" ||
        !("type" in message) ||
        message.type !== toolbarPopupClosed ||
        !isPopup(sender)
      )
        return false;
      // A popup can outlive a suspended worker. Its pagehide message also
      // checks the persisted error, even if this worker has no open port.
      void enqueue(() => schedule(sender.documentId)).catch(() => {});
      return false;
    });
    void enqueue(schedule).catch(() => {});
  }

  function report(command: string, error: unknown) {
    return enqueue(async () => {
      // Store no URLs, tab titles, or raw browser errors.
      console.error(`Simple Shortcuts: ${command} failed`);
      await chrome.storage.session.set({
        [errorKey]: { command, code: commandErrorCode(error), at: Date.now() },
      });
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#b42318" });
      await schedule();
    });
  }

  return {
    register,
    report,
    clear: () => enqueue(clearStored),
    dispose() {
      disposed = true;
      clearTimeout(timer);
      for (const [port, { disconnect }] of open)
        port.onDisconnect.removeListener(disconnect);
      open.clear();
    },
  };
}
