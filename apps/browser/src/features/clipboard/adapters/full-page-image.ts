import type { Mark } from "../../../contracts/full-page-messages";
import { shape } from "../domain/markup";
import { limits, type CropBox } from "../../../contracts/full-page-screenshot";
import type { FullPageImage } from "./full-page-store";

export function canvas(width: number, height: number) {
  const target = new OffscreenCanvas(width, height);
  const context = target.getContext("2d", { alpha: false });
  if (!context) throw Error("Screenshot canvas unavailable.");
  context.fillStyle = "white";
  context.fillRect(0, 0, width, height);
  return { target, context };
}

export function copyDimensions(box: CropBox, smaller = false) {
  const { width, height } = box;
  // Leave room for an incompressible RGBA PNG within the byte budget.
  const scale = smaller
    ? Math.min(
        0.5,
        limits.canvasSide / Math.max(width, height),
        Math.sqrt(limits.clipboardBytes / (5 * width * height)),
      )
    : 1;
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

export function fitsCanvas({
  width,
  height,
}: Pick<CropBox, "width" | "height">) {
  return (
    Math.max(width, height) <= limits.canvasSide &&
    width * height <= limits.clipboardPixels
  );
}

export async function composeImage(
  image: FullPageImage,
  box: CropBox,
  smaller = false,
  marks: Mark[] = [],
) {
  const output = copyDimensions(box, smaller);
  const { x, y, width, height } = box;
  if (
    x + width > image.width ||
    y + height > image.height ||
    !fitsCanvas(output)
  )
    throw Error("Choose a smaller crop.");
  const { target, context } = canvas(output.width, output.height);
  const dx = (v: number) => Math.round(((v - x) * output.width) / width);
  const dy = (v: number) => Math.round(((v - y) * output.height) / height);
  if (smaller) context.imageSmoothingQuality = "high";
  for (const tile of image.tiles) {
    const left = Math.max(x, tile.x);
    const top = Math.max(y, tile.y);
    const right = Math.min(x + width, tile.x + tile.width);
    const bottom = Math.min(y + height, tile.y + tile.height);
    if (left >= right || top >= bottom) continue;
    const bitmap = await createImageBitmap(tile.blob);
    try {
      context.drawImage(
        bitmap,
        left - tile.x,
        top - tile.y,
        right - left,
        bottom - top,
        dx(left),
        dy(top),
        dx(right) - dx(left),
        dy(bottom) - dy(top),
      );
    } finally {
      bitmap.close();
    }
  }
  context.scale(output.width / width, output.height / height);
  context.translate(-x, -y);
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const mark of marks) {
    const { path, fill, color, opacity, origin, fontSize } = shape(mark);
    context.globalAlpha = opacity;
    context.fillStyle = context.strokeStyle = color;
    context.lineWidth = mark.size;
    if (mark.tool === "text") {
      context.font = "bold " + String(fontSize) + "px sans-serif";
      context.fillText(mark.text, origin.x, origin.y);
    } else if (fill) context.fill(new Path2D(path));
    else context.stroke(new Path2D(path));
  }
  return target.convertToBlob({ type: "image/png" });
}

export async function decodeCapture(base64: string) {
  const data = await fetch("data:image/png;base64," + base64);
  return data.blob();
}
