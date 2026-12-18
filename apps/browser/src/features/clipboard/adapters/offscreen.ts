import { captureId } from "../../../contracts/full-page-messages";
import { readExport } from "./full-page-store";
import {
  parseScreenshotLabel,
  type ScreenshotLabelStyle,
} from "../../../core/clipboard/screenshot-label";
import { stampScreenshot, stitchScreenshots } from "./screenshot-stamp";
import { present } from "../../../core/present";
import {
  pageMarkdownLimits,
  pageMarkdownMessage,
  pageMetadataFields,
  type PageMarkdownSnapshot,
} from "../../../contracts/page-markdown";
import {
  MAX_SCREENSHOT_MESSAGE,
  PNG_DATA_PREFIX,
} from "../../../contracts/clipboard";

let releaseCopiedImage: (() => void) | undefined;
let imageCleanupTimer: ReturnType<typeof setTimeout> | undefined;

function clearCopiedImage() {
  clearTimeout(imageCleanupTimer);
  releaseCopiedImage?.();
  releaseCopiedImage = undefined;
}

export function copyText(text: string) {
  clearCopiedImage();
  // The offscreen document cannot use navigator.clipboard without focus.
  const field = document.getElementById(
    "clipboard",
  ) as HTMLTextAreaElement | null;
  if (!field) return false;
  try {
    field.value = text;
    field.select();
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.value = "";
    field.blur();
  }
}

function validPageSnapshots(raw: unknown): raw is PageMarkdownSnapshot[] {
  if (
    !Array.isArray(raw) ||
    !raw.length ||
    raw.length > pageMarkdownLimits.tabs
  )
    return false;
  let characters = 0;
  return raw.every((entry: unknown) => {
    if (!entry || typeof entry !== "object") return false;
    const page = entry as Record<string, unknown>;
    if (typeof page.html !== "string") return false;
    characters += page.html.length;
    return (
      characters <= pageMarkdownLimits.characters &&
      ["title", "url", "base", ...pageMetadataFields].every((field) => {
        const value = page[field];
        return typeof value === "string" && value.length <= 8_192;
      })
    );
  });
}

export function registerOffscreen() {
  chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
    if (!raw || typeof raw !== "object" || sender.tab) return false;
    const message = raw as {
      target?: unknown;
      type?: unknown;
      id?: unknown;
      dataUrl?: unknown;
      secondDataUrl?: unknown;
      secondUrl?: unknown;
      text?: unknown;
      url?: unknown;
      labelStyle?: unknown;
      snapshots?: unknown;
      format?: unknown;
    };
    if (message.target !== "offscreen" || sender.id !== chrome.runtime.id)
      return;
    if (message.type === pageMarkdownMessage) {
      if (sender.url !== chrome.runtime.getURL("background.js")) return false;
      const format =
        message.format === "text" || message.format === "full"
          ? message.format
          : "clean";
      const snapshots = message.snapshots;
      if (!validPageSnapshots(snapshots)) {
        respond({ ok: false });
        return false;
      }
      void import("./page-markdown-converter")
        .then(({ convertPages }) => ({
          ok: copyText(convertPages(snapshots, format)),
        }))
        .then(respond, () => {
          respond({ ok: false });
        });
      return true;
    }
    if (
      typeof message.type === "string" &&
      [
        "full-page-copy",
        "full-page-export-url",
        "full-page-pdf",
        "full-page-release",
      ].includes(message.type)
    ) {
      const parsed = captureId.safeParse(message.id);
      if (!parsed.success) return false;
      const id = parsed.data;
      if (message.type === "full-page-release") {
        releaseExport(id);
        respond({ ok: true });
        return;
      }
      void (async () => {
        if (message.type === "full-page-pdf") {
          const { screenshotPdf } = await import("./full-page-pdf");
          return { ok: true, url: exportUrl(id, await screenshotPdf(id)) };
        }
        const blob = await readExport(id);
        if (!blob) return { ok: false };
        return message.type === "full-page-copy"
          ? { ok: await copyImage(blob) }
          : { ok: true, url: exportUrl(id, blob) };
      })().then(respond, () => {
        respond({ ok: false });
      });
      return true;
    }
    if (message.type === "copy-image" || message.type === "prepare-image") {
      if (
        typeof message.dataUrl !== "string" ||
        !message.dataUrl.startsWith(PNG_DATA_PREFIX) ||
        (message.secondDataUrl !== undefined &&
          (typeof message.secondDataUrl !== "string" ||
            !message.secondDataUrl.startsWith(PNG_DATA_PREFIX) ||
            message.dataUrl.length + message.secondDataUrl.length >
              MAX_SCREENSHOT_MESSAGE))
      ) {
        respond({ ok: false });
        return;
      }
      const labelStyle = parseScreenshotLabel(message.labelStyle);
      const limit = labelStyle.screenshotLabelMaxLength;
      const url =
        typeof message.url === "string" ? message.url.slice(0, limit) : "";
      const secondUrl =
        typeof message.secondUrl === "string"
          ? message.secondUrl.slice(0, limit)
          : "";
      const image = screenshotBlob(
        message.dataUrl,
        url,
        message.secondDataUrl,
        secondUrl,
        labelStyle,
      );
      void (
        message.type === "prepare-image"
          ? image.then(encodeImage).then((dataUrl) => ({ ok: true, dataUrl }))
          : image.then(copyImage).then((ok) => ({ ok }))
      ).then(
        (result) => {
          respond(result);
        },
        () => {
          respond({ ok: false });
        },
      );
      return true;
    }
    if (
      message.type === "copy-root-domain" &&
      typeof message.url === "string" &&
      sender.url === chrome.runtime.getURL("background.js")
    ) {
      const address = URL.parse(message.url);
      if (
        !address ||
        !["http:", "https:"].includes(address.protocol) ||
        !address.hostname
      )
        return false;
      void import("tldts").then(
        ({ getDomain }) => {
          const host = address.hostname.replace(/\.$/, "");
          const domain = getDomain(host, { allowPrivateDomains: true }) ?? host;
          respond({ ok: copyText(domain) });
        },
        () => {
          respond({ ok: false });
        },
      );
      return true;
    }
    if (message.type === "copy-url" && typeof message.text === "string")
      respond({ ok: copyText(message.text) });
  });
}

async function screenshotBlob(
  dataUrl: string,
  url: string,
  secondDataUrl: string | undefined,
  secondUrl: string,
  labelStyle: ScreenshotLabelStyle,
) {
  const blob = await (await fetch(dataUrl)).blob();
  if (secondDataUrl)
    return stitchScreenshots(
      blob,
      await (await fetch(secondDataUrl)).blob(),
      url,
      secondUrl,
      labelStyle,
    );
  return url ? stampScreenshot(blob, url, labelStyle) : blob;
}

function encodeImage(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === "string" && result.length <= MAX_SCREENSHOT_MESSAGE)
        resolve(result);
      else reject(Error("Image exceeds the message limit."));
    };
    reader.onerror = () => {
      reject(Error("Image encoding failed."));
    };
    reader.readAsDataURL(blob);
  });
}

async function copyImage(image: Blob) {
  clearCopiedImage();
  let frame: HTMLIFrameElement | undefined;
  let objectUrl: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let copied = false;
  const release = () => {
    frame?.remove();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  };
  try {
    objectUrl = URL.createObjectURL(image);
    frame = document.createElement("iframe");
    const loaded = new Promise((resolve, reject) => {
      present(frame).onload = resolve;
      present(frame).onerror = () => {
        reject(new Error("Image load failed"));
      };
      timer = setTimeout(() => {
        reject(new Error("Image load timed out"));
      }, 5000);
    });
    frame.src = objectUrl;
    document.body.append(frame);
    await loaded;
    const imageDocument = frame.contentDocument;
    if (imageDocument?.contentType !== "image/png") return false;
    const bitmap = imageDocument.querySelector("img");
    if (!bitmap?.naturalWidth) return false;
    // Chromium uses the decoded pixels for the PNG but the src attribute
    // for extra URL and HTML clipboard formats. Keep the same image loaded
    // via srcset so clipboard managers never offer its temporary blob URL.
    bitmap.srcset = objectUrl;
    bitmap.removeAttribute("src");
    if (!bitmap.naturalWidth) return false;
    frame.contentWindow?.focus();
    imageDocument.getSelection()?.removeAllRanges();
    // Chromium's Copy command on an image document writes the actual bitmap.
    // A same-origin blob iframe lets it run here without stealing page focus.
    // Chromium bitmap copy needs the image-document clipboard path.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    copied = imageDocument.execCommand("copy");
    if (copied) {
      // The browser commits bitmap writes asynchronously. Retain the source
      // frame until the next copy or idle cleanup, rather than racing its IPC.
      releaseCopiedImage = release;
      imageCleanupTimer = setTimeout(clearCopiedImage, 30000);
    }
    return copied;
  } finally {
    clearTimeout(timer);
    if (!copied) release();
  }
}

const exportUrls = new Map<
  string,
  { url: string; timeout: ReturnType<typeof setTimeout> }
>();
function releaseExport(id: string) {
  const entry = exportUrls.get(id);
  if (!entry) return;
  URL.revokeObjectURL(entry.url);
  clearTimeout(entry.timeout);
  exportUrls.delete(id);
}
function exportUrl(id: string, blob: Blob) {
  releaseExport(id);
  const url = URL.createObjectURL(blob);
  const timeout = setTimeout(() => {
    releaseExport(id);
  }, 15 * 60_000);
  exportUrls.set(id, { url, timeout });
  return url;
}
