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

function scrollMetrics() {
  const root = document.scrollingElement ?? document.documentElement;
  return {
    x: window.scrollX,
    y: window.scrollY,
    width: Math.max(root.scrollWidth, document.documentElement.clientWidth),
    height: Math.max(root.scrollHeight, document.documentElement.clientHeight),
    viewportWidth: document.documentElement.clientWidth,
    viewportHeight: document.documentElement.clientHeight,
    scale: window.devicePixelRatio,
  };
}

async function moveViewport(x: number, y: number) {
  const host = (window as PanelWindow).__modsFullPagePanel;
  // Keep Cancel clickable while excluding the panel from the captured pixels.
  if (host) host.style.opacity = "0";
  window.scrollTo({ left: x, top: y, behavior: "instant" });
  await new Promise<void>((resolve) => setTimeout(resolve, 90));
  return {
    x: window.scrollX,
    y: window.scrollY,
    viewportWidth: document.documentElement.clientWidth,
    viewportHeight: document.documentElement.clientHeight,
    bitmapWidth: window.innerWidth,
    bitmapHeight: window.innerHeight,
  };
}

function restoreViewport(x: number, y: number) {
  window.scrollTo({ left: x, top: y, behavior: "instant" });
  const host = (window as PanelWindow).__modsFullPagePanel;
  if (host) host.style.opacity = "";
}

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

  async function fast(owner: Owner, check: Check): Promise<FullPageImage> {
    // Lay out the capture grid in CSS coordinates, using an estimate of
    // the compositor scale to keep each request within the pixel budget.
    const [[source], zoom] = await Promise.all([
      execute(owner, scrollMetrics),
      chrome.tabs.getZoom(owner.tab.id),
    ]);
    if (!source?.result || !source.documentId)
      throw Error("Chrome cannot capture this page.");
    owner.documentId = source.documentId;
    const scale = source.result.scale;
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
      return { width: outputWidth, height: outputHeight, tiles };
    });
  }

  async function scroll(owner: Owner, check: Check): Promise<FullPageImage> {
    const [source] = await execute(owner, scrollMetrics);
    if (!source?.result || !source.documentId)
      throw Error("Chrome cannot scroll this page.");
    owner.documentId = source.documentId;
    const metrics = source.result;
    const { viewportWidth, viewportHeight, scale } = metrics;
    if (viewportWidth < 1 || viewportHeight < 1)
      throw Error("The page has no visible viewport.");
    const width = Math.ceil(metrics.width * scale);
    const height = Math.ceil(metrics.height * scale);
    validateSize(width, height);
    const tiles: CaptureTile[] = [];
    let bytes = 0;
    let nextGrab = 0;
    try {
      for (let top = 0; top < metrics.height;) {
        let bottom = Math.min(top + viewportHeight, metrics.height);
        for (let left = 0; left < metrics.width;) {
          const delay = nextGrab - Date.now();
          if (delay > 0)
            await new Promise((resolve) => setTimeout(resolve, delay));
          await check();
          const [moved] = await execute(owner, moveViewport, left, top);
          const point = moved?.result;
          if (!point)
            throw Error("The page changed its scroll layout during capture.");
          if (left === 0)
            bottom = Math.min(
              bottom,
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
          nextGrab = Date.now() + 510;
          const url = await chrome.tabs.captureVisibleTab(owner.tab.windowId, {
            format: "png",
          });
          await check();
          await execute(owner, revealProgress);
          const bitmap = await createImageBitmap(
            await (await fetch(url)).blob(),
          );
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
            const sx = Math.max(0, (left - point.x) * ratioX);
            const sy = Math.max(0, (top - point.y) * ratioY);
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
      const [end] = await execute(owner, scrollMetrics);
      if (
        end?.result?.height !== metrics.height ||
        end.result.width !== metrics.width ||
        end.result.scale !== scale
      )
        throw Error(
          "The page changed size during capture. Try again after it finishes loading.",
        );
      await check();
      return { width, height, tiles };
    } finally {
      await execute(owner, restoreViewport, metrics.x, metrics.y).catch(
        () => {},
      );
    }
  }
  return { attach, execute, fast, scroll };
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
