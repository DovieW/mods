import { optionalContextMenu } from "../../../platform/chrome/optional-context-menu";
import { videoAddress } from "../domain/video";

export const videoMenu = optionalContextMenu(
  "mods.videoMenu.v1",
  {
    id: "mods-save-video",
    title: "Save video…",
    contexts: ["page", "video", "link"],
    documentUrlPatterns: ["http://*/*", "https://*/*"],
  },
  ["downloads"],
);

const handoffPrefix = "mods.videoSave.";

export function registerVideoSave() {
  videoMenu.register(async ({ srcUrl, linkUrl }, source) => {
    if (
      source?.id === undefined ||
      !source.active ||
      source.incognito ||
      !source.url ||
      source.pendingUrl
    )
      return;
    const live = await chrome.tabs.get(source.id);
    if (
      !live.active ||
      live.url !== source.url ||
      live.windowId !== source.windowId ||
      live.pendingUrl ||
      live.incognito
    )
      return;
    const [reading] = await chrome.scripting
      .executeScript({
        target: { tabId: source.id },
        func: () => {
          const media = [...document.querySelectorAll("video")].slice(0, 20);
          if (media.some((video) => video.mediaKeys !== null))
            return { protected: true };
          const entries = performance.getEntriesByType("resource").slice(-200);
          return {
            urls: [
              ...media.flatMap((video) => [
                video.currentSrc,
                video.src,
                ...[...video.querySelectorAll("source")]
                  .slice(0, 8)
                  .map(({ src }) => src),
              ]),
              ...entries
                .filter(({ name }) => /\.(?:m3u8|mpd)(?:[?#]|$)/i.test(name))
                .map(({ name }) => name),
            ],
          };
        },
      })
      .catch(() => []);
    const result = reading?.result;
    const protectedMedia = result?.protected === true;
    const urls = protectedMedia
      ? []
      : [
          ...new Set(
            [srcUrl, linkUrl, ...(result?.urls ?? [])].flatMap((value) => {
              const target = value ? videoAddress(value) : undefined;
              return target ? [target.url.href] : [];
            }),
          ),
        ].slice(0, 24);
    const next = await chrome.tabs.get(source.id);
    if (
      !next.active ||
      next.url !== live.url ||
      next.pendingUrl ||
      next.windowId !== live.windowId
    )
      return;
    const token = crypto.randomUUID();
    const key = handoffPrefix + token;
    await chrome.storage.session.set({
      [key]: { urls, protectedMedia, at: Date.now() },
    });
    try {
      await chrome.tabs.create({
        url: chrome.runtime.getURL("video-save.html#" + token),
        windowId: live.windowId,
      });
    } catch (error) {
      await chrome.storage.session.remove(key);
      throw error;
    }
  });
}

export async function readVideoHandoff(token: string) {
  if (!/^[\w-]{36}$/.test(token)) return;
  const key = handoffPrefix + token;
  const data: unknown = (await chrome.storage.session.get(key))[key];
  await chrome.storage.session.remove(key);
  if (
    !data ||
    typeof data !== "object" ||
    !("at" in data) ||
    typeof data.at !== "number" ||
    Date.now() - data.at > 60000 ||
    !("urls" in data) ||
    !Array.isArray(data.urls)
  )
    return;
  return {
    urls: (data.urls as unknown[]).flatMap((url) =>
      typeof url === "string" && videoAddress(url) ? [url] : [],
    ),
    protectedMedia: "protectedMedia" in data && data.protectedMedia === true,
  };
}
