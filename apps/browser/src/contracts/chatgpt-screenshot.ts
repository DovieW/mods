export const CHATGPT_ORIGIN = "https://chatgpt.com";
export const CHATGPT_ORIGINS = [CHATGPT_ORIGIN + "/*"];
export const chatgptActivityProbeKey = "browser-mods-chatgpt-activity";
export const CHATGPT_ATTACHMENT_COMMAND = "copy-screenshot-to-chatgpt";
export const chatgptDefaults = {
  chatgptCopyClipboard: true,
  chatgptActivitySeconds: 60,
};
export type ChatgptScreenshotSettings = typeof chatgptDefaults;
export const chatgptActivityLimits = { min: 1, max: 3600 };

export function chatgptActivitySeconds(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= chatgptActivityLimits.min &&
    value <= chatgptActivityLimits.max
  );
}

export function conversationId(address: string) {
  const url = URL.parse(address);
  if (url?.origin !== CHATGPT_ORIGIN) return;
  return /^(?:\/g\/[a-z0-9_-]+)?\/c\/([a-z0-9_-]{1,128})\/?$/i.exec(
    url.pathname,
  )?.[1];
}
