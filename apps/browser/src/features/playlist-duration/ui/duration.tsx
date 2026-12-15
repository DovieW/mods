import { ModIcon } from "../../../ui/mod-icon";
import { useEffect, useState } from "react";
import { readPlaylistDuration } from "../adapters/read";
import {
  canConnectPlaylist,
  connectPlaylist,
  readYoutubeTotal,
} from "../adapters/youtube";
import {
  formatDuration,
  type PlaylistDuration,
  type PlaylistTab,
} from "../domain/playlist";

export function PlaylistDurationCard({
  target,
  tabId,
  openPlaylist,
  expanded = true,
  example = false,
  showTitle = true,
}: {
  target: PlaylistTab;
  tabId: number;
  openPlaylist: (url: string) => Promise<unknown>;
  expanded?: boolean;
  example?: boolean;
  showTitle?: boolean;
}) {
  const [result, setResult] = useState<PlaylistDuration | null>(
    example
      ? { seconds: 5055, entries: 13, counted: 12, complete: false, more: true }
      : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadMore, setLoadMore] = useState(false);
  const [request, setRequest] = useState(0);
  const [apiResult, setApiResult] = useState(false);
  const [connectError, setConnectError] = useState("");
  const [connecting, setConnecting] = useState(false);
  useEffect(() => {
    if (example) return;
    let alive = true;
    const cancel = new AbortController();
    setBusy(true);
    setError("");
    async function read() {
      const api = loadMore
        ? null
        : await readYoutubeTotal(target.list, cancel.signal).catch(() => null);
      if (cancel.signal.aborted) return;
      const value =
        api ?? (await readPlaylistDuration(tabId, target, loadMore));
      return { value, fromApi: api !== null };
    }
    void read()
      .then((reading) => {
        if (!reading) return;
        if (!alive) return;
        setResult(reading.value);
        setApiResult(reading.fromApi);
        if (!reading.value?.entries)
          setError("YouTube hasn’t loaded any playlist entries yet.");
      })
      .catch(() => {
        if (alive)
          setError(
            "Couldn’t read this playlist. Open the toolbar popup on the playlist tab and try again.",
          );
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
      cancel.abort();
    };
  }, [tabId, target.list, target.page, loadMore, request, example]);
  function recalculate(more: boolean) {
    setLoadMore(more);
    setRequest((value) => value + 1);
  }
  async function connect() {
    setConnecting(true);
    setConnectError("");
    try {
      await connectPlaylist();
      recalculate(false);
    } catch (failure) {
      setConnectError(
        failure instanceof Error
          ? failure.message
          : "Couldn’t connect YouTube.",
      );
    } finally {
      setConnecting(false);
    }
  }
  const showPlaylist =
    !apiResult && target.page === "watch" && !result?.complete;
  const Frame = showTitle ? "section" : "div";
  return (
    <Frame
      className="context playlist-duration"
      aria-label={showTitle ? "YouTube playlist duration" : undefined}
    >
      {showTitle && (
        <h2>
          <span className="mod-label">
            <ModIcon name="playlist-duration" size={20} />
            Playlist duration
          </span>
        </h2>
      )}
      <div role="status" aria-atomic="true">
        {busy ? (
          <p>{loadMore ? "Loading more videos…" : "Reading playlist…"}</p>
        ) : error ? (
          <p>{error}</p>
        ) : (
          result && (
            <>
              <p>
                <strong>
                  {result.counted
                    ? formatDuration(result.seconds)
                    : "Duration unavailable"}
                </strong>
                {result.counted > 0 &&
                  ` · ${result.complete ? "Total" : "Subtotal"} · ${result.counted} ${result.counted === 1 ? "video" : "videos"}`}
              </p>
              {expanded && result.entries > result.counted && (
                <p className="muted">
                  {result.entries - result.counted} {apiResult ? "" : "loaded "}
                  {result.entries - result.counted === 1
                    ? "entry has"
                    : "entries have"}{" "}
                  no readable duration.
                </p>
              )}
              {expanded &&
                !result.complete &&
                !result.more &&
                !showPlaylist &&
                result.entries === result.counted && (
                  <p className="muted">
                    The loaded entries don’t match YouTube’s playlist count.
                  </p>
                )}
              {expanded && (result.more || showPlaylist) && (
                <p className="muted">
                  {showPlaylist
                    ? "The watch sidebar may only show part of the playlist."
                    : apiResult
                      ? "This playlist exceeds the automatic read limit."
                      : loadMore
                        ? "More entries may still be available. If loading stalls, scroll down on the playlist page and reopen the popup."
                        : "YouTube has more entries to load."}
                </p>
              )}
            </>
          )
        )}
      </div>
      {!busy &&
        (result?.more && !apiResult && target.page === "playlist" ? (
          <button
            type="button"
            onClick={() => {
              recalculate(true);
            }}
          >
            Load more and recalculate
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              recalculate(false);
            }}
          >
            Recalculate
          </button>
        ))}
      {!example && !busy && !apiResult && canConnectPlaylist(target.list) && (
        <button
          type="button"
          disabled={connecting}
          onClick={() => void connect()}
        >
          {connecting ? "Connecting…" : "Connect YouTube"}
        </button>
      )}
      {connectError && <p role="alert">{connectError}</p>}
      {!busy && showPlaylist && (
        <button
          type="button"
          onClick={() => {
            const url = new URL("https://www.youtube.com/playlist");
            url.searchParams.set("list", target.list);
            void openPlaylist(url.href).catch(() => {
              setError("Couldn’t open the playlist page.");
            });
          }}
        >
          Open playlist page
        </button>
      )}
    </Frame>
  );
}
