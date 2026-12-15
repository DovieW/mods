import type { SplitStream } from "./split-stream";

const supported = (message = "This DASH layout is unsupported.") =>
  new Error(message);
const elements = (parent: Element, name: string) =>
  Array.from(parent.children).filter((child) => child.localName === name);
const child = (parent: Element, name: string) => elements(parent, name)[0];

function address(value: string, base: URL) {
  const result = URL.parse(value, base);
  if (
    !result ||
    result.origin !== base.origin ||
    result.username ||
    result.password
  )
    throw supported("The DASH manifest references media on another host.");
  result.hash = "";
  if (/["\r\n]/.test(result.href)) throw supported();
  return result;
}

function integer(value: string | null, fallback: number) {
  const parsed = value === null ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw supported();
  return parsed;
}

function playlist(
  group: Element,
  representation: Element,
  ancestors: Element[],
  start: URL,
) {
  const chain = [...ancestors, group, representation];
  let base = start;
  for (const item of chain) {
    const declared = child(item, "BaseURL")?.textContent.trim();
    if (declared) base = address(declared, base);
  }
  const templates = chain
    .flatMap((item) => child(item, "SegmentTemplate") ?? [])
    .reverse();
  const attribute = (name: string) =>
    templates.find((item) => item.hasAttribute(name))?.getAttribute(name) ??
    null;
  const timeline = templates
    .map((item) => child(item, "SegmentTimeline"))
    .find(Boolean);
  const media = attribute("media");
  const init = attribute("initialization");
  const scale = integer(attribute("timescale"), 1);
  if (
    !timeline ||
    !media ||
    !init ||
    !scale ||
    integer(attribute("presentationTimeOffset"), 0)
  )
    throw supported();
  const id = representation.getAttribute("id") ?? "";
  const bandwidth = integer(representation.getAttribute("bandwidth"), 1);
  function expand(template: string, number: number, time: number) {
    const path = template.replace(
      /\$\$|\$(RepresentationID|Number|Bandwidth|Time)(?:%0([1-9]\d?)d)?\$/g,
      (marker, token: string, width: string | undefined) => {
        if (marker === "$$") return "$";
        if (token === "RepresentationID") return encodeURIComponent(id);
        const value =
          token === "Number" ? number : token === "Time" ? time : bandwidth;
        return String(value).padStart(Number(width ?? 0), "0");
      },
    );
    return address(path, base).href;
  }
  let number = integer(attribute("startNumber"), 1);
  let time = 0;
  let longest = 1;
  const initUrl = expand(init, number, time);
  const parts = [initUrl];
  const segments: string[] = [];
  for (const segment of elements(timeline, "S")) {
    const duration = integer(segment.getAttribute("d"), 0);
    const count = integer(segment.getAttribute("r"), 0) + 1;
    const next = integer(segment.getAttribute("t"), time);
    if (
      !duration ||
      segments.length + count > 2000 ||
      (segments.length && next !== time)
    )
      throw supported();
    time = next;
    longest = Math.max(longest, Math.ceil(duration / scale));
    for (let i = 0; i < count; i++) {
      const part = expand(media, number++, time);
      segments.push(`#EXTINF:${duration / scale},\n${part}`);
      parts.push(part);
      time += duration;
    }
  }
  if (!segments.length) throw supported();
  return {
    parts,
    text: `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:${longest}\n#EXT-X-MAP:URI="${initUrl}"\n${segments.join("\n")}\n#EXT-X-ENDLIST\n`,
  };
}

export function dashPlan(text: string, base: URL): SplitStream {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw supported();
  const document = new DOMParser().parseFromString(text, "application/xml");
  if (document.getElementsByTagNameNS("*", "ContentProtection").length)
    throw supported("This DASH manifest declares protected media.");
  const root = document.documentElement;
  const periods = elements(root, "Period");
  const period = periods[0];
  if (
    root.localName !== "MPD" ||
    root.getAttribute("type") === "dynamic" ||
    periods.length !== 1 ||
    !period
  )
    throw supported("Choose a finished DASH video with a single period.");
  const tracks = elements(period, "AdaptationSet")
    .flatMap((group) =>
      elements(group, "Representation").map((representation) => ({
        group,
        representation,
        mime:
          representation.getAttribute("mimeType") ??
          group.getAttribute("mimeType"),
        bitrate: integer(representation.getAttribute("bandwidth"), 1),
      })),
    )
    .sort((left, right) => right.bitrate - left.bitrate);
  const audio = tracks.find((item) => item.mime === "audio/mp4");
  const video = tracks.find((item) => item.mime === "video/mp4");
  if (!audio || !video)
    throw supported("Choose a DASH stream with MP4 video and audio tracks.");
  const picture = playlist(
    video.group,
    video.representation,
    [root, period],
    base,
  );
  const sound = playlist(
    audio.group,
    audio.representation,
    [root, period],
    base,
  );
  const master = base.href;
  const videoUrl = new URL(base.href);
  const audioUrl = new URL(base.href);
  videoUrl.searchParams.set("mods-playlist", "video");
  audioUrl.searchParams.set("mods-playlist", "audio");
  const parts = [...new Set([...picture.parts, ...sound.parts])];
  if (
    parts.some((part) => [master, videoUrl.href, audioUrl.href].includes(part))
  )
    throw supported();
  return {
    kind: "split",
    extension: "mp4",
    master,
    playlists: new Map([
      [
        master,
        `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,URI="${audioUrl.href}"\n#EXT-X-STREAM-INF:BANDWIDTH=${audio.bitrate + video.bitrate},AUDIO="audio"\n${videoUrl.href}\n`,
      ],
      [videoUrl.href, picture.text],
      [audioUrl.href, sound.text],
    ]),
    parts,
  };
}
