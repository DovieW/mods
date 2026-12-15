import {
  Conversion,
  HLS_FORMATS,
  Input,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  UrlSource,
} from "mediabunny";

export type SplitStream = {
  kind: "split";
  extension: "mp4";
  master: string;
  playlists: Map<string, string>;
  parts: string[];
};

export async function saveSplitStream(
  plan: SplitStream,
  file: FileSystemWritableFileStream,
  signal: AbortSignal,
  progress: (complete: number) => void,
) {
  const origin = new URL(plan.master);
  const grant = { origins: [`${origin.protocol}//${origin.hostname}/*`] };
  const parts = new Set(plan.parts);
  const input = new Input({
    formats: HLS_FORMATS,
    source: new UrlSource(plan.master, {
      getRetryDelay: () => null,
      maxCacheSize: 8 * 1024 * 1024,
      fetchFn: async (request, init) => {
        const address = new URL(
          request instanceof Request ? request.url : request,
        );
        address.hash = "";
        if (
          address.origin !== origin.origin ||
          address.username ||
          address.password ||
          !(await chrome.permissions.contains(grant))
        )
          throw Error("The stream’s video host access is unavailable.");
        signal.throwIfAborted();
        const playlist = plan.playlists.get(address.href);
        if (playlist !== undefined)
          return new Response(playlist, {
            headers: {
              "Content-Type": "application/vnd.apple.mpegurl",
              "Content-Length": String(
                new TextEncoder().encode(playlist).length,
              ),
            },
          });
        if (!parts.has(address.href))
          throw Error("The stream requested undeclared media.");
        return fetch(request, {
          ...init,
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(45000),
            ...(init?.signal ? [init.signal] : []),
          ]),
        });
      },
    }),
  });
  let conversion: Conversion | undefined;
  function abort() {
    void conversion?.cancel().catch(() => {});
    input.dispose();
  }
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(
        new WritableStream({
          async write(chunk) {
            signal.throwIfAborted();
            await file.write(chunk);
          },
        }),
        { chunked: true, chunkSize: 1024 * 1024 },
      ),
    });
    conversion = await Conversion.init({
      input,
      output,
      copy: { mode: "forced" },
      showWarnings: false,
    });
    if (
      !conversion.isValid ||
      !conversion.utilizedTracks.some((track) => track.type === "video") ||
      !conversion.utilizedTracks.some((track) => track.type === "audio")
    )
      throw Error(
        "The video and audio formats cannot be combined into an MP4.",
      );
    conversion.onProgress = progress;
    signal.throwIfAborted();
    await conversion.execute();
    signal.throwIfAborted();
    await file.close();
  } finally {
    signal.removeEventListener("abort", abort);
    input.dispose();
  }
}
