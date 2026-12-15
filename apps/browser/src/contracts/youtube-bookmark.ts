import * as z from "zod/mini";

const identifier = z.string().check(z.regex(/^[\w-]{1,128}$/));
const source = z.object({
  id: z.int().check(z.minimum(0)),
  url: z.string().check(z.maxLength(16000)),
});

export const youtubeBookmarkRequest = z.union([
  z.object({ action: z.literal(["list", "connect"]), source }),
  z.object({
    action: z.literal("add"),
    source,
    channel: identifier,
    playlist: identifier,
  }),
]);
export type YouTubeBookmarkRequest = z.infer<typeof youtubeBookmarkRequest>;
export type YouTubePlaylist = { id: string; channel: string; title: string };
export type YouTubeLibrary = {
  channels: { id: string; title: string }[];
  playlists: YouTubePlaylist[];
};

export const youtubeAccess: chrome.permissions.Permissions = {
  permissions: ["identity"],
  origins: ["https://www.googleapis.com/*"],
};
