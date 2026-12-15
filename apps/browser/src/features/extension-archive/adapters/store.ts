import { maxArchiveBytes } from "../domain/limits";

const updater = "https://clients2.google.com/service/update2/crx";
const contents = "https://clients2.googleusercontent.com";
const origins = [`${new URL(updater).origin}/*`, `${contents}/*`];

export function storeId(raw: string) {
  const url = URL.parse(raw.trim());
  if (
    !url ||
    url.protocol !== "https:" ||
    !["chromewebstore.google.com", "chrome.google.com"].includes(
      url.hostname,
    ) ||
    url.username ||
    url.password ||
    url.port
  )
    return;
  return /^\/(?:webstore\/)?detail\/(?:[^/]+\/)?([a-p]{32})\/?$/.exec(
    url.pathname,
  )?.[1];
}

export function allowStoreDownload() {
  return chrome.permissions.request({ origins });
}

export async function publishedArchive(id: string, signal: AbortSignal) {
  const version = /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1];
  if (!version || !/^[a-p]{32}$/.test(id))
    throw Error("Enter a Chrome Web Store listing URL.");
  const url = new URL(updater);
  url.search = new URLSearchParams({
    response: "redirect",
    prod: "chromecrx",
    prodversion: version,
    acceptformat: "crx2,crx3",
    x: `id=${id}&installsource=ondemand&uc`,
  }).toString();
  const response = await fetch(url, { credentials: "omit", signal });
  const final = URL.parse(response.url);
  if (
    !response.ok ||
    !response.body ||
    final?.origin !== contents ||
    !final.pathname.startsWith("/crx/")
  )
    throw Error(
      "The Store did not return a public package for this Chrome version. You can open a local CRX or ZIP.",
    );
  if (Number(response.headers.get("content-length")) > maxArchiveBytes) {
    await response.body.cancel();
    throw Error("The Store package exceeds 64 MB.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxArchiveBytes) {
        await reader.cancel();
        throw Error("The Store package exceeds 64 MB.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
