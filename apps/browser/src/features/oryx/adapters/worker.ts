import type { CommandHandler } from "../../../contracts/browser";
import { commandError } from "../../../core/actions/errors";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { openEditor } from "./editor";

export function editOryx(api: Pick<BrowserPort, "scripting">): CommandHandler {
  return async ({ active, window }, _granted, source) => {
    if (
      !active ||
      source?.id !== active.id ||
      source.url !== active.url ||
      source.windowId !== window.id ||
      active.pendingUrl ||
      active.incognito ||
      URL.parse(active.url)?.origin !== "https://configure.zsa.io"
    )
      throw commandError("oryx_key");
    const [frame] = await api.scripting
      .executeScript({
        target: { tabId: active.id },
        world: "MAIN",
        func: openEditor,
        args: [active.url],
      })
      .catch(() => {
        throw commandError("oryx_access");
      });
    if (frame?.result !== true)
      throw commandError(frame?.result === false ? "oryx_key" : "oryx_access");
  };
}
