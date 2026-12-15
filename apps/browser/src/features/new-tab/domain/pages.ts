export const pages = [
  ["chat", "ChatGPT"],
  ["chrome", "Use Chrome"],
  ["clock", "Just time"],
  ["dark", "Blank dark"],
  ["light", "Blank light"],
  ["alpine", "Alpine dawn"],
  ["aurora", "Northern lights"],
  ["tide", "Moonlit sea"],
  ["dunes", "Amber dunes"],
  ["grid", "Neon horizon"],
  ["orbit", "Ringworld"],
  ["paper", "Paper waves"],
  ["contours", "Contour map"],
  ["prism", "Cut glass"],
  ["kintsugi", "Golden threads"],
  ["synapses", "Synapse field"],
  ["backprop", "Backpropagation"],
  ["descent", "Gradient descent"],
  ["attention", "Attention map"],
  ["latent", "Latent space"],
  ["singularity", "Singularity"],
  ["layers", "Hidden layers"],
  ["manifold", "Loss landscape"],
  ["inference", "Inference"],
  ["resonance", "Emergence"],
  ["custom", "Custom background"],
] as const;
export type PageId = (typeof pages)[number][0];
export function pageId(value: string | null): PageId {
  return pages.find(([id]) => id === value)?.[0] ?? "chat";
}
export function illustrated(id: PageId) {
  return (
    id !== "chat" &&
    id !== "chrome" &&
    id !== "clock" &&
    id !== "dark" &&
    id !== "light"
  );
}

export const looks = [
  ["original", "Original"],
  ["twilight", "Twilight"],
  ["snow", "Snowfall"],
  ["sun", "Sun flare"],
  ["ink", "Silver print"],
  ["rain", "Rain"],
  ["mint", "Sea glass"],
  ["stars", "Stardust"],
  ["dots", "Newsprint"],
  ["film", "Vintage film"],
] as const;
export const defaults = {
  look: "original",
  motion: false,
  clock: true,
  date: true,
  format: "Local",
  font: "Modern",
  position: "Upper",
  quote: "Daily",
  dim: "Natural",
  imageId: "",
  author: false,
  quoteDate: false,
  quoteFont: "Match",
  quoteSize: "Default",
  quoteAlign: "Center",
  quoteStyle: "Regular",
  quotePlace: "Bottom",
  quotePanel: false,
  fit: "Fill",
  anchor: "Center",
  brightness: 85,
  blur: 0,
  zoom: 100,
  base: "#101622",
};
export type Settings = typeof defaults;
export function settings(raw: unknown, count: number): Settings {
  const result = { ...defaults };
  if (!raw || typeof raw !== "object") return result;
  for (const k of [
    "motion",
    "clock",
    "date",
    "author",
    "quoteDate",
    "quotePanel",
  ] as const) {
    const value: unknown = Reflect.get(raw, k);
    if (typeof value === "boolean") result[k] = value;
  }
  function read(k: keyof Settings, options: readonly string[]) {
    const value: unknown = Reflect.get(raw as object, k);
    return options.find((option) => option === value) ?? String(defaults[k]);
  }
  result.quoteFont = read("quoteFont", ["Match", "Modern", "Classic", "Mono"]);
  result.quoteSize = read("quoteSize", [
    "Small",
    "Default",
    "Large",
    "Extra large",
  ]);
  result.quoteAlign = read("quoteAlign", ["Left", "Center", "Right"]);
  result.quoteStyle = read("quoteStyle", ["Regular", "Italic", "Bold"]);
  result.quotePlace = read("quotePlace", ["Top", "Bottom"]);
  result.fit = read("fit", ["Fill", "Fit", "Stretch", "Tile"]);
  result.anchor = read("anchor", ["Center", "Left", "Right", "Top", "Bottom"]);
  const image: unknown = Reflect.get(raw, "imageId");
  if (typeof image === "string" && /^[a-f0-9-]{36}$/.test(image))
    result.imageId = image;
  const color: unknown = Reflect.get(raw, "base");
  if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color))
    result.base = color;
  for (const [key, min, max] of [
    ["brightness", 10, 150],
    ["blur", 0, 30],
    ["zoom", 100, 200],
  ] as const) {
    const val: unknown = Reflect.get(raw, key);
    if (typeof val === "number" && Number.isFinite(val))
      result[key] = Math.min(max, Math.max(min, val));
  }
  result.look = read(
    "look",
    looks.map(([id]) => id),
  );
  result.font = read("font", ["Modern", "Classic", "Mono"]);
  result.format = read("format", ["Local", "12 hour", "24 hour"]);
  result.position = read("position", ["Upper", "Center", "Lower"]);
  result.dim = read("dim", ["Natural", "Soft", "Deep"]);
  result.quote = read("quote", [
    "Daily",
    "Shuffle",
    "Off",
    ...Array.from({ length: count }, (_, i) => String(i)),
  ]);
  return result;
}
