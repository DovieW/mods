import type { BrowserPort } from "./browser";

export function createOffscreenClient(
  chrome: Pick<BrowserPort, "runtime" | "offscreen">,
) {
  let opening: Promise<void> | undefined;
  const url = chrome.runtime.getURL("offscreen.html");
  async function exists() {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [url],
    });
    return contexts.length > 0;
  }
  async function open() {
    if (!opening) {
      opening = (async () => {
        if (await exists()) return;
        await chrome.offscreen.createDocument({
          url: "offscreen.html",
          reasons: [
            "CLIPBOARD",
            "BLOBS",
            "IFRAME_SCRIPTING",
            "USER_MEDIA",
            "DISPLAY_MEDIA",
          ],
          justification:
            "Copy text and screenshots, create local export files, and record selected Meeting visuals and transcribe explicitly selected audio.",
        });
      })().finally(() => {
        opening = undefined;
      });
    }
    await opening;
  }
  return {
    exists,
    async send(
      type: string,
      payload: Record<string, unknown> = {},
      create = true,
    ) {
      if (create) await open();
      else if (!(await exists())) return undefined;
      const response: unknown = await chrome.runtime.sendMessage({
        target: "offscreen",
        type,
        ...payload,
      });
      return response;
    },
  };
}
export type OffscreenClient = ReturnType<typeof createOffscreenClient>;
