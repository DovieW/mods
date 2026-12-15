import { limits, type CropBox } from "../../../contracts/full-page-screenshot";
import type { Mark } from "../../../contracts/full-page-messages";
import { composeImage } from "./full-page-image";
import { readCapture } from "./full-page-store";
import { screenshotAction } from "./full-page-ui";
import { compactPng, pngSize } from "./png-size";

export async function copyCrop(
  id: string,
  box: CropBox,
  marks: Mark[],
  smaller: boolean,
) {
  if (
    typeof navigator.clipboard === "undefined" ||
    typeof navigator.clipboard.write !== "function" ||
    typeof ClipboardItem === "undefined"
  ) {
    return (
      await screenshotAction(
        id,
        smaller ? "copy-smaller" : "copy-crop",
        box,
        marks,
      )
    ).status;
  }
  const permission = await screenshotAction(id, "prepare-crop", box);
  if (!permission.ready) return permission.status;
  const image = await readCapture(id);
  if (!image) return "This screenshot expired.";
  const png = await compactPng(await composeImage(image, box, smaller, marks));
  const size = pngSize(png.size);
  if (png.size > limits.clipboardBytes)
    return "PNG is " + size + " (16 MiB limit). Use Copy smaller or Save PNG.";
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return (
      (smaller ? "Smaller copy ready." : "Crop copied.") + " PNG · " + size
    );
  } catch {
    return "Could not copy. Keep the editor focused and retry, or save the PNG.";
  }
}
