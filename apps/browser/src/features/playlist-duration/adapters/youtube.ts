import * as z from "zod/mini";
import { youtubeAccess } from "../../../contracts/youtube-bookmark";
import {
  youtubeDurationSeconds,
  type PlaylistDuration,
} from "../domain/playlist";

const readScope = "https://www.googleapis.com/auth/youtube.readonly";
const identifier = z.string().check(z.regex(/^[\w-]{1,128}$/));
const playlistPage = z.object({
  nextPageToken: z.optional(z.string().check(z.maxLength(1024))),
  items: z
    .array(
      z.object({
        contentDetails: z.optional(
          z.object({ videoId: z.optional(identifier) }),
        ),
      }),
    )
    .check(z.maxLength(50)),
});
const videosPage = z.object({
  items: z
    .array(
      z.object({
        id: identifier,
        contentDetails: z.object({
          duration: z.string().check(z.maxLength(64)),
        }),
        snippet: z.optional(
          z.object({ liveBroadcastContent: z.optional(z.string()) }),
        ),
      }),
    )
    .check(z.maxLength(50)),
});

export function canConnectPlaylist(list: string) {
  return (
    !chrome.extension.inIncognitoContext &&
    Boolean(chrome.runtime.getManifest().oauth2?.client_id) &&
    list !== "WL" &&
    list !== "LL" &&
    !list.startsWith("RD")
  );
}

async function token(interactive: boolean) {
  return (
    await chrome.identity.getAuthToken({ interactive, scopes: [readScope] })
  ).token;
}

export async function connectPlaylist() {
  if (!(await chrome.permissions.request(youtubeAccess)))
    throw Error("Allow YouTube access to connect your account.");
  if (!(await token(true).catch(() => undefined)))
    throw Error("Couldn’t connect YouTube. Sign into Chrome and try again.");
}

export async function readYoutubeTotal(
  list: string,
  cancel: AbortSignal,
): Promise<PlaylistDuration | null> {
  if (
    !canConnectPlaylist(list) ||
    !(await chrome.permissions.contains(youtubeAccess))
  )
    return null;
  const acquired = await token(false).catch(() => undefined);
  if (!acquired) return null;
  const access = acquired;
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(20_000)]);

  async function request(
    resource: "playlistItems" | "videos",
    params: Record<string, string>,
  ) {
    const url = new URL(resource, "https://www.googleapis.com/youtube/v3/");
    url.search = new URLSearchParams(params).toString();
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + access },
      credentials: "omit",
      redirect: "error",
      signal,
    });
    if (response.status === 401)
      await chrome.identity
        .removeCachedAuthToken({ token: access })
        .catch(() => {});
    if (!response.ok) throw Error("YouTube couldn’t read this playlist.");
    return response.json() as Promise<unknown>;
  }

  const entries: (string | undefined)[] = [];
  const seen = new Set<string>();
  let page: string | undefined;
  do {
    if (page) seen.add(page);
    const data = playlistPage.parse(
      await request("playlistItems", {
        part: "contentDetails",
        fields: "items(contentDetails/videoId),nextPageToken",
        playlistId: list,
        maxResults: "50",
        ...(page ? { pageToken: page } : {}),
      }),
    );
    entries.push(...data.items.map((item) => item.contentDetails?.videoId));
    page = data.nextPageToken;
  } while (page && !seen.has(page) && seen.size < 100);
  if (!entries.length) return null;

  const ids = [
    ...new Set(entries.filter((id): id is string => id !== undefined)),
  ];
  const durations = new Map<string, number>();
  for (let offset = 0; offset < ids.length; offset += 50) {
    const data = videosPage.parse(
      await request("videos", {
        part: "contentDetails,snippet",
        id: ids.slice(offset, offset + 50).join(","),
        fields:
          "items(id,contentDetails/duration,snippet/liveBroadcastContent)",
      }),
    );
    for (const item of data.items) {
      if (
        item.snippet?.liveBroadcastContent &&
        item.snippet.liveBroadcastContent !== "none"
      )
        continue;
      const duration = youtubeDurationSeconds(item.contentDetails.duration);
      if (duration) durations.set(item.id, duration);
    }
  }
  let seconds = 0;
  let counted = 0;
  for (const id of entries) {
    const duration = id && durations.get(id);
    if (!duration) continue;
    seconds += duration;
    counted++;
  }
  return {
    seconds,
    entries: entries.length,
    counted,
    more: !!page,
    complete: !page && counted === entries.length,
  };
}
