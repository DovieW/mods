import {
  youtubeAccess,
  type YouTubeBookmarkRequest,
  type YouTubeLibrary,
} from "../../../contracts/youtube-bookmark";

type Reply =
  | { library: YouTubeLibrary }
  | { status: "existing" | "added" }
  | { connect: true }
  | { error: string };

export function youtubeConfigured() {
  return !!chrome.runtime.getManifest().oauth2?.client_id;
}

export async function requestYouTubeBookmark(request: YouTubeBookmarkRequest) {
  if (
    request.action === "connect" &&
    !(await chrome.permissions.request(youtubeAccess))
  )
    throw Error("Allow YouTube access to choose a playlist.");
  const reply = await chrome.runtime.sendMessage<unknown, Reply | undefined>({
    target: "background",
    type: "youtube-bookmark",
    request,
  });
  if (!reply)
    throw Error("Close and reopen Quick Bookmark on the YouTube video.");
  if ("error" in reply) throw Error(reply.error);
  return reply;
}
