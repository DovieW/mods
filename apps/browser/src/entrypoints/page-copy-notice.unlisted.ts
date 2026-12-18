import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { pageNotice } from "../ui/page-notice";
import type { PageCopyFormat } from "../contracts/page-markdown";

export default defineUnlistedScript(() => {
  const key = Symbol.for("mods.page-copy.dismiss");
  const world = globalThis as typeof globalThis & { [key]?: () => void };
  world[key]?.();
  function action(label: string, format: PageCopyFormat, success: string) {
    return {
      label,
      success,
      async run() {
        const copied: unknown = await chrome.runtime.sendMessage({
          type: "mods.page-copy",
          format,
        });
        if (copied !== true)
          throw Error("Copy the page again to refresh these formats.");
      },
    };
  }
  const dismiss = pageNotice(
    "markdown",
    "Page copied",
    "Clean Markdown copied.",
    [
      action("Copy full page", "full", "Full-page Markdown copied."),
      action("Copy plain text", "text", "Plain text copied."),
      action("Copy clean Markdown", "clean", "Clean Markdown copied."),
    ],
    () => world[key]?.(),
  );
  world[key] = () => {
    dismiss();
    Reflect.deleteProperty(world, key);
  };
});
