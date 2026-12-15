import { jsPDF } from "jspdf";
import { limits } from "../../../contracts/full-page-screenshot";
import { canvas } from "./full-page-image";
import { readCapture } from "./full-page-store";

export async function screenshotPdf(id: string) {
  const image = await readCapture(id);
  if (!image) throw Error("This screenshot expired.");
  const pdf = new jsPDF({ format: "letter", unit: "pt", compress: true });
  const margin = 24;
  const width = pdf.internal.pageSize.getWidth() - 2 * margin;
  const height = pdf.internal.pageSize.getHeight() - 2 * margin;
  const scale = width / image.width;
  const pageRows = Math.floor(height / scale);
  let page = 0;
  for (let y = 0; y < image.height; y += pageRows) {
    if (page++ > 0) pdf.addPage();
    const bottom = Math.min(image.height, y + pageRows);
    for (const tile of image.tiles) {
      const first = Math.max(y, tile.y);
      const last = Math.min(bottom, tile.y + tile.height);
      if (first >= last) continue;
      let bytes: Uint8Array;
      if (first === tile.y && last === tile.y + tile.height) {
        bytes = new Uint8Array(await tile.blob.arrayBuffer());
      } else {
        const bitmap = await createImageBitmap(tile.blob);
        try {
          const { target, context } = canvas(tile.width, last - first);
          context.drawImage(
            bitmap,
            0,
            first - tile.y,
            tile.width,
            last - first,
            0,
            0,
            tile.width,
            last - first,
          );
          bytes = new Uint8Array(
            await (
              await target.convertToBlob({ type: "image/png" })
            ).arrayBuffer(),
          );
        } finally {
          bitmap.close();
        }
      }
      pdf.addImage(
        bytes,
        "PNG",
        margin + tile.x * scale,
        margin + (first - y) * scale,
        tile.width * scale,
        (last - first) * scale,
        undefined,
        "FAST",
      );
    }
  }
  const blob = pdf.output("blob");
  if (blob.size > limits.captureBytes)
    throw Error("The exported PDF is too large.");
  return blob;
}
