import { scrollMetrics, moveViewport, restoreViewport } from "./scroll-target";
import { limits } from "../../../contracts/full-page-screenshot";
import { attachDebugger } from "../../../platform/chrome/debugger-session";
import type { Tab } from "../../../contracts/browser";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { PanelWindow } from "./full-page-panel";
import { canvas, decodeCapture } from "./full-page-image";
import type { CaptureTile, FullPageImage } from "./full-page-store";

type Owner = { tab: Pick<Tab, "id" | "windowId">; documentId?: string };
type Check = () => Promise<void>;
type PageMetrics = {
  cssContentSize: { width: number; height: number; x: number; y: number };
};

class ClippedViewport extends Error {}

function revealProgress() {
  const host = (window as PanelWindow).__modsFullPagePanel;
  if (host) host.style.opacity = "";
}

export function createFullPageEngine(chrome: BrowserPort) {
  function execute<Args extends unknown[], Result>(
    owner: Owner,
    func: (...args: Args) => Result,
    ...args: Args
  ) {
    return chrome.scripting.executeScript({
      target: owner.documentId
        ? { tabId: owner.tab.id, documentIds: [owner.documentId] }
        : { tabId: owner.tab.id },
      func,
      args,
    });
  }

  async function attach<T>(
    tab: Pick<Tab, "id">,
    job: (target: chrome.debugger.Debuggee) => Promise<T>,
  ) {
    const target = { tabId: tab.id };
    const attached = await attachDebugger(target);
    try {
      return await job(target);
    } finally {
      if (attached) await chrome.debugger.detach(target).catch(() => {});
    }
  }

  async function measure(owner: Owner, prepare = false) {
    const [source] = await execute(owner, scrollMetrics, prepare);
    if (!source?.result || !source.documentId)
      throw Error("Chrome cannot measure this page.");
    owner.documentId = source.documentId;
    if ("error" in source.result) throw Error(source.result.error);
    return source.result;
  }
  async function fast(
    owner: Owner,
    check: Check,
    layout: Awaited<ReturnType<typeof measure>>,
  ): Promise<FullPageImage> {
    // Lay out the capture grid in CSS coordinates, using an estimate of
    // the compositor scale to keep each request within the pixel budget.
    const zoom = await chrome.tabs.getZoom(owner.tab.id);
    const scale = layout.scale;
    const clipScale = zoom / scale;
    return attach(owner.tab, async (target) => {
      // Populate the compositor surface before requesting a clip that resizes
      // it. Layout metrics alone are available before the first complete paint.
      await check();
      await chrome.debugger.sendCommand(target, "Page.captureScreenshot", {
        format: "jpeg",
        quality: 1,
        optimizeForSpeed: true,
      });
      await check();
      const { cssContentSize: size } = (await chrome.debugger.sendCommand(
        target,
        "Page.getLayoutMetrics",
      )) as PageMetrics;
      if (
        layout.nested ||
        size.width + 1 < layout.width ||
        (layout.height > layout.viewportHeight &&
          size.height + 1 < layout.height)
      )
        throw Error(
          "Chrome returned only part of the document. Try scroll and stitch.",
        );
      const width = Math.ceil(size.width * scale);
      const height = Math.ceil(size.height * scale);
      validateSize(width, height);
      const tiles: CaptureTile[] = [];
      const stripWidth = Math.min(width, limits.canvasSide);
      const stripHeight =
        width * height <= limits.clipboardPixels &&
        height <= limits.canvasSide &&
        width <= limits.canvasSide
          ? height
          : Math.min(
              limits.canvasSide,
              Math.floor(limits.stripPixels / stripWidth),
            );
      let bytes = 0;
      let pixelRatio: number | undefined;
      let outputWidth = width;
      let outputHeight = height;
      for (let y = 0; y < height; y += stripHeight) {
        for (let x = 0; x < width; x += stripWidth) {
          await check();
          const w = Math.min(stripWidth, width - x);
          const h = Math.min(stripHeight, height - y);
          const reply = (await chrome.debugger.sendCommand(
            target,
            "Page.captureScreenshot",
            {
              format: "png",
              fromSurface: true,
              captureBeyondViewport: true,
              clip: {
                // The clip uses device-independent pixels. Layout metrics
                // are CSS pixels and need the browser zoom applied.
                x: size.x * zoom + x * clipScale,
                y: size.y * zoom + y * clipScale,
                width: w * clipScale,
                height: h * clipScale,
                scale: 1,
              },
            },
          )) as { data: string };
          const blob = await decodeCapture(reply.data);
          bytes += blob.size;
          if (bytes > limits.captureBytes)
            throw Error("This page exceeds the full-page capture size limit.");
          const natural = await pngDimensions(blob);
          if (pixelRatio === undefined) {
            // CDP uses the compositor's scale. Browser zoom or device
            // emulation can give JavaScript a different devicePixelRatio.
            pixelRatio = natural.width / w;
            outputWidth = Math.round(width * pixelRatio);
            outputHeight = Math.round(height * pixelRatio);
            validateSize(outputWidth, outputHeight);
          }
          const left = Math.round(x * pixelRatio);
          const top = Math.round(y * pixelRatio);
          const right = Math.round((x + w) * pixelRatio);
          const bottom = Math.round((y + h) * pixelRatio);
          tiles.push(
            await normalizeTile(
              blob,
              natural,
              left,
              top,
              right - left,
              bottom - top,
            ),
          );
        }
      }
      await check();
      const end = await measure(owner);
      if (
        end.nested ||
        end.height > layout.height + 1 ||
        end.width > layout.width + 1 ||
        (await chrome.tabs.getZoom(owner.tab.id)) !== zoom
      )
        throw Error("Content changed during capture. Try scroll and stitch.");
      return { width: outputWidth, height: outputHeight, tiles };
    });
  }

  async function scroll(owner: Owner, check: Check): Promise<FullPageImage> {
    try {
      return await stitch(owner, check);
    } catch (error) {
      if (!(error instanceof ClippedViewport)) throw error;
      await check();
      // If the browser cropped the visible surface, scaling each partial
      // image would silently skip rows. Retry with explicit viewport clips.
      return attach(owner.tab, async (target) => stitch(owner, check, target));
    }
  }

  async function stitch(
    owner: Owner,
    check: Check,
    targetTab?: chrome.debugger.Debuggee,
  ): Promise<FullPageImage> {
    const zoom = targetTab ? await chrome.tabs.getZoom(owner.tab.id) : 1;
    try {
      const metrics = await measure(owner, true);
      const { viewportWidth, viewportHeight, scale } = metrics;
      if (viewportWidth < 1 || viewportHeight < 1)
        throw Error("The page has no visible viewport.");
      const width = Math.ceil(metrics.width * scale);
      let height = Math.ceil(metrics.height * scale);
      validateSize(width, height);
      const tiles: CaptureTile[] = [];
      let bytes = 0;
      let nextGrab = 0;
      for (let top = 0; top < metrics.height;) {
        let bottom = metrics.height;
        for (let left = 0; left < metrics.width;) {
          const delay = nextGrab - Date.now();
          if (delay > 0)
            await new Promise((resolve) => setTimeout(resolve, delay));
          await check();
          const [moved] = await execute(owner, moveViewport, left, top);
          const point = moved?.result;
          if (!point)
            throw Error("The page changed its scroll layout during capture.");
          if (
            point.width !== metrics.width ||
            point.height < metrics.height ||
            point.scale !== scale ||
            point.viewportWidth !== viewportWidth ||
            point.viewportHeight < 1 ||
            point.offsetX < -1 ||
            point.offsetY < -1 ||
            point.offsetX + viewportWidth > point.bitmapWidth + 1 ||
            point.offsetY + point.viewportHeight > point.bitmapHeight + 1
          )
            throw Error(
              "The scrolling area changed during capture. Retry when the page is stable.",
            );
          if (point.height > metrics.height) {
            metrics.height = point.height;
            height = Math.ceil(metrics.height * scale);
            validateSize(width, height);
          }
          // Chrome can dismiss its debugger banner mid-capture, making the
          // viewport taller. Use the measured extent of this row. Horizontal
          // neighbors must still cover the whole height of the first tile.
          if (left === 0)
            bottom = Math.min(
              metrics.height,
              Math.floor(point.y + point.viewportHeight),
            );
          const right = Math.min(
            left + viewportWidth,
            metrics.width,
            Math.floor(point.x + point.viewportWidth),
          );
          if (
            right <= left ||
            bottom <= top ||
            point.x > left + 1 ||
            point.y > top + 1 ||
            point.x + point.viewportWidth < right - 1 ||
            point.y + point.viewportHeight < bottom - 1
          )
            throw Error("The page changed its scroll layout during capture.");
          await check();
          let capture: Blob;
          if (targetTab) {
            const reply = (await chrome.debugger.sendCommand(
              targetTab,
              "Page.captureScreenshot",
              {
                format: "png",
                fromSurface: true,
                captureBeyondViewport: true,
                clip: {
                  x: point.scrollX * zoom,
                  y: point.scrollY * zoom,
                  width: point.bitmapWidth * zoom,
                  height: point.bitmapHeight * zoom,
                  scale: 1,
                },
              },
            )) as { data: string };
            capture = await decodeCapture(reply.data);
          } else {
            nextGrab = Date.now() + 510;
            const url = await chrome.tabs.captureVisibleTab(
              owner.tab.windowId,
              { format: "png" },
            );
            capture = await (await fetch(url)).blob();
          }
          await check();
          await execute(owner, revealProgress);
          const bitmap = await createImageBitmap(capture);
          const x = Math.round(left * scale);
          const y = Math.round(top * scale);
          const w =
            (right === metrics.width ? width : Math.round(right * scale)) - x;
          const h =
            (bottom === metrics.height ? height : Math.round(bottom * scale)) -
            y;
          try {
            const ratioX = bitmap.width / point.bitmapWidth;
            const ratioY = bitmap.height / point.bitmapHeight;
            if (
              Math.abs(ratioX - ratioY) *
                Math.min(point.bitmapHeight, point.bitmapWidth) >
              2
            )
              throw new ClippedViewport(
                "Chrome cropped the visible area. Resize the window and try again.",
              );
            const sx = Math.max(0, (point.offsetX + left - point.x) * ratioX);
            const sy = Math.max(0, (point.offsetY + top - point.y) * ratioY);
            const { target, context } = canvas(w, h);
            context.drawImage(
              bitmap,
              sx,
              sy,
              (right - left) * ratioX,
              (bottom - top) * ratioY,
              0,
              0,
              w,
              h,
            );
            const blob = await target.convertToBlob({ type: "image/png" });
            bytes += blob.size;
            if (bytes > limits.captureBytes)
              throw Error(
                "This page exceeds the full-page capture size limit.",
              );
            tiles.push({ x, y, width: w, height: h, blob });
          } finally {
            bitmap.close();
          }
          left = right;
        }
        top = bottom;
      }
      const end = await measure(owner);
      if (
        end.height !== metrics.height ||
        end.nested !== metrics.nested ||
        end.width !== metrics.width ||
        end.scale !== scale
      )
        throw Error(
          "The page changed size during capture. Try again after it finishes loading.",
        );
      await check();
      return { width, height, tiles };
    } finally {
      await execute(owner, restoreViewport).catch(() => {});
    }
  }
  return { attach, execute, measure, fast, scroll };
}

function validateSize(width: number, height: number) {
  if (!(width > 0 && height > 0 && width * height <= limits.capturePixels))
    throw Error("This page exceeds the full-page capture size limit.");
}

async function pngDimensions(blob: Blob) {
  const header = new DataView(await blob.slice(0, 24).arrayBuffer());
  if (header.byteLength !== 24 || header.getUint32(0) !== 0x89504e47)
    throw Error("Chrome did not return a PNG screenshot.");
  return { width: header.getUint32(16), height: header.getUint32(20) };
}

async function normalizeTile(
  blob: Blob,
  natural: { width: number; height: number },
  x: number,
  y: number,
  width: number,
  height: number,
): Promise<CaptureTile> {
  if (
    width < 1 ||
    height < 1 ||
    Math.abs(natural.width - width) > 2 ||
    Math.abs(natural.height - height) > 2
  )
    throw Error(
      "Chrome returned an incomplete screenshot. Try scroll and stitch.",
    );
  if (natural.width === width && natural.height === height)
    return { x, y, width, height, blob };
  const bitmap = await createImageBitmap(blob);
  try {
    const { target, context } = canvas(width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    return {
      x,
      y,
      width,
      height,
      blob: await target.convertToBlob({ type: "image/png" }),
    };
  } finally {
    bitmap.close();
  }
}
