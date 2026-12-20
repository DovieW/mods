import {
  isBookmarkScope,
  type BookmarkScope,
} from "../../../contracts/quick-bookmark";
import { createRoot } from "react-dom/client";
import { workspaceBrowser } from "../adapters/browser";
import { readPopupWidth, watchPreferences } from "../adapters/preferences";
import { ToolbarPopup } from "./toolbar-popup";

export function observePopupWidth() {
  let revision = 0;
  const refresh = () => {
    const requested = ++revision;
    void readPopupWidth()
      .then((width) => {
        if (requested === revision)
          document.body.style.setProperty("--popup-width", `${width}px`);
      })
      .catch(() => {});
  };
  const unwatch = watchPreferences(refresh, "popupWidth");
  refresh();
  window.addEventListener(
    "pagehide",
    () => {
      ++revision;
      unwatch();
    },
    { once: true },
  );
}

export function mountPopup(
  palette: boolean | BookmarkScope | "history-search",
) {
  if (palette) {
    void import("./app").then(({ mountWorkspace }) => {
      mountWorkspace({
        mode: "popup",
        initialScope:
          isBookmarkScope(palette) || palette === "history-search"
            ? palette
            : "",
      });
    });
    return;
  }
  const container = document.getElementById("app");
  if (!container) throw Error("Missing app container");
  document.body.classList.add("popup");
  const root = createRoot(container);
  const unmount = () => {
    root.unmount();
  };
  const controller = new AbortController();
  const disposed = () => controller.signal.aborted;
  const pageHidden = () => {
    controller.abort();
    unmount();
  };
  const port = workspaceBrowser();
  let opening = false;
  const showPalette = (scope?: BookmarkScope) => {
    if (opening) return;
    opening = true;
    void (async () => {
      if (await port.tryCenteredPalette(scope).catch(() => false)) {
        window.close();
        return;
      }
      if (disposed()) return;
      const { mountWorkspace } = await import("./app");
      if (disposed()) return;
      controller.abort();
      window.removeEventListener("pagehide", pageHidden);
      unmount();
      document.body.classList.remove("popup");
      const dispose = mountWorkspace({
        mode: "popup",
        initialScope: scope ?? "",
        backToToolbar: () => {
          dispose();
          document.body.classList.remove("toolbar-palette");
          mountPopup(false);
        },
      });
    })().catch(() => {
      opening = false;
    });
  };
  root.render(<ToolbarPopup port={port} showPalette={showPalette} />);
  window.addEventListener("pagehide", pageHidden, { once: true });
}
