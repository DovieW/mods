const formats = new Set(["mp4", "m4v", "webm", "mov", "ogv", "mkv", "ts"]);

export function videoAddress(value: string) {
  const url = value.length <= 16000 ? URL.parse(value) : null;
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return;
  url.hash = "";
  const suffix = url.pathname.split(".").at(-1)?.toLowerCase();
  if (suffix === "mpd" || suffix === "m3u8" || (suffix && formats.has(suffix)))
    return {
      url,
      kind:
        suffix === "mpd"
          ? ("dash" as const)
          : suffix === "m3u8"
            ? ("hls" as const)
            : ("file" as const),
      suffix,
    };
}

export function videoName(url: URL, extension: string) {
  const part = url.pathname.split("/").at(-1) || "video";
  let name = part.slice(0, 128);
  try {
    name = decodeURIComponent(name);
  } catch {
    /* Use the encoded name. */
  }
  name = name
    .replace(/\.[a-z0-9]{1,8}$/i, "")
    .replace(/[^\p{L}\p{N}._ -]/gu, "_")
    .replace(/^[. ]+|[. ]+$/g, "");
  return (name || "video") + "." + extension;
}

function related(base: URL, line: string) {
  const url = URL.parse(line, base);
  if (!url || url.origin !== base.origin || url.username || url.password)
    throw Error("This stream uses a different host for some of its media.");
  return url.href;
}

export function parseHls(text: string, base: URL) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines[0] !== "#EXTM3U")
    throw Error("This address didn’t return an HLS playlist.");
  for (const line of lines) {
    if (
      /^#EXT-X-(?:KEY|SESSION-KEY):/.test(line) &&
      !/^#EXT-X-KEY:METHOD=NONE(?:,|$)/.test(line)
    )
      throw Error("This stream uses encryption.");
    if (
      /^#EXT-X-(?:BYTERANGE|DISCONTINUITY|GAP|I-FRAMES-ONLY|DEFINE)(?::|$)/.test(
        line,
      )
    )
      throw Error(
        "This stream uses a playlist layout Browser Mods can’t save.",
      );
  }

  const variants: { href: string; bandwidth: number; audio?: string }[] = [];
  const externalAudio = new Map<
    string,
    { href?: string; preferred: boolean }
  >();
  for (const line of lines) {
    if (!line.startsWith("#EXT-X-MEDIA:")) continue;
    const attributes = attributeList(line);
    const uri = attributes.get("URI");
    const group = attributes.get("GROUP-ID");
    if (attributes.get("TYPE") !== "AUDIO" || !uri || !group) continue;
    const address = URL.parse(uri, base);
    const href =
      address?.origin === base.origin && !address.username && !address.password
        ? address.href
        : undefined;
    const preferred = attributes.get("DEFAULT") === "YES";
    const current = externalAudio.get(group);
    if (
      !current ||
      (!current.href && href) ||
      (href && preferred && !current.preferred)
    )
      externalAudio.set(group, { ...(href ? { href } : {}), preferred });
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line?.startsWith("#EXT-X-STREAM-INF:")) continue;
    const attributes = attributeList(line);
    const variant = lines[index + 1];
    if (!variant || variant.startsWith("#"))
      throw Error("This HLS playlist is missing a stream address.");
    const group = attributes.get("AUDIO");
    const audio = group ? externalAudio.get(group) : undefined;
    if (audio && !audio.href) continue;
    const url = URL.parse(variant, base);
    if (url?.origin !== base.origin || url.username || url.password) continue;
    variants.push({
      href: url.href,
      bandwidth: Number(attributes.get("BANDWIDTH")) || 0,
      ...(audio?.href ? { audio: audio.href } : {}),
    });
  }

  if (lines.some((line) => line.startsWith("#EXT-X-STREAM-INF:"))) {
    const variant = variants.sort(
      (a, b) =>
        Number(Boolean(a.audio)) - Number(Boolean(b.audio)) ||
        b.bandwidth - a.bandwidth,
    )[0];
    if (!variant)
      throw Error(
        "This stream has separate audio tracks or media on another host.",
      );
    return {
      variant: variant.href,
      ...(variant.audio ? { audio: variant.audio } : {}),
    } as const;
  }
  if (!lines.includes("#EXT-X-ENDLIST"))
    throw Error("Choose a finished video stream.");
  if (!lines.some((line) => line.startsWith("#EXTINF:")))
    throw Error("This HLS playlist has no complete media segments.");

  const mapLines = lines.filter((line) => line.startsWith("#EXT-X-MAP:"));
  const map = mapLines[0] ? attributeList(mapLines[0]) : undefined;
  const init = map?.get("URI");
  if (mapLines.length > 1 || map?.has("BYTERANGE") || (map && !init))
    throw Error("This stream switches media formats or uses partial segments.");

  const fragments = lines.filter((line) => !line.startsWith("#"));
  if (!fragments.length || fragments.length > 15000)
    throw Error("This stream doesn’t have a supported number of segments.");
  return {
    extension: init ? ("mp4" as const) : ("ts" as const),
    parts: [...(init ? [init] : []), ...fragments].map((part) =>
      related(base, part),
    ),
  };
}

function attributeList(line: string) {
  const attributes = line.slice(line.indexOf(":") + 1);
  return new Map(
    [
      ...attributes.matchAll(/(?:^|,)\s*([\w-]+)=(?:"([^"]*)"|([^,]+))/g),
    ].flatMap(([, name, quoted, bare]) =>
      name ? ([[name, quoted ?? bare?.trim() ?? ""]] as const) : [],
    ),
  );
}

export type VideoStream = Extract<
  ReturnType<typeof parseHls>,
  { parts: string[] }
>;
