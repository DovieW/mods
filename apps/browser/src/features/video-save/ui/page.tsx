import { ModIcon } from "../../../ui/mod-icon";
import { useEffect, useRef, useState } from "react";
import { Input } from "../../../ui/input";
import {
  downloadVideoFile,
  openVideoOutput,
  requestStreamAccess,
} from "../adapters/files";
import { readVideoHandoff } from "../adapters/menu";
import { prepareStream, saveStream } from "../adapters/stream";
import { videoAddress, videoName } from "../domain/video";

export function SaveVideoPage({ token }: { token: string }) {
  const [draft, setDraft] = useState("");
  const [found, setFound] = useState<string[]>([]);
  const [protectedMedia, setProtectedMedia] = useState(false);
  const [loading, setLoading] = useState(!!token);
  const [work, setWork] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [stream, setStream] =
    useState<Awaited<ReturnType<typeof prepareStream>>>();
  const [savedParts, setSavedParts] = useState(0);
  const task = useRef<AbortController | null>(null);
  const video = videoAddress(draft.trim());

  useEffect(() => {
    let current = true;
    void readVideoHandoff(token)
      .then((data) => {
        if (!current || !data) return;
        setFound(data.urls);
        setDraft(data.urls[0] ?? "");
        setProtectedMedia(data.protectedMedia);
      })
      .catch(() => {
        if (current) setError("Couldn’t read the selected video.");
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
      task.current?.abort();
    };
  }, [token]);

  function choose(address: string) {
    setDraft(address);
    setStream(undefined);
    setStatus("");
    setError("");
  }

  async function run(
    phase: string,
    operation: (signal: AbortSignal) => Promise<void>,
  ) {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setWork(phase);
    setStatus("");
    setError("");
    try {
      await operation(controller.signal);
    } catch (failure) {
      if (
        controller.signal.aborted ||
        (failure instanceof DOMException && failure.name === "AbortError")
      )
        setStatus("Save canceled.");
      else
        setError(
          failure instanceof Error
            ? failure.message
            : "Couldn’t save this video.",
        );
    } finally {
      task.current = null;
      setWork("");
    }
  }

  return (
    <main
      className="workspace workflow-settings"
      style={{ maxWidth: "46rem", margin: "8vh auto", paddingInline: "16px" }}
    >
      <h1>
        <span className="mod-label">
          <ModIcon name="video-saving" size={24} />
          Save video
        </span>
      </h1>
      {loading && <p role="status">Looking for videos…</p>}
      {protectedMedia && <p>This page uses protected media playback.</p>}
      {!loading && !protectedMedia && (
        <>
          {found.length > 1 && (
            <fieldset className="custom-list">
              <legend>Videos found on the page</legend>
              {found.map((address, index) => {
                const candidate = videoAddress(address);
                return (
                  candidate && (
                    <label className="check" key={address}>
                      <input
                        type="radio"
                        name="video-source"
                        checked={draft === address}
                        disabled={!!work}
                        onChange={() => {
                          choose(address);
                        }}
                      />
                      {videoName(candidate.url, candidate.suffix)} ·{" "}
                      {candidate.url.host}
                      {found.some(
                        (other) =>
                          other !== address &&
                          videoAddress(other)?.url.pathname ===
                            candidate.url.pathname,
                      )
                        ? ` (${index + 1})`
                        : ""}
                    </label>
                  )
                );
              })}
            </fieldset>
          )}
          <label className="field">
            Video, HLS or DASH URL
            <Input
              type="url"
              value={draft}
              disabled={!!work}
              onChange={(event) => {
                choose(event.currentTarget.value);
              }}
            />
          </label>
          {draft && !video && (
            <p className="muted">
              Enter a direct video file, .m3u8 playlist, or .mpd manifest.
            </p>
          )}
          {video && (
            <div className="settings-actions">
              {video.kind === "file" && (
                <button
                  disabled={!!work}
                  onClick={() => {
                    void run("Waiting for Chrome", async () => {
                      await downloadVideoFile(video.url, video.suffix);
                      setStatus("The download is in Chrome’s Downloads list.");
                    });
                  }}
                >
                  Save video file
                </button>
              )}
              {video.kind !== "file" && !stream && (
                <button
                  disabled={!!work}
                  onClick={() => {
                    void run("Reading playlist", async (signal) => {
                      await requestStreamAccess(video.url);
                      setStream(await prepareStream(video.url, signal));
                    });
                  }}
                >
                  Check stream
                </button>
              )}
              {stream && (
                <button
                  disabled={!!work}
                  onClick={() => {
                    void run("Saving video", async (signal) => {
                      setSavedParts(0);
                      const file = await openVideoOutput(
                        video.url,
                        stream.extension,
                      );
                      await saveStream(stream, file, signal, setSavedParts);
                      setStatus("Video saved.");
                    });
                  }}
                >
                  Save {stream.extension === "ts" ? "MPEG-TS" : "MP4"}
                </button>
              )}
              {work && video.kind !== "file" && (
                <button onClick={() => task.current?.abort()}>Cancel</button>
              )}
            </div>
          )}
          {work && <p role="status">{work}…</p>}
          {work === "Saving video" && stream && (
            <progress
              value={savedParts}
              max={"kind" in stream ? 1 : stream.parts.length}
              aria-label="Video saved"
            />
          )}
          {status && <p role="status">{status}</p>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
