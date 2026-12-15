import { limits } from "../../../contracts/full-page-screenshot";

export function pngSize(bytes: number) {
  return bytes < 1024 ** 2
    ? String(Math.ceil(bytes / 1024)) + " KiB"
    : (bytes / 1024 ** 2).toFixed(2) + " MiB";
}

// Only for canvas-generated PNGs. Preserve the filtered scanlines, color
// profile and other chunks. PNG stores a single zlib stream across IDATs.
export async function compactPng(png: Blob) {
  if (png.size <= limits.clipboardBytes) return png;
  try {
    const view = new DataView(await png.arrayBuffer());
    const parts: Blob[] = [];
    let first = 0;
    let end = 8;
    while (end + 12 <= view.byteLength) {
      const length = view.getUint32(end);
      const next = end + 12 + length;
      if (next > view.byteLength) return png;
      if (view.getUint32(end + 4) === 0x49444154) {
        if (!first) first = end;
        parts.push(png.slice(end + 8, next - 4));
      } else if (first) break;
      end = next;
    }
    if (!first) return png;
    const compressed = new Blob(parts)
      .stream()
      .pipeThrough(new DecompressionStream("deflate"))
      .pipeThrough(new CompressionStream("deflate"));
    const data = new Uint8Array(await new Response(compressed).arrayBuffer());
    if (data.length + 12 >= end - first) return png;
    const header = new DataView(new ArrayBuffer(8));
    header.setUint32(0, data.length);
    header.setUint32(4, 0x49444154);
    const table = new Uint32Array(256);
    for (let index = 0; index < 256; index++) {
      let value = index;
      for (let bit = 0; bit < 8; bit++)
        value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
      table[index] = value;
    }
    let crc = 0xffffffff;
    for (const bytes of [new Uint8Array(header.buffer, 4), data]) {
      for (const byte of bytes)
        crc = (crc >>> 8) ^ (table[(crc ^ byte) & 255] ?? 0);
    }
    const checksum = new DataView(new ArrayBuffer(4));
    checksum.setUint32(0, ~crc);
    return new Blob(
      [png.slice(0, first), header, data, checksum, png.slice(end)],
      { type: "image/png" },
    );
  } catch {
    return png;
  }
}
