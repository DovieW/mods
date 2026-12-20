import type { BookmarkScope } from "../../../contracts/quick-bookmark";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { readPreferences } from "./preferences";
export async function tryCenteredPalette(
  api: BrowserPort,
  scope?: BookmarkScope | "chatgpt" | "history-search",
  owner?: number,
) {
  if (
    scope !== "chatgpt" &&
    scope !== "history-search" &&
    (await readPreferences()).placement !== "centered"
  )
    return false;
  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || !/^https?:/.test(tab.url) || tab.pendingUrl) return false;
  if (
    scope === "chatgpt" &&
    (tab.id !== owner ||
      tab.incognito ||
      new URL(tab.url).origin !== "https://chatgpt.com")
  )
    return false;
  const key = `mods.launcher.${tab.id}`;
  const token = crypto.randomUUID();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await api.storage.session.set({
      [key]: { token, expires: Date.now() + 3600000 },
    });
    // The renderer may stall before showLauncher can start its own timeout.
    const deadline = Date.now() + 2500;
    const injection = api.scripting.executeScript({
      target: { tabId: tab.id },
      func: showLauncher,
      args: [
        api.runtime.getURL(
          `launcher.html?token=${token}${scope ? "&scope=" + scope : ""}`,
        ),
        deadline,
      ],
    });
    const [result] = await Promise.race([
      injection,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(Error("Page unavailable"));
        }, 2500);
      }),
    ]);
    if (result?.result === "opened") return true;
    await api.storage.session.remove(key);
    return result?.result === "closed";
  } catch {
    await api.storage.session.remove(key).catch(() => {});
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function openPalette(
  api: BrowserPort,
  scope?: BookmarkScope | "history-search",
) {
  if (await tryCenteredPalette(api, scope)) return;
  await api.storage.session.set({ "mods.palette.open": scope ?? true });
  try {
    await api.action.openPopup();
  } catch (reason) {
    await api.storage.session.remove("mods.palette.open").catch(() => {});
    throw reason;
  }
}

function showLauncher(
  url: string,
  deadline: number,
): Promise<"opened" | "closed" | "failed"> {
  if (Date.now() >= deadline) return Promise.resolve("failed");
  const marker = Symbol.for("dovies-browser-mods.launcher");
  const page = globalThis as typeof globalThis & {
    [marker]?: (() => boolean) | undefined;
  };
  if (page[marker]?.()) {
    return Promise.resolve("closed");
  }
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const channel = new MessageChannel();
    const host = document.createElement("div");
    host.style.setProperty("display", "contents", "important");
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
    // Only a ChatGPT page with the native-search bridge can handle this action.
    const source = new URL(url);
    if (
      source.searchParams.get("scope") === "history-search" &&
      location.origin === "https://chatgpt.com" &&
      typeof Reflect.get(globalThis, Symbol.for("mods.history.native")) ===
        "function"
    ) {
      source.searchParams.set("scope", "chatgpt");
      url = source.href;
    }
    frame.src = url;
    frame.title = "Browser Mods command palette";

    function toggle() {
      const visible =
        host.isConnected && dialog.open && frame.getClientRects().length > 0;
      close();
      return visible;
    }
    function close() {
      clearTimeout(timeout);
      window.removeEventListener("message", connect);
      window.removeEventListener("focus", focusFrame);
      channel.port1.close();
      channel.port2.close();
      if (page[marker] === toggle) page[marker] = undefined;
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
    const timeout = setTimeout(close, Math.min(1500, deadline - Date.now()));
    page[marker] = toggle;
    window.addEventListener("message", connect);
    dialog.addEventListener("close", close, { once: true });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) close();
    });
    channel.port1.onmessage = (event) => {
      if (
        event.data === "chatgpt-search" &&
        new URL(url).searchParams.get("scope") === "chatgpt" &&
        location.origin === "https://chatgpt.com"
      ) {
        close();
        const action: unknown = Reflect.get(
          globalThis,
          Symbol.for("mods.history.native"),
        );
        if (typeof action === "function") (action as () => void)();
        return;
      }
      if (event.data === "close") close();
      if (event.data !== "connected" || dialog.open) return;
      try {
        if (Date.now() >= deadline) {
          close();
          return;
        }
        dialog.showModal();
        if (!frame.getClientRects().length) {
          close();
          return;
        }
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
