import { parseHls, type VideoStream } from "../domain/video";
import type { SplitStream } from "./split-stream";

const playlistLimit = 512 * 1024;

async function read(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    credentials: "omit",
    redirect: "error",
  });
  if (!response.ok || !response.body)
    throw Error("The video host refused access to part of this stream.");
  return response.body;
}

async function readManifest(address: URL, signal: AbortSignal) {
  const body = (await read(address.href, signal)).getReader();
  const decode = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await body.read();
      if (done) break;
      size += value.byteLength;
      if (size > playlistLimit) throw Error("This playlist is too large.");
      text += decode.decode(value, { stream: true });
    }
    text += decode.decode();
    return text;
  } finally {
    await body.cancel().catch(() => {});
    body.releaseLock();
  }
}

async function readPlaylist(address: URL, signal: AbortSignal) {
  const text = await readManifest(address, signal);
  return { plan: parseHls(text, address), text };
}

export async function prepareStream(
  address: URL,
  signal: AbortSignal,
): Promise<VideoStream | SplitStream> {
  if (/\.mpd$/i.test(address.pathname)) {
    const { dashPlan } = await import("./dash");
    return dashPlan(await readManifest(address, signal), address);
  }
  const { plan } = await readPlaylist(address, signal);
  if (plan.parts) return plan;
  if (!plan.variant) throw Error("This playlist has no supported stream.");
  if (plan.audio) {
    if (new Set([address.href, plan.variant, plan.audio]).size !== 3)
      throw Error("This playlist has overlapping audio and video addresses.");
    const [video, audio] = await Promise.all([
      readPlaylist(new URL(plan.variant), signal),
      readPlaylist(new URL(plan.audio), signal),
    ]);
    if (!video.plan.parts || !audio.plan.parts)
      throw Error("Choose a finished stream with separate audio and video.");
    const uri = plan.audio.replaceAll('"', "%22");
    return {
      kind: "split",
      extension: "mp4",
      master: address.href,
      playlists: new Map([
        [
          address.href,
          `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,URI="${uri}"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="audio"\n${plan.variant}\n`,
        ],
        [plan.variant, video.text],
        [plan.audio, audio.text],
      ]),
      parts: [...new Set([...video.plan.parts, ...audio.plan.parts])],
    };
  }
  const { plan: media } = await readPlaylist(new URL(plan.variant), signal);
  if (!media.parts)
    throw Error("This playlist has more than one level of stream selection.");
  return media;
}

export async function saveStream(
  plan: VideoStream | SplitStream,
  file: FileSystemWritableFileStream,
  signal: AbortSignal,
  progress: (complete: number) => void,
) {
  try {
    if ("kind" in plan) {
      const { saveSplitStream } = await import("./split-stream");
      await saveSplitStream(plan, file, signal, progress);
      return;
    }
    let count = 0;
    for (const address of plan.parts) {
      const reader = (await read(address, signal)).getReader();
      try {
        let header: Uint8Array<ArrayBuffer> | undefined;
        const minimum = plan.extension === "ts" ? 189 : 8;
        const prefix = new Uint8Array(minimum);
        let received = 0;
        for (;;) {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          if (!header) {
            const added = Math.min(minimum - received, value.length);
            prefix.set(value.subarray(0, added), received);
            received += added;
            if (received !== minimum) continue;
            const box = String.fromCharCode(...prefix.subarray(4, 8));
            const valid =
              plan.extension === "ts"
                ? prefix[0] === 0x47 && prefix[188] === 0x47
                : (count === 0
                    ? ["ftyp", "moov"]
                    : ["styp", "sidx", "moof"]
                  ).includes(box);
            if (!valid)
              throw Error(
                "One of the stream’s segments has an unexpected format.",
              );
            header = prefix;
            await file.write(prefix);
            if (value.length > added) await file.write(value.slice(added));
          } else {
            await file.write(value.slice());
          }
        }
        if (!header)
          throw Error("The server returned an incomplete media segment.");
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      progress(++count);
    }
    signal.throwIfAborted();
    await file.close();
  } catch (error) {
    await file.abort().catch(() => {});
    throw error;
  }
}
