import type { BookmarkScope } from "../../../contracts/quick-bookmark";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { readPreferences } from "./preferences";
export async function tryCenteredPalette(
  api: BrowserPort,
  scope?: BookmarkScope,
) {
  if ((await readPreferences()).placement !== "centered") return false;
  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || !/^https?:/.test(tab.url) || tab.pendingUrl) return false;
  const key = `mods.launcher.${tab.id}`;
  const token = crypto.randomUUID();
  try {
    await api.storage.session.set({
      [key]: { token, expires: Date.now() + 3600000 },
    });
    const [result] = await api.scripting.executeScript({
      target: { tabId: tab.id },
      func: showLauncher,
      args: [
        api.runtime.getURL(
          `launcher.html?token=${token}${scope ? "&scope=" + scope : ""}`,
        ),
      ],
    });
    if (result?.result === "opened") return true;
    await api.storage.session.remove(key);
    return result?.result === "closed";
  } catch {
    await api.storage.session.remove(key).catch(() => {});
    return false;
  }
}

export async function openPalette(api: BrowserPort, scope?: BookmarkScope) {
  if (await tryCenteredPalette(api, scope)) return;
  await api.storage.session.set({ "mods.palette.open": scope ?? true });
  try {
    await api.action.openPopup();
  } catch (reason) {
    await api.storage.session.remove("mods.palette.open").catch(() => {});
    throw reason;
  }
}

function showLauncher(url: string): Promise<"opened" | "closed" | "failed"> {
  const marker = Symbol.for("dovies-browser-mods.launcher");
  const page = globalThis as typeof globalThis & {
    [marker]?: (() => void) | undefined;
  };
  if (page[marker]) {
    page[marker]();
    return Promise.resolve("closed");
  }
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const channel = new MessageChannel();
    const host = document.createElement("div");
    host.id = "browser-mods-launcher";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = new CSSStyleSheet();
    style.replaceSync(`
      dialog {
        padding: 0;
        border: 1px solid #30363d;
        border-radius: 12px;
        background: #0d1117;
        color: #e6edf3;
        width: min(640px, 94vw);
        height: min(460px, 85dvh);
        box-shadow: 0 20px 80px #0009;
        overflow: hidden;
        overscroll-behavior: contain;
      }
      dialog::backdrop {
        background: #05080c80;
        overflow: hidden;
        overscroll-behavior: contain;
      }
      iframe { display: block; border: 0; width: 100%; height: 100%; }
    `);
    shadow.adoptedStyleSheets = [style];
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Browser Mods command palette");
    const frame = document.createElement("iframe");
    frame.src = url;
    frame.title = "Browser Mods command palette";

    function close() {
      clearTimeout(timeout);
      window.removeEventListener("message", connect);
      window.removeEventListener("focus", focusFrame);
      channel.port1.close();
      channel.port2.close();
      if (page[marker] === close) page[marker] = undefined;
      const wasOpen = dialog.open;
      if (wasOpen) dialog.close();
      host.remove();
      if (wasOpen && previous instanceof HTMLElement) previous.focus();
      resolve("failed");
    }
    function focusFrame() {
      if (!dialog.open) return;
      if (shadow.activeElement !== frame) frame.focus({ preventScroll: true });
      channel.port1.postMessage("focus");
    }
    function connect(event: MessageEvent) {
      if (
        event.source !== frame.contentWindow ||
        event.origin !== extensionOrigin ||
        event.data !== "mods.launcher.ready"
      )
        return;
      window.removeEventListener("message", connect);
      frame.contentWindow?.postMessage(
        "mods.launcher.connect",
        extensionOrigin,
        [channel.port2],
      );
    }
    const extensionOrigin = `chrome-extension://${new URL(url).host}`;
    const timeout = setTimeout(close, 1500);
    page[marker] = close;
    window.addEventListener("message", connect);
    dialog.addEventListener("close", close, { once: true });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) close();
    });
    channel.port1.onmessage = (event) => {
      if (event.data === "close") close();
      if (event.data !== "connected" || dialog.open) return;
      try {
        dialog.showModal();
        window.addEventListener("focus", focusFrame);
        // Chromium may return focus to the page only after the toolbar closes.
        // Let the dialog take its place in the top layer before focusing the frame.
        requestAnimationFrame(focusFrame);
        clearTimeout(timeout);
        resolve("opened");
      } catch {
        close();
      }
    };
    dialog.append(frame);
    shadow.append(dialog);
    document.documentElement.append(host);
  });
}
