import { z } from "zod";
import type { Scope } from "./scope";
import { reference, type Tools } from "../domain/tools";

const coordinate = z.number().int().min(0).max(1000);
const crop = z.strictObject({
  left: coordinate,
  top: coordinate,
  right: coordinate,
  bottom: coordinate,
});

async function encode(source: string, region: z.infer<typeof crop> | null) {
  const bitmap = await createImageBitmap(await (await fetch(source)).blob());
  try {
    const { left, top, right, bottom } = region ?? {
      left: 0,
      top: 0,
      right: 1000,
      bottom: 1000,
    };
    const w = (bitmap.width * (right - left)) / 1000,
      h = (bitmap.height * (bottom - top)) / 1000;
    for (const limit of [2048, 1440, 1024, 768]) {
      const scale = Math.min(1, limit / Math.max(w, h));
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(w * scale)),
        Math.max(1, Math.round(h * scale)),
      );
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Cannot render the screenshot.");
      ctx.drawImage(
        bitmap,
        (bitmap.width * left) / 1000,
        (bitmap.height * top) / 1000,
        w,
        h,
        0,
        0,
        canvas.width,
        canvas.height,
      );
      const blob = await canvas.convertToBlob({
        type: "image/jpeg",
        quality: 0.89,
      });
      if (blob.size > 280000) continue;
      const imageUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") resolve(reader.result);
          else reject(Error("Image encoding failed."));
        };
        reader.onerror = () => {
          reject(Error("Image encoding failed."));
        };
        reader.readAsDataURL(blob);
      });
      return {
        ok: true as const,
        data: { width: canvas.width, height: canvas.height, crop: region },
        imageUrl,
      };
    }
    throw Error("Request a smaller crop.");
  } finally {
    bitmap.close();
  }
}

export function addVisualTool(
  tools: Tools,
  scope: Scope,
  identity: (ref: string) => Promise<unknown>,
  ask?: (host: string, signal: AbortSignal) => Promise<boolean>,
) {
  let remaining = 4;
  let prompted = false;
  tools.add({
    group: "Page",
    name: "page_screenshot",
    access: "read",
    schema: z.strictObject({ tab: reference, crop: crop.nullable() }),
    description:
      "Send the active web page’s visible pixels to the model for a requested visual task. Use null crop first. For tiny text crop with edges in thousandths of the viewport from top left. May include sensitive visible information.",
    async run({ tab, crop }, { signal }) {
      if (crop && (crop.left >= crop.right || crop.top >= crop.bottom))
        throw Error("Invalid crop edges.");
      const target = await scope.resolve(tab, true);
      if (!target.active || (target.splitViewId ?? -1) >= 0)
        throw Error("Select the intended page in a single, active tab first.");
      if (remaining <= 0)
        throw Error("Screenshot limit reached for this turn.");
      remaining--;
      let changed = false;
      const onActivation = (info: chrome.tabs.OnActivatedInfo) => {
        if (info.windowId === target.windowId) changed = true;
      };
      async function check() {
        await identity(tab);
        const current = await scope.resolve(tab, true);
        signal.throwIfAborted();
        if (changed || !current.active || (current.splitViewId ?? -1) >= 0)
          throw Error("Active page changed. Screenshot discarded.");
      }
      chrome.tabs.onActivated.addListener(onActivation);
      try {
        await check();
        async function capture(): Promise<string> {
          try {
            return await chrome.tabs.captureVisibleTab(target.windowId, {
              format: "png",
            });
          } catch (error) {
            const reason = error instanceof Error ? error.message : "";
            if (/MAX_CAPTURE|quota/i.test(reason))
              throw Error("Capture busy. Wait a second before retrying.");
            if (!/activeTab|all_urls|permission/i.test(reason))
              throw Error(
                "Chrome could not capture the visible page. " +
                  reason.slice(0, 140),
              );
            if (!ask || prompted)
              throw Error(
                "Screenshot permission unavailable. Do not retry this turn. Grant access to all sites in Site access.",
              );
            await check();
            prompted = true;
            if (!(await ask(new URL(target.url ?? "").hostname, signal)))
              throw Error("Screenshot skipped. Do not ask again this turn.");
            await check();
            return capture();
          }
        }
        const pixels = await capture();
        await check();
        const result = await encode(pixels, crop);
        await check();
        return result;
      } finally {
        chrome.tabs.onActivated.removeListener(onActivation);
      }
    },
  });
}
