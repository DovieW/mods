import * as z from "zod/mini";
import type { BrowserPort } from "../../../platform/chrome/browser";
import {
  youtubeAccess,
  type YouTubeBookmarkRequest,
  type YouTubeLibrary,
} from "../../../contracts/youtube-bookmark";
import { youtubeVideoId } from "../domain/youtube";

const apiRoot = "https://www.googleapis.com/youtube/v3/";
const id = z.string().check(z.regex(/^[\w-]{1,128}$/));
const title = z.string().check(z.minLength(1), z.maxLength(500));
const channel = z.object({ id, snippet: z.object({ title }) });
const playlist = z.object({
  id,
  snippet: z.object({ title, channelId: id }),
});
const pageToken = z.optional(z.string().check(z.maxLength(1024)));
const channelsResponse = z.object({ items: z.optional(z.array(channel)) });
const playlistsResponse = z.object({
  items: z.optional(z.array(playlist)),
  nextPageToken: pageToken,
});
const itemsResponse = z.object({
  items: z.optional(z.array(z.object({ id }))),
  nextPageToken: pageToken,
});

function connection(api: BrowserPort, token: string) {
  return async function request(
    resource: "channels" | "playlists" | "playlistItems",
    params: Record<string, string>,
    body?: object,
  ) {
    const url = new URL(resource, apiRoot);
    url.search = new URLSearchParams(params).toString();
    const response = await fetch(url, {
      headers: {
        Authorization: "Bearer " + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(12000),
      credentials: "omit",
      redirect: "error",
    });
    if (response.status === 401) {
      await api.identity.removeCachedAuthToken({ token }).catch(() => {});
      throw Error("Reconnect to YouTube to continue.");
    }
    if (!response.ok)
      throw Error(
        body
          ? "YouTube didn’t confirm the save. Add again to check whether the video is already there."
          : "YouTube couldn’t read this channel or playlist.",
      );
    return response.json() as Promise<unknown>;
  };
}

type Request = ReturnType<typeof connection>;

async function currentChannels(request: Request) {
  const data = channelsResponse.parse(
    await request("channels", {
      part: "snippet",
      mine: "true",
      maxResults: "50",
      fields: "items(id,snippet/title)",
    }),
  );
  return (data.items ?? []).map((entry) => ({
    id: entry.id,
    title: entry.snippet.title,
  }));
}

async function library(request: Request): Promise<YouTubeLibrary> {
  const channels = await currentChannels(request);
  if (!channels.length)
    throw Error("YouTube didn’t return a channel for this account.");
  const allowed = new Set(channels.map(({ id }) => id));
  const playlists = new Map<string, YouTubeLibrary["playlists"][number]>();
  let next = "";
  for (let page = 0; page < 40; page++) {
    const data = playlistsResponse.parse(
      await request("playlists", {
        part: "snippet",
        mine: "true",
        maxResults: "50",
        fields: "items(id,snippet(title,channelId)),nextPageToken",
        ...(next ? { pageToken: next } : {}),
      }),
    );
    for (const item of data.items ?? []) {
      if (allowed.has(item.snippet.channelId))
        playlists.set(item.id, {
          id: item.id,
          title: item.snippet.title,
          channel: item.snippet.channelId,
        });
    }
    if (!data.nextPageToken)
      return { channels, playlists: [...playlists.values()] };
    if (data.nextPageToken === next) break;
    next = data.nextPageToken;
  }
  throw Error("YouTube returned too many playlist pages. Try again later.");
}

async function hasVideo(request: Request, playlistId: string, videoId: string) {
  let next = "";
  for (let page = 0; page < 40; page++) {
    const data = itemsResponse.parse(
      await request("playlistItems", {
        part: "id",
        playlistId,
        videoId,
        maxResults: "50",
        fields: "items(id),nextPageToken",
        ...(next ? { pageToken: next } : {}),
      }),
    );
    if (data.items?.length) return true;
    if (!data.nextPageToken) return false;
    if (data.nextPageToken === next) break;
    next = data.nextPageToken;
  }
  throw Error("Couldn’t check this playlist for duplicates.");
}

export async function performYouTubeBookmark(
  api: BrowserPort,
  command: YouTubeBookmarkRequest,
  windowId: number,
) {
  const oauth = api.runtime.getManifest().oauth2;
  if (!oauth?.client_id)
    throw Error("This build needs a YouTube OAuth client.");
  const videoId = youtubeVideoId(command.source.url);
  if (!videoId) throw Error("Open a YouTube video to choose a playlist.");
  const validSource = async () => {
    const tab = await api.tabs.get(command.source.id);
    if (
      tab.incognito ||
      tab.pendingUrl ||
      !tab.active ||
      tab.windowId !== windowId ||
      tab.url !== command.source.url
    )
      throw Error(
        "The YouTube tab changed. Reopen Quick Bookmark on the video.",
      );
  };
  await validSource();
  if (!(await api.permissions.contains(youtubeAccess)))
    return { connect: true } as const;
  const result = await api.identity
    .getAuthToken({
      interactive: command.action === "connect",
      scopes: ["https://www.googleapis.com/auth/youtube.force-ssl"],
    })
    .catch(() => undefined);
  if (!result?.token) return { connect: true } as const;

  const request = connection(api, result.token);
  if (command.action !== "add") return { library: await library(request) };
  const channels = await currentChannels(request);
  if (!channels.some(({ id }) => id === command.channel))
    throw Error("The YouTube channel changed. Reopen the playlist picker.");
  const destination = playlistsResponse
    .parse(
      await request("playlists", {
        part: "snippet",
        id: command.playlist,
        fields: "items(id,snippet(title,channelId))",
      }),
    )
    .items?.find((item) => item.id === command.playlist);
  if (destination?.snippet.channelId !== command.channel)
    throw Error(
      "That playlist is no longer available in the selected channel.",
    );
  if (await hasVideo(request, command.playlist, videoId))
    return { status: "existing" } as const;

  // Read membership again on the next user attempt if the insert's response is lost.
  await validSource();
  await request(
    "playlistItems",
    { part: "snippet" },
    {
      snippet: {
        playlistId: command.playlist,
        resourceId: { kind: "youtube#video", videoId },
      },
    },
  );
  return { status: "added" } as const;
}
