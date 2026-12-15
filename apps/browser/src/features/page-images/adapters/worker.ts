import type { CommandHandler } from "../../../contracts/browser";
import { commandError } from "../../../core/actions/errors";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { galleryKey, type ImageGallery, type PageImage } from "./gallery";

async function scanPageImages(expectedUrl: string) {
  if (location.href !== expectedUrl) return;
  const found = new Map<string, PageImage>();
  let length = 0;
  let limited = false;
  const add = (raw: string, label: string, width = 0, height = 0) => {
    const url = URL.parse(raw, document.baseURI);
    if (
      !url ||
      !(
        /^https?:$/.test(url.protocol) || /^blob:|^data:image\//i.test(url.href)
      )
    )
      return;
    if (url.username || url.password) return;
    if (found.has(url.href)) return;
    if (found.size >= 500 || length + url.href.length > 1_500_000) {
      limited = true;
      return;
    }
    found.set(url.href, {
      url: url.href,
      label: label.trim().slice(0, 250),
      width,
      height,
    });
    length += url.href.length;
  };
  // Read CSS assets in batches so a large page does not monopolize its UI thread.
  const nodes = document.createTreeWalker(
    document.documentElement,
    NodeFilter.SHOW_ELEMENT,
  );
  let node: Node | null;
  let inspected = 0;
  while ((node = nodes.nextNode())) {
    if (++inspected > 8_000) {
      limited = true;
      break;
    }
    if (!(node instanceof Element)) continue;
    if (node instanceof HTMLImageElement) {
      const url =
        node.currentSrc ||
        node.getAttribute("src") ||
        node.srcset.split(",")[0]?.trim().split(/\s+/)[0];
      if (url) add(url, node.alt, node.naturalWidth, node.naturalHeight);
    }
    const background = getComputedStyle(node).backgroundImage;
    for (const match of background.matchAll(/url\("([^"]+)"\)/g))
      if (match[1]) add(match[1], "");
    if (inspected % 400 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (location.href !== expectedUrl) return;
    }
  }
  return {
    title: document.title.trim().slice(0, 300),
    images: [...found.values()],
    limited,
  };
}

export function createPageImages(
  chrome: Pick<BrowserPort, "tabs" | "scripting" | "runtime" | "storage">,
): CommandHandler {
  return async ({ active, window }, _granted, source) => {
    if (
      !active ||
      source?.id !== active.id ||
      active.url !== source.url ||
      source.windowId !== window.id ||
      active.pendingUrl ||
      active.incognito ||
      !/^https?:/.test(active.url)
    )
      throw commandError("page_images_tab");
    const [frame] = await chrome.scripting
      .executeScript({
        target: { tabId: active.id },
        func: scanPageImages,
        args: [active.url],
      })
      .catch(() => {
        throw commandError("page_images_access");
      });
    const current = await chrome.tabs.get(active.id);
    if (
      !frame?.result ||
      !frame.documentId ||
      !current.active ||
      current.url !== active.url ||
      current.pendingUrl ||
      current.incognito
    )
      throw commandError("page_images_tab");
    const gallery: ImageGallery = {
      ...frame.result,
      id: crypto.randomUUID(),
      tabId: active.id,
      documentId: frame.documentId,
      pageUrl: active.url,
    };
    await chrome.storage.session.set({ [galleryKey]: gallery });
    try {
      await chrome.tabs.create({
        windowId: window.id,
        index: active.index + 1,
        url: chrome.runtime.getURL("page-images.html") + "#" + gallery.id,
      });
    } catch {
      await chrome.storage.session.remove(galleryKey);
      throw commandError("page_images_open");
    }
  };
}
