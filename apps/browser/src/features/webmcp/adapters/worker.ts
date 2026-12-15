import { openModsSidebar } from "../../../platform/chrome/side-panel";
import {
  isWebmcpMuteKey,
  webmcpMutePrefix,
} from "../../../core/settings-profiles/model";
import { writeSettings } from "../../../platform/storage/settings-profiles";
import { webmcp } from "./settings";

export function registerWebmcpPanel() {
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      sender.tab?.id === undefined ||
      sender.tab.incognito ||
      !/^https?:/.test(sender.url ?? "") ||
      !message ||
      typeof message !== "object" ||
      !("type" in message)
    )
      return false;
    if (message.type === "mods.webmcp.muteSite") {
      const page = URL.parse(sender.url ?? "");
      const key = webmcpMutePrefix + (page?.hostname ?? "");
      if (!page || sender.origin !== page.origin || !isWebmcpMuteKey(key))
        return false;
      void webmcp
        .read()
        .then(async ({ enabled, allowed }) => {
          if (!enabled || !allowed) return false;
          await writeSettings("local", { [key]: true });
          return true;
        })
        .then(
          (ok) => {
            respond({ ok });
          },
          () => {
            respond({ ok: false });
          },
        );
      return true;
    }
    if (message.type !== "mods.webmcp.openPanel") return false;
    void openModsSidebar(
      chrome,
      { windowId: sender.tab.windowId },
      "webmcp",
    ).then(
      () => {
        respond({ ok: true });
      },
      () => {
        respond({ ok: false });
      },
    );
    return true;
  });
}
