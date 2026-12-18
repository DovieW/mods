// Serialized by chrome.scripting. Keep the sampling entirely within the page.
export function inspectPageBrightness(
  mixedLayout = false,
  checkingResult = false,
) {
  if (
    !checkingResult &&
    (document.documentElement.hasAttribute("data-darkreader-mode") ||
      document.querySelector('style.darkreader, meta[name="darkreader"]'))
  )
    return "filtered" as const;

  const pixel = document.createElement("canvas");
  pixel.width = pixel.height = 1;
  const context = pixel.getContext("2d", { willReadFrequently: true });
  if (!context || innerWidth < 3 || innerHeight < 3) return "unknown" as const;
  const color = context;

  function sample(x: number, y: number) {
    const backgrounds: string[] = [];
    let layer = document.elementFromPoint(x, y);
    for (
      let depth = 0;
      layer && depth < 24;
      depth++, layer = layer.parentElement
    ) {
      const style = getComputedStyle(layer);
      if (
        style.backgroundImage !== "none" ||
        style.filter !== "none" ||
        style.backdropFilter !== "none" ||
        style.mixBlendMode !== "normal" ||
        Number(style.opacity) < 1
      )
        return;
      backgrounds.push(style.backgroundColor);
    }
    if (layer || !backgrounds.length) return;

    const root = getComputedStyle(document.documentElement);
    const defaultCanvas =
      root.colorScheme.split(" ").some((scheme) => scheme === "dark") &&
      (!root.colorScheme.includes("light") ||
        matchMedia("(prefers-color-scheme: dark)").matches);
    color.fillStyle = defaultCanvas ? "#121212" : "#ffffff";
    color.fillRect(0, 0, 1, 1);
    for (const background of backgrounds.reverse()) {
      color.fillStyle = background;
      color.fillRect(0, 0, 1, 1);
    }
    const channels = [...color.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const [r = 0, g = 0, b = 0] = channels.map((channel) => {
      const srgb = channel / 255;
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    });
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  }

  let bright = 0;
  let dark = 0;
  for (const fraction of [0.16, 0.5, 0.84]) {
    for (const column of [0.16, 0.5, 0.84]) {
      const luminance = sample(
        Math.floor(innerWidth * column),
        Math.floor(innerHeight * fraction),
      );
      if (luminance === undefined) continue;
      if (luminance >= 0.65) bright++;
      if (luminance <= 0.08) dark++;
    }
  }
  // On known mixed layouts a dark header or product image can occupy
  // several samples even though most of the reading surface is white.
  if (bright >= 7 || (mixedLayout && bright >= 4 && bright > dark))
    return "bright" as const;
  if (dark >= 7) return "dark" as const;
  return "unknown" as const;
}
