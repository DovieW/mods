import type { ImageGallery, PageImage } from "./gallery";

const maxFile = 10 * 1024 * 1024;
const maxBatch = 40 * 1024 * 1024;
const copyableTypes =
  /^image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)$/i;

async function readInPage(url: string, pageUrl: string, limit: number) {
  if (
    location.href !== pageUrl ||
    !(url.startsWith("blob:") || new URL(url).origin === location.origin)
  )
    return;
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const type = response.headers.get("content-type")?.split(";")[0] ?? "";
  if (!response.ok || !/^image\//i.test(type) || !response.body) return;
  const reader = response.body.getReader();
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) return;
      pieces.push(new Uint8Array(value));
    }
    const file = new Blob(pieces, { type });
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") resolve(reader.result);
        else reject(Error());
      };
      reader.onerror = () => {
        reject(Error());
      };
      reader.readAsDataURL(file);
    });
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function readImage(
  gallery: ImageGallery,
  image: PageImage,
  limit: number,
) {
  let url = image.url;
  if (
    url.startsWith("blob:") ||
    new URL(url).origin === new URL(gallery.pageUrl).origin
  ) {
    try {
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId: gallery.tabId, documentIds: [gallery.documentId] },
        func: readInPage,
        args: [url, gallery.pageUrl, limit],
      });
      url = frame?.result || url;
    } catch {
      // Public or independently granted image hosts may still serve the image.
    }
  }
  const response = await fetch(url, {
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(10_000),
  });
  const type = response.headers.get("content-type")?.split(";")[0] ?? "";
  if (!response.ok || !copyableTypes.test(type) || !response.body)
    throw Error();
  const reader = response.body.getReader();
  let size = 0;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw Error();
      parts.push(new Uint8Array(value));
    }
    if (!size) throw Error();
    return new Blob(parts, { type });
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function png(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(Error());
    }, "image/png");
  });
}

async function paint(blob: Blob, draw: (image: ImageBitmap) => void) {
  const image = await createImageBitmap(blob);
  try {
    draw(image);
  } finally {
    image.close();
  }
}

async function toPng(blob: Blob) {
  if (blob.type === "image/png") return blob;
  const canvas = document.createElement("canvas");
  await paint(blob, (image) => {
    if (image.width * image.height > 30_000_000) throw Error();
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d")?.drawImage(image, 0, 0);
  });
  return png(canvas);
}

async function contactSheet(files: Blob[]) {
  const columns = Math.min(10, Math.ceil(Math.sqrt(files.length)));
  const cell = 150;
  const canvas = document.createElement("canvas");
  canvas.width = columns * cell;
  const context = canvas.getContext("2d");
  if (!context) throw Error();
  canvas.height = Math.ceil(files.length / columns) * cell;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  let filled = 0;
  for (const file of files) {
    await paint(file, (image) => {
      const scale = Math.min(
        1,
        (cell - 12) / Math.max(image.width, image.height),
      );
      const width = image.width * scale;
      const height = image.height * scale;
      const x = (filled % columns) * cell + (cell - width) / 2;
      const y = Math.floor(filled / columns) * cell + (cell - height) / 2;
      context.drawImage(image, x, y, width, height);
      filled++;
    }).catch(() => {});
  }
  return { image: await png(canvas), filled };
}

function dataUrl(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(Error());
    };
    reader.onerror = () => {
      reject(Error());
    };
    reader.readAsDataURL(file);
  });
}

export async function copyImages(
  gallery: ImageGallery,
  images: PageImage[],
  sheet: boolean,
) {
  const files: Blob[] = [];
  const failedOrigins = new Set<string>();
  let remaining = maxBatch;
  // Reuse bounded batches and preserve the order of assets on the page.
  for (let index = 0; index < images.length && remaining > 0; index += 4) {
    const limit = Math.min(maxFile, remaining);
    const prepared = await Promise.all(
      images.slice(index, index + 4).map(async (image) => {
        try {
          const blob = await readImage(gallery, image, limit);
          return blob.type === "image/svg+xml" ? await toPng(blob) : blob;
        } catch {
          if (/^https?:/.test(image.url))
            failedOrigins.add(new URL(image.url).origin + "/*");
          return undefined;
        }
      }),
    );
    for (const file of prepared) {
      if (!file || file.size > remaining) continue;
      files.push(file);
      remaining -= file.size;
    }
  }
  const copied = sheet ? await writeSheet(files) : await writeImages(files);
  const origins: string[] = [];
  for (const origin of failedOrigins)
    if (!(await chrome.permissions.contains({ origins: [origin] })))
      origins.push(origin);
  return { copied, skipped: images.length - copied, origins };
}

async function writeSheet(files: Blob[]) {
  if (!files.length) return 0;
  const { image, filled } = await contactSheet(files);
  if (!filled) return 0;
  await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
  return filled;
}

async function writeImages(files: Blob[]) {
  const [first] = files;
  if (!first) return 0;
  if (files.length === 1) {
    const image = await toPng(first);
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": image }),
    ]);
  } else {
    const urls = await Promise.all(files.map(dataUrl));
    const html = new Blob([urls.map((url) => `<img src="${url}">`).join("")], {
      type: "text/html",
    });
    await navigator.clipboard.write([new ClipboardItem({ "text/html": html })]);
  }
  return files.length;
}

export function allowImageHosts(origins: string[]) {
  return chrome.permissions.request({ origins });
}
