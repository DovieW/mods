import {
  fullPageRequest,
  type Mark,
} from "../../../contracts/full-page-messages";
import type { Tab } from "../../../contracts/browser";
import type { ScreenshotLabelStyle } from "../../../core/clipboard/screenshot-label";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { listenerScope } from "../../../platform/chrome/listeners";
import {
  fullPageCropPage,
  fullPagePopupKey,
  limits,
  type CaptureMode,
  type CaptureOutput,
  type CapturePanel,
  type CropBox,
} from "../../../contracts/full-page-screenshot";
import { createFullPageEngine } from "./full-page-engine";
import { compactPng } from "./png-size";
import { composeImage } from "./full-page-image";
import { noticeKey, noticeTime } from "../../../platform/storage/overlay-times";
import { removeCapturePanel, queueCapturePanel } from "./full-page-panel";
import {
  pruneCaptures,
  readCapture,
  removeCapture,
  saveCapture,
  saveExport,
} from "./full-page-store";
import { stampScreenshot } from "./screenshot-stamp";
import type { createClipboard } from "./runtime";

type SourceTab = Pick<Tab, "id" | "url" | "windowId" | "incognito">;

type Result = {
  id: string;
  source: { tab: SourceTab; documentId?: string };
  at: number;
  phase: "ready" | "retry";
  editor?: number;
  path?: string;
};
type Reply = {
  ready?: boolean;
  status: string;
  printDialog?: boolean;
  copyPath?: boolean;
};
type Scope = ReturnType<typeof listenerScope>;
const expiryPrefix = "mods.full-page.expire.";
const resultKey = (id: string) => "mods.full-page.result." + id;
const downloadPrefix = "mods.full-page.download.";
const downloadKey = (id: number) => `${downloadPrefix}${id}`;
type OwnedDownload = {
  capture: string;
  blob: string;
  copyPath: boolean;
  at: number;
};

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function createFullPage(
  chrome: BrowserPort,
  clipboard: ReturnType<typeof createClipboard>,
  readSettings: () => Promise<
    {
      fullPageMode: CaptureMode;
      fullPageOutput: CaptureOutput;
      disabled: string[];
    } & ScreenshotLabelStyle
  >,
) {
  const engine = createFullPageEngine(chrome);
  const { session } = chrome.storage;
  let active:
    { id: string; source: Result["source"]; cancel: () => void } | undefined;
  let busy = false;
  const downloadsInFlight = new Set<number>();
  const downloadReplies = new Map<number, (reply: Reply) => void>();
  const editorTabs = new Map<number, string>();
  const editorTabsKey = "mods.full-page.editors";
  const downloadScope = listenerScope();
  const clipboardPort = clipboard.offscreen;

  async function getResult(id: string) {
    const key = resultKey(id);
    const value = (await session.get(key))[key] as Result | undefined;
    if (
      !value ||
      (value.editor === undefined &&
        Date.now() - value.at >= limits.retentionMs)
    )
      return undefined;
    return value;
  }
  async function setResult(result: Result) {
    await session.set({ [resultKey(result.id)]: result });
  }
  async function deleteResult(id: string) {
    await chrome.alarms.clear(expiryPrefix + id);
    await session.remove(resultKey(id));
    await removeCapture(id);
  }
  async function prune() {
    const values = await session.get(null);
    const keep = new Set<string>();
    const keys: string[] = [];
    const results = Object.entries(values).flatMap(([key, value]) =>
      key.startsWith(resultKey("")) ? [[key, value as Result] as const] : [],
    );
    results.sort((a, b) => b[1].at - a[1].at);
    let unopened = 0;
    let open = 0;
    for (const [key, result] of results) {
      const openEditor =
        result.editor !== undefined &&
        (await chrome.tabs.get(result.editor).then(
          (tab) => tab.url === editorUrl(result.id),
          () => false,
        ));
      if (openEditor) open++;
      if (
        openEditor ||
        (Date.now() - result.at < limits.retentionMs && unopened++ < 2)
      )
        keep.add(result.id);
      else keys.push(key);
    }
    for (const [key, value] of Object.entries(values)) {
      if (!key.startsWith(downloadPrefix)) continue;
      const download = value as OwnedDownload;
      if (Date.now() - download.at < limits.retentionMs)
        keep.add(download.blob);
    }
    if (keys.length) await session.remove(keys);
    await pruneCaptures(keep);
    return open;
  }
  function editorUrl(id: string) {
    return chrome.runtime.getURL(fullPageCropPage) + "#" + id;
  }
  async function sameDocument(source: Result["source"], requireActive = false) {
    const current = await chrome.tabs.get(source.tab.id);
    if (
      current.windowId !== source.tab.windowId ||
      current.url !== source.tab.url ||
      current.incognito !== source.tab.incognito ||
      current.pendingUrl ||
      current.discarded ||
      (requireActive && !current.active)
    )
      throw Error("The original page changed or was closed.");
    if (source.documentId) {
      const [frame] = await engine.execute(source, () => true);
      if (frame?.documentId !== source.documentId)
        throw Error("The original page changed or was closed.");
    }
    return current;
  }
  async function show(source: Result["source"], panel: CapturePanel) {
    try {
      const values = await chrome.storage.local
        .get(noticeKey)
        .catch(() => ({ [noticeKey]: undefined }));
      const settings = values[noticeKey];
      if (panel.phase === "progress") {
        if (
          settings &&
          typeof settings === "object" &&
          "progress" in settings &&
          settings.progress === false
        )
          return;
      } else {
        panel.seconds = noticeTime(
          settings,
          panel.phase === "ready" ? "capture" : "captureError",
        );
        if (!panel.seconds) {
          await engine.execute(source, removeCapturePanel).catch(() => {});
          return;
        }
      }
      const [frame] = await engine.execute(source, queueCapturePanel, panel);
      if (frame?.documentId) {
        await chrome.scripting.executeScript({
          target: { tabId: source.tab.id, documentIds: [frame.documentId] },
          files: ["capture-panel.js"],
          injectImmediately: true,
        });
        return;
      }
    } catch {
      // Chrome can deny injection on protected pages.
    }
    if (panel.phase === "progress") return;
    const [tab] = await chrome.tabs.query({
      active: true,
      windowId: source.tab.windowId,
    });
    if (
      tab?.id !== source.tab.id ||
      tab.url !== source.tab.url ||
      tab.incognito !== source.tab.incognito
    )
      return;
    await session.set({
      [fullPagePopupKey]: { ...panel, tab: tab.id, at: Date.now() },
    });
    await chrome.action.openPopup({ windowId: tab.windowId }).catch(() => {});
  }
  function saveEditors() {
    return session.set({ [editorTabsKey]: Object.fromEntries(editorTabs) });
  }
  async function openEditor(result: Result) {
    if (
      result.editor !== undefined &&
      (await chrome.tabs.get(result.editor).then(
        (tab) => tab.url === editorUrl(result.id),
        () => false,
      ))
    ) {
      await chrome.tabs.update(result.editor, { active: true });
      return;
    }
    const tab = await chrome.tabs.get(result.source.tab.id);
    const editor = await chrome.tabs.create({
      windowId: tab.windowId,
      index: tab.index + 1,
      url: editorUrl(result.id),
    });
    result.editor = editor.id;
    editorTabs.set(editor.id, result.id);
    await Promise.all([setResult(result), saveEditors()]);
  }
  async function copyBlob(original: Blob) {
    const blob = await compactPng(original);
    if (blob.size > limits.clipboardBytes)
      throw Error("The image is too large for the clipboard.");
    const id = crypto.randomUUID();
    await saveExport(id, blob);
    try {
      await clipboardPort("full-page-copy", { id });
    } finally {
      await removeCapture(id).catch(() => {});
    }
  }

  async function capture(tab: Tab, mode: CaptureMode, output: CaptureOutput) {
    const id = crypto.randomUUID();
    const source: Result["source"] = {
      tab: {
        id: tab.id,
        url: tab.url,
        windowId: tab.windowId,
        incognito: tab.incognito,
      },
    };
    if (active || busy) {
      if (active?.source.tab.id === tab.id) return;
      await show(source, {
        id,
        phase: "error",
        status: "A full-page screenshot action is already running.",
      });
      return;
    }
    const url = URL.parse(tab.url);
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      tab.incognito ||
      url.hostname === "chromewebstore.google.com" ||
      (url.hostname === "chrome.google.com" &&
        url.pathname.startsWith("/webstore"))
    ) {
      await show(source, {
        id,
        phase: "error",
        status: tab.incognito
          ? "Full-page screenshots are unavailable in Incognito."
          : "Chrome does not allow full-page capture on this page.",
      });
      return;
    }
    const signal = new AbortController();
    function abort() {
      signal.abort();
    }
    function tabUpdated(id: number, change: chrome.tabs.OnUpdatedInfo) {
      if (
        id === tab.id &&
        (change.status === "loading" ||
          change.url !== undefined ||
          change.discarded)
      )
        abort();
    }
    let scrolling = mode === "scroll";
    function tabActivated(info: chrome.tabs.OnActivatedInfo) {
      if (scrolling && info.windowId === tab.windowId && info.tabId !== tab.id)
        abort();
    }
    function tabRemoved(id: number) {
      if (id === tab.id) abort();
    }
    function focusChanged(id: number) {
      if (
        scrolling &&
        id !== tab.windowId &&
        id !== chrome.windows.WINDOW_ID_NONE
      )
        abort();
    }
    active = { id, source, cancel: abort };
    chrome.tabs.onUpdated.addListener(tabUpdated);
    chrome.tabs.onActivated.addListener(tabActivated);
    chrome.tabs.onRemoved.addListener(tabRemoved);
    chrome.windows.onFocusChanged.addListener(focusChanged);
    const timeout = setTimeout(abort, 120_000);
    const check = async () => {
      if (signal.signal.aborted) throw Error("Full-page capture canceled.");
      const current = await chrome.tabs.get(tab.id);
      if (
        !current.active ||
        current.pendingUrl ||
        current.url !== tab.url ||
        current.windowId !== tab.windowId
      )
        throw Error("The active page changed during capture.");
    };
    try {
      if ((await prune()) >= 3)
        throw Error("Close a crop editor before starting another capture.");
      await check();
      await engine.execute(source, removeCapturePanel).catch(() => {});
      const layout = await engine.measure(source);
      scrolling ||= layout.nested || (mode === "auto" && layout.lazy);
      const stitch = async () => {
        scrolling = true;
        await check();
        await show(source, {
          id,
          phase: "progress",
          status: layout.nested
            ? "Capturing the scrollable panel…"
            : "Scrolling and capturing the full page…",
        });
        return engine.scroll(source, check);
      };
      const image = scrolling
        ? await stitch()
        : await engine.fast(source, check, layout).catch((error: unknown) => {
            if (mode !== "auto" || signal.signal.aborted) throw error;
            return stitch();
          });
      const detail = `${image.width} × ${image.height} px · ${layout.nested ? "Scroll and stitch · Main panel" : scrolling ? "Scroll and stitch" : "Fast"}`;
      await check();
      const result: Result = { id, source, at: Date.now(), phase: "ready" };
      await saveCapture(id, image);
      await setResult(result);
      await chrome.alarms.create(expiryPrefix + id, {
        when: result.at + limits.retentionMs,
      });
      let status = "Full-page screenshot captured.";
      let copied = false;
      if (output !== "editor") {
        if (
          image.width * image.height <= limits.clipboardPixels &&
          Math.max(image.width, image.height) <= limits.canvasSide
        ) {
          try {
            const settings = await readSettings();
            const png =
              image.tiles.length === 1 ? image.tiles[0]?.blob : undefined;
            const full =
              png ??
              (await composeImage(image, {
                x: 0,
                y: 0,
                width: image.width,
                height: image.height,
              }));
            const url = new URL(tab.url);
            url.username = "";
            url.password = "";
            const label =
              url.href.length > settings.screenshotLabelMaxLength
                ? url.href.slice(0, settings.screenshotLabelMaxLength - 1) + "…"
                : url.href;
            const final = await stampScreenshot(full, label, settings);
            await check();
            await copyBlob(final);
            copied = true;
            status = "Full-page screenshot copied.";
          } catch (error) {
            if (signal.signal.aborted) throw error;
            status =
              "Copy failed. Open the crop editor to copy a smaller PNG or save the full PDF.";
          }
        } else {
          status =
            "Full page captured. Open the crop editor to copy a smaller image or save the full PDF.";
        }
      }
      if (output === "editor") await openEditor(result);
      else if (output !== "quiet" || !copied)
        await show(source, { id, phase: "ready", status, detail });
      else {
        await deleteResult(id);
        await engine.execute(source, removeCapturePanel).catch(() => {});
      }
    } catch (error) {
      const retry = mode === "fast" && !scrolling && !signal.signal.aborted;
      await deleteResult(id).catch(() => {});
      if (retry) {
        const at = Date.now();
        await setResult({ id, source, at, phase: "retry" });
        await chrome.alarms.create(expiryPrefix + id, {
          when: at + limits.retentionMs,
        });
      }
      await show(source, {
        id,
        phase: retry ? "retry" : "error",
        status: signal.signal.aborted
          ? "Full-page capture canceled."
          : errorMessage(error, "Could not capture the full page."),
      });
    } finally {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(tabUpdated);
      chrome.tabs.onActivated.removeListener(tabActivated);
      chrome.tabs.onRemoved.removeListener(tabRemoved);
      chrome.windows.onFocusChanged.removeListener(focusChanged);
      active = undefined;
    }
  }

  async function finishDownload(id: number) {
    if (downloadsInFlight.has(id)) return;
    downloadsInFlight.add(id);
    const key = downloadKey(id);
    try {
      const owned = (await session.get(key))[key] as OwnedDownload | undefined;
      if (!owned) return;
      const [item] = await chrome.downloads.search({ id });
      if (item?.state === "in_progress") return;
      let reply: Reply = { status: "Save canceled or interrupted." };
      if (item?.state === "complete") {
        reply = { status: owned.copyPath ? "PDF saved." : "PNG saved." };
        if (owned.copyPath && item.filename) {
          const result = await getResult(owned.capture);
          if (result) await setResult({ ...result, path: item.filename });
          try {
            await clipboardPort("copy-url", { text: item.filename });
            reply = { status: "PDF saved and its path copied." };
          } catch {
            reply = {
              status: "PDF saved. Path: " + item.filename,
              copyPath: !!result,
            };
          }
        }
      }
      await session.remove(key);
      await clipboardPort("full-page-release", { id: owned.blob }).catch(
        () => {},
      );
      if (owned.blob !== owned.capture)
        await removeCapture(owned.blob).catch(() => {});
      downloadReplies.get(id)?.(reply);
      downloadReplies.delete(id);
    } finally {
      downloadsInFlight.delete(id);
    }
  }

  async function printPdf(result: Result) {
    await sameDocument(result.source);
    return engine.attach(result.source.tab, async (target) => {
      await sameDocument(result.source);
      const response = (await chrome.debugger.sendCommand(
        target,
        "Page.printToPDF",
        {
          transferMode: "ReturnAsStream",
          printBackground: true,
          preferCSSPageSize: true,
        },
      )) as { stream: string };
      const handle = response.stream;
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const part = (await chrome.debugger.sendCommand(target, "IO.read", {
            handle,
            size: 512 * 1024,
          })) as {
            data: string;
            base64Encoded?: boolean;
            eof: boolean;
          };
          const block = part.base64Encoded
            ? Uint8Array.from(atob(part.data), (character) =>
                character.charCodeAt(0),
              )
            : new TextEncoder().encode(part.data);
          bytes += block.byteLength;
          if (bytes > limits.captureBytes)
            throw Error("The exported PDF is too large.");
          chunks.push(block);
          if (part.eof) break;
        }
        await sameDocument(result.source);
        return new Blob(chunks, { type: "application/pdf" });
      } finally {
        await chrome.debugger
          .sendCommand(target, "IO.close", { handle })
          .catch(() => {});
      }
    });
  }

  async function authorize(
    sender: chrome.runtime.MessageSender,
    id: string,
    source: Result["source"],
    editor?: number,
  ) {
    if (sender.id !== chrome.runtime.id) return false;
    if (
      sender.url === editorUrl(id) &&
      sender.tab?.id === editor &&
      editor !== undefined
    )
      return true;
    if (
      sender.tab?.id === source.tab.id &&
      sender.frameId === 0 &&
      sender.documentId === source.documentId &&
      sender.tab.incognito === source.tab.incognito
    )
      return true;
    if (sender.url !== chrome.runtime.getURL("popup.html")) return false;
    const [tab] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    return (
      tab?.id === source.tab.id &&
      tab.url === source.tab.url &&
      tab.incognito === source.tab.incognito
    );
  }
  async function exportDownload(
    result: Result,
    kind: "screenshot-pdf" | "print-pdf" | "save-crop",
    crop?: CropBox,
    marks?: Mark[],
  ): Promise<Reply> {
    const pdf = kind !== "save-crop";
    let exportId = result.id;
    if (kind !== "screenshot-pdf") {
      exportId = crypto.randomUUID();
      const image =
        kind === "save-crop" ? await readCapture(result.id) : undefined;
      const blob =
        kind === "print-pdf"
          ? await printPdf(result)
          : image && crop
            ? await compactPng(await composeImage(image, crop, false, marks))
            : undefined;
      if (!blob) throw Error("This screenshot expired.");
      await saveExport(exportId, blob);
    }
    let id: number;
    try {
      const response = await clipboardPort(
        kind === "screenshot-pdf" ? "full-page-pdf" : "full-page-export-url",
        { id: exportId },
      );
      if (
        !("url" in response) ||
        typeof response.url !== "string" ||
        !response.url.startsWith("blob:" + chrome.runtime.getURL(""))
      )
        throw Error("Could not create the download.");
      const name = new URL(result.source.tab.url).hostname.replace(
        /[^\w.-]/g,
        "_",
      );
      id = await chrome.downloads.download({
        url: response.url,
        filename: name + (pdf ? "-full-page.pdf" : "-crop.png"),
        saveAs: true,
        conflictAction: "uniquify",
      });
    } catch (error) {
      await clipboardPort("full-page-release", { id: exportId }).catch(
        () => {},
      );
      if (exportId !== result.id) await removeCapture(exportId).catch(() => {});
      if (error instanceof Error && /cancel/i.test(error.message))
        return { status: "Save canceled." };
      throw error;
    }
    return new Promise<Reply>((resolve, reject) => {
      downloadReplies.set(id, resolve);
      void session
        .set({
          [downloadKey(id)]: {
            capture: result.id,
            blob: exportId,
            copyPath: pdf,
            at: Date.now(),
          } satisfies OwnedDownload,
        })
        .then(() => finishDownload(id))
        .catch((error: unknown) => {
          downloadReplies.delete(id);
          reject(
            error instanceof Error
              ? error
              : Error("Could not confirm the download."),
          );
        });
    });
  }

  async function handle(
    request: ReturnType<typeof fullPageRequest.parse>,
    sender: chrome.runtime.MessageSender,
  ): Promise<Reply> {
    const { id, action, crop } = request;
    if (
      action === "cancel" &&
      active?.id === id &&
      (await authorize(sender, id, active.source))
    ) {
      active.cancel();
      return { status: "Canceling…" };
    }
    const result = await getResult(id);
    if (!result || !(await authorize(sender, id, result.source, result.editor)))
      return {
        status: "This screenshot expired or is no longer available here.",
      };
    if (action === "retry" && result.phase === "retry") {
      const tab = await sameDocument(result.source, true);
      await deleteResult(id);
      void capture(tab, "scroll", "actions").catch(() => {});
      return { status: "Starting scroll and stitch…" };
    }
    if (result.phase !== "ready")
      return { status: "This screenshot is unavailable." };
    if (action === "editor") {
      await openEditor(result);
      return { status: "Crop editor opened." };
    }
    if (action === "copy-path" && result.path) {
      await clipboardPort("copy-url", { text: result.path });
      return { status: "PDF path copied." };
    }
    if (action === "print-dialog") {
      await sameDocument(result.source);
      await engine.execute(result.source, () => {
        window.print();
      });
      return { status: "Chrome print dialog opened." };
    }
    if (sender.url === editorUrl(id) && action === "prepare-crop" && crop)
      return { ready: true, status: "Ready to copy." };
    if (
      sender.url === editorUrl(id) &&
      (action === "copy-crop" || action === "copy-smaller") &&
      crop
    ) {
      const image = await readCapture(id);
      if (!image) return { status: "This screenshot expired." };
      await copyBlob(
        await composeImage(
          image,
          crop,
          action === "copy-smaller",
          request.marks,
        ),
      );
      return { status: "Crop copied." };
    }
    if (
      action !== "screenshot-pdf" &&
      action !== "print-pdf" &&
      !(action === "save-crop" && crop && sender.url === editorUrl(id))
    )
      return { status: "This action is unavailable." };
    if (active || busy)
      return { status: "A screenshot action is already running." };
    busy = true;
    try {
      const permission: chrome.permissions.Permissions = {
        permissions: ["downloads"],
      };
      const granted =
        (await chrome.permissions.contains(permission)) ||
        (await chrome.permissions.request(permission).catch(() => false));
      if (!granted)
        return {
          status:
            "Open Download access in Screenshots settings, allow PDF and PNG downloads, then try again.",
        };
      watchDownloads();
      try {
        return await exportDownload(result, action, crop, request.marks);
      } catch (error) {
        if (action === "print-pdf") {
          const canPrint = await sameDocument(result.source).then(
            () => true,
            () => false,
          );
          return {
            status: canPrint
              ? "Chrome could not export the print layout."
              : "The original page is no longer open. Save the screenshot appearance instead.",
            printDialog: canPrint,
          };
        }
        throw error;
      }
    } finally {
      busy = false;
    }
  }

  function watchDownloads() {
    downloadScope.dispose();
    const downloads = (chrome as Partial<BrowserPort>).downloads;
    if (!downloads) return;
    downloadScope.listen(downloads.onChanged, (delta) => {
      if (delta.state) void finishDownload(delta.id).catch(() => {});
    });
  }

  function register(scope: Scope) {
    scope.listen(chrome.runtime.onMessage, (raw: unknown, sender, respond) => {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("type" in raw) ||
        raw.type !== "mods.full-page"
      )
        return false;
      const parsed = fullPageRequest.safeParse(raw);
      if (!parsed.success || sender.id !== chrome.runtime.id) return false;
      void handle(parsed.data, sender).then(respond, (error: unknown) => {
        respond({
          status: errorMessage(error, "The screenshot action failed."),
        });
      });
      return true;
    });
    watchDownloads();
    scope.listen(chrome.permissions.onAdded, watchDownloads);
    scope.listen(chrome.permissions.onRemoved, watchDownloads);
    scope.listen(chrome.tabs.onRemoved, (id) => {
      if (!editorTabs.has(id)) return;
      const captureId = editorTabs.get(id);
      if (!captureId) return;
      editorTabs.delete(id);
      void deleteResult(captureId)
        .then(saveEditors)
        .catch(() => {});
    });
    void session
      .get(editorTabsKey)
      .then((data) => {
        const saved = data[editorTabsKey] as Record<string, string> | undefined;
        for (const [tabId, captureId] of Object.entries(saved ?? {}))
          if (!editorTabs.has(Number(tabId)))
            editorTabs.set(Number(tabId), captureId);
      })
      .catch(() => {});
    scope.listen(chrome.alarms.onAlarm, (alarm) => {
      if (!alarm.name.startsWith(expiryPrefix)) return;
      const id = alarm.name.slice(expiryPrefix.length);
      void getResult(id)
        .then(async (result) => {
          if (!result) await deleteResult(id);
        })
        .catch(() => {});
    });
    scope.listen(chrome.runtime.onStartup, () => {
      void prune().catch(() => {});
    });
  }

  return {
    register,
    dispose: () => {
      downloadScope.dispose();
    },
    async run(tab: Tab, method?: CaptureMode) {
      const settings = await readSettings();
      if (settings.disabled.includes("Clipboard")) return;
      void capture(
        tab,
        method ?? settings.fullPageMode,
        method ? "actions" : settings.fullPageOutput,
      ).catch(() => {});
    },
  };
}
