import { useEffect, useState } from "react";
import type {
  YouTubeBookmarkRequest,
  YouTubeLibrary,
  YouTubePlaylist,
} from "../../../contracts/youtube-bookmark";
import {
  requestYouTubeBookmark,
  youtubeConfigured,
} from "../adapters/youtube-picker";

export function YouTubePicker({
  source,
  query,
}: {
  source: YouTubeBookmarkRequest["source"];
  query: string;
}) {
  const configured = youtubeConfigured();
  const [busy, setBusy] = useState(configured);
  const [library, setLibrary] = useState<YouTubeLibrary>();
  const [destination, setDestination] = useState<YouTubePlaylist>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!configured) return;
    let mounted = true;
    const { id, url } = source;
    void requestYouTubeBookmark({ action: "list", source: { id, url } })
      .then(
        (result) => {
          if (mounted && "library" in result) setLibrary(result.library);
        },
        () => {
          if (mounted)
            setError(
              "Couldn’t read your YouTube playlists. Try connecting again.",
            );
        },
      )
      .finally(() => {
        if (mounted) setBusy(false);
      });
    return () => {
      mounted = false;
    };
  }, [source.id, source.url, configured]);

  async function run(request: YouTubeBookmarkRequest) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const result = await requestYouTubeBookmark(request);
      if ("library" in result) {
        setLibrary(result.library);
        setDestination(undefined);
      } else if ("connect" in result) {
        setLibrary(undefined);
        setDestination(undefined);
        setStatus("Connect to YouTube to see your playlists.");
      } else {
        setStatus(
          result.status === "added"
            ? "Added the video."
            : "This video is already in that playlist.",
        );
        setDestination(undefined);
      }
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Couldn’t reach YouTube.",
      );
    } finally {
      setBusy(false);
    }
  }

  const visible = library?.playlists.filter(({ title, channel }) =>
    (
      title +
      " " +
      (library.channels.find(({ id }) => id === channel)?.title ?? "")
    )
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  const owner = (channel: string) =>
    library?.channels.find(({ id }) => id === channel)?.title;
  return (
    <section aria-label="YouTube playlists" className="action-pane">
      {!configured && (
        <p>This build needs a Google OAuth client for Browser Mods.</p>
      )}
      {configured && !library && (
        <button
          disabled={busy}
          onClick={() => void run({ action: "connect", source })}
        >
          {busy ? "Connecting…" : "Connect to YouTube"}
        </button>
      )}
      {library && (
        <>
          <p className="muted">
            YouTube channels ·{" "}
            {library.channels.map(({ title }) => title).join(", ")}
          </p>
          {destination ? (
            <div className="settings-actions">
              <button
                disabled={busy}
                onClick={() =>
                  void run({
                    action: "add",
                    source,
                    channel: destination.channel,
                    playlist: destination.id,
                  })
                }
              >
                {busy
                  ? "Checking playlist…"
                  : `Add to ${destination.title} as ${owner(destination.channel)}`}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDestination(undefined);
                  setError("");
                }}
              >
                Change playlist
              </button>
            </div>
          ) : visible?.length ? (
            <ul className="custom-list" aria-label="Matching playlists">
              {visible.slice(0, 50).map((item) => (
                <li key={item.id}>
                  <button
                    disabled={busy}
                    className="result"
                    onClick={() => {
                      setDestination(item);
                      setStatus("");
                      setError("");
                    }}
                  >
                    {item.title} · {owner(item.channel)}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>No matching playlists.</p>
          )}
          {!destination && !!visible && visible.length > 50 && (
            <p className="muted">Search to narrow the list.</p>
          )}
        </>
      )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
