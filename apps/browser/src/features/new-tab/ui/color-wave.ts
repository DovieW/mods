import {
  animationInterval,
  type BackgroundSettings,
} from "../domain/background";
import { logoLineup } from "../domain/logo-lineup";

const sheetWidth = 2560;
const sheetHeight = 1440;
type LogoPatch = readonly [
  label: string,
  url: string,
  left: number,
  top: number,
  width: number,
  height: number,
];
export interface LogoAtlas {
  image: string;
  width: number;
  height: number;
  patches: readonly LogoPatch[];
}
const spacing = {
  "very-dense": 94,
  dense: 118,
  balanced: 155,
  sparse: 220,
  "very-sparse": 285,
};
const sizes = {
  tiny: 0.5,
  small: 0.67,
  medium: 0.85,
  large: 1.04,
  "very-large": 1.25,
};

// The rectangles identify individual transparent logo sprites in color-wave.png.
const patches = [
  ["Gemini", "https://gemini.google.com/", 693, 612, 36, 36],
  ["NVIDIA", "https://www.nvidia.com/", 2034, 1085, 38, 38],
  ["Mistral AI", "https://mistral.ai/", 821, 363, 40, 40],
  ["Cohere", "https://cohere.com/", 2064, 885, 38, 38],
  ["OpenRouter", "https://openrouter.ai/", 862, 564, 34, 34],
  ["Groq", "https://groq.com/", 2052, 648, 38, 38],
  ["Replicate", "https://replicate.com/", 892, 1047, 36, 36],
  ["Windsurf", "https://windsurf.com/", 1992, 390, 38, 38],
  ["Anthropic", "https://www.anthropic.com/", 865, 852, 32, 32],
  ["Cerebras", "https://www.cerebras.ai/", 1757, 333, 38, 38],
  ["Replit", "https://replit.com/", 1221, 872, 36, 36],
  ["OpenAI", "https://openai.com/", 603, 292, 38, 38],
  ["Meta AI", "https://www.meta.ai/", 1662, 743, 40, 40],
  ["Hugging Face", "https://huggingface.co/", 466, 522, 36, 36],
  ["Google DeepMind", "https://deepmind.google/", 1642, 483, 32, 32],
  ["Ollama", "https://ollama.com/", 639, 1059, 34, 34],
  ["xAI", "https://x.ai/", 1460, 455, 32, 32],
  ["vLLM", "https://vllm.ai/", 513, 723, 38, 38],
  ["Together AI", "https://www.together.ai/", 1494, 721, 38, 38],
  ["Perplexity", "https://www.perplexity.ai/", 1014, 480, 40, 40],
  ["Fireworks AI", "https://fireworks.ai/", 1101, 709, 34, 34],
  ["Cursor", "https://cursor.com/", 1865, 741, 36, 36],
  [
    "Microsoft Foundry",
    "https://azure.microsoft.com/en-us/products/ai-foundry/",
    1490,
    304,
    36,
    36,
  ],
  ["LM Studio", "https://lmstudio.ai/", 1584, 1066, 36, 36],
] as const;

function scatter(index: number) {
  const hash = Math.imul(index + 1, 0x9e3779b1);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0x100000000;
}

export function drawLogos(
  sheet: HTMLElement,
  settings: BackgroundSettings,
  seed?: number,
  expanded?: LogoAtlas,
) {
  const fragment = document.createDocumentFragment();
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  const gap = Math.max(
    spacing[settings.logoSpacing],
    Math.sqrt((width * height) / 96),
  );
  const columns = Math.max(1, Math.floor(width / gap));
  const rows = Math.max(1, Math.floor(height / gap));
  const marks: { element: HTMLElement; position: number; order: number }[] = [];
  const foreground = [
    ...document.querySelectorAll("main h1 img, .composer, #quote-source"),
  ].flatMap((element) => [...element.getClientRects()]);
  const lineup =
    seed !== undefined || expanded
      ? logoLineup(patches.length, expanded?.patches.length ?? 0, seed)
      : undefined;

  for (let index = 0; index < columns * rows; index++) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const order = scatter(index);
    const originalPatch = patches[(index * 11) % patches.length] ?? patches[0];
    const markWidth = originalPatch[4] * sizes[settings.logoSize];
    const markHeight = originalPatch[5] * sizes[settings.logoSize];
    const insetX = markWidth / 2;
    const insetY = markHeight / 2;
    if (width < markWidth || height < markHeight) continue;
    let position: { x: number; y: number } | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      // Keep enough jitter to break up the grid while maintaining space between cells.
      const seed = index + attempt * 137;
      const x = Math.max(
        insetX,
        Math.min(
          width - insetX,
          ((column + 0.28 + scatter(seed) * 0.44) / columns) * width,
        ),
      );
      const y = Math.max(
        insetY,
        Math.min(
          Math.max(insetY, height - insetY - 24),
          ((row + 0.28 + scatter(seed + 37) * 0.44) / rows) * height,
        ),
      );
      if (
        foreground.some(
          ({ left, top, right, bottom }) =>
            x + insetX > left - 8 &&
            x - insetX < right + 8 &&
            y + insetY > top - 8 &&
            y - insetY < bottom + 8,
        ) ||
        (x > width - 92 && (y < 70 || y > height - 70))
      )
        continue;
      position = { x, y };
      break;
    }
    if (!position) continue;
    const { x, y } = position;
    const pick = lineup?.[marks.length % lineup.length];
    const extraPatch =
      pick === undefined ? undefined : expanded?.patches[pick - patches.length];
    const [label, url, left, top, patchWidth, patchHeight] =
      extraPatch ??
      (pick === undefined ? originalPatch : patches[pick]) ??
      originalPatch;
    const atlas = extraPatch ? expanded : undefined;

    const mark = document.createElement(settings.logoLinks ? "a" : "span");
    if (mark instanceof HTMLAnchorElement) {
      mark.href = url;
      mark.target = "_blank";
      mark.rel = "noopener noreferrer";
      mark.setAttribute("aria-label", label);
    }
    mark.className = "background-mark";
    mark.dataset.logoName = label;
    mark.style.left = `${x}px`;
    mark.style.top = `${y}px`;
    mark.style.width = `${markWidth}px`;
    mark.style.height = `${markHeight}px`;
    const atlasWidth = atlas?.width ?? sheetWidth;
    const atlasHeight = atlas?.height ?? sheetHeight;
    if (atlas) mark.style.backgroundImage = `url("${atlas.image}")`;
    mark.style.backgroundSize = `${(100 * atlasWidth) / patchWidth}% ${(100 * atlasHeight) / patchHeight}%`;
    mark.style.backgroundPosition = `${(100 * left) / (atlasWidth - patchWidth)}% ${(100 * top) / (atlasHeight - patchHeight)}%`;
    marks.push({ element: mark, position: x / width, order });
    fragment.append(mark);
  }
  sheet.replaceChildren(fragment);
  return marks;
}

export function animateLogos(
  marks: ReturnType<typeof drawLogos>,
  settings: BackgroundSettings,
) {
  const wave = settings.mode === "wave";
  const interval = animationInterval(wave ? "wave" : "blink", settings.speed);
  const pulse = interval * (wave ? settings.width / 100 : 0.82);
  const duration =
    (wave ? interval + pulse : interval * marks.length) +
    (settings.repeat ? 1000 * settings.restart : 0);
  if (!wave) marks.sort((a, b) => a.order - b.order);

  return marks.map(({ element, position }, index) => {
    const highlight = document.createElement("span");
    highlight.style.cssText = element.style.cssText;
    highlight.className = "logo-highlight";
    element.after(highlight);
    const active = pulse / duration;
    return highlight.animate(
      [
        { opacity: 0, offset: 0, easing: "ease-out" },
        { opacity: 1, offset: active * 0.3 },
        { opacity: 1, offset: active * 0.65, easing: "ease-in" },
        { opacity: 0, offset: active },
        { opacity: 0, offset: 1 },
      ],
      {
        delay: 500 + (wave ? position : index) * interval,
        duration,
        iterations: settings.repeat ? Infinity : 1,
      },
    );
  });
}
