import { z } from "zod";
import { attachDebugger } from "../../../platform/chrome/debugger-session";

const frame = z.object({
  id: z.string(),
  loaderId: z.string(),
  url: z.string(),
  urlFragment: z.string().optional(),
});
const frameTree = z.object({ frameTree: z.object({ frame }) });
const contextEvent = z.object({
  context: z.object({
    id: z.number().int(),
    origin: z.string(),
    auxData: z.object({ frameId: z.string(), isDefault: z.boolean() }),
  }),
});
const scriptEvent = z.object({
  scriptId: z.string().max(32),
  executionContextId: z.number().int(),
  hash: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  length: z.number().int().nonnegative().optional(),
  url: z.string(),
  startLine: z.number().int().nonnegative(),
  startColumn: z.number().int().nonnegative(),
  hasSourceURL: z.boolean().optional(),
});
const requestEvent = z.object({
  requestId: z.string(),
  frameId: z.string(),
  loaderId: z.string(),
  type: z.string().max(32).optional(),
  request: z.object({ url: z.string() }),
  initiator: z.object({
    type: z.string().max(32),
    stack: z.object({ callFrames: z.array(z.unknown()) }).optional(),
  }),
});
const initiatorFrame = z.object({
  scriptId: z.string().max(32),
  lineNumber: z.number().int().nonnegative(),
  columnNumber: z.number().int().nonnegative(),
});
const responseEvent = z.object({
  requestId: z.string(),
  response: z.object({ status: z.number().int().min(100).max(599) }),
});
const failureEvent = z.object({ requestId: z.string() });
const limit = 48;
const captureMs = 3000;

function webOrigin(value: string) {
  const url = URL.parse(value);
  return url &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password
    ? url.origin
    : null;
}

export async function collectPageDiagnostics(
  tabId: number,
  address: string,
  network: boolean,
  signal: AbortSignal,
  checkDocument: () => Promise<void>,
) {
  const target = { tabId };
  const origin = webOrigin(address);
  if (!origin)
    throw Error("DevTools inspection requires an HTTP or HTTPS page.");
  const stop = new AbortController();
  const active = AbortSignal.any([signal, stop.signal]);
  const contexts = new Map<number, "default" | "isolated">();
  const scripts = new Map<
    string,
    {
      scriptId: string;
      contextId: number;
      sourceOrigin: string | null;
      startLine: number;
      startColumn: number;
      sha256: string | null;
      characters: number | null;
      hasSourceURL: boolean;
    }
  >();
  const requests = new Map<
    string,
    {
      destinationOrigin: string;
      resourceType: string | null;
      initiator: string;
      location: z.infer<typeof initiatorFrame> | null;
      status: number | null;
      failed: boolean;
    }
  >();
  let loaded: z.infer<typeof frame> | undefined;
  let attached = false;
  let shared = false;
  let scriptLimitReached = false;
  let requestLimitReached = false;

  function pageChanged() {
    stop.abort(Error("The inspected document changed. Start a new capture."));
  }
  function tabUpdated(id: number, change: chrome.tabs.OnUpdatedInfo) {
    if (
      id === tabId &&
      (change.url !== undefined || change.status === "loading")
    )
      pageChanged();
  }
  function detached(source: chrome.debugger.Debuggee) {
    if (source.tabId !== tabId) return;
    attached = false;
    shared = false;
    stop.abort(Error("The Chrome debugger disconnected."));
  }
  function receive(
    source: chrome.debugger.Debuggee,
    method: string,
    params?: object,
  ) {
    if (source.tabId !== tabId || !loaded || active.aborted) return;
    if (method === "Runtime.executionContextsCleared") {
      pageChanged();
    } else if (method === "Runtime.executionContextCreated") {
      const parsed = contextEvent.safeParse(params);
      if (!parsed.success) return;
      const { id, auxData, origin: contextOrigin } = parsed.data.context;
      if (
        auxData.frameId === loaded.id &&
        webOrigin(contextOrigin) === origin &&
        contexts.size < limit
      ) {
        contexts.set(id, auxData.isDefault ? "default" : "isolated");
      }
    } else if (method === "Debugger.scriptParsed") {
      const parsed = scriptEvent.safeParse(params);
      if (!parsed.success || !contexts.has(parsed.data.executionContextId))
        return;
      if (scripts.size >= limit) {
        scriptLimitReached = true;
        return;
      }
      const data = parsed.data;
      scripts.set(data.scriptId, {
        scriptId: data.scriptId,
        contextId: data.executionContextId,
        sourceOrigin: webOrigin(data.url),
        startLine: data.startLine + 1,
        startColumn: data.startColumn + 1,
        sha256: data.hash ?? null,
        characters: data.length ?? null,
        hasSourceURL: data.hasSourceURL === true,
      });
    } else if (method === "Network.requestWillBeSent") {
      const parsed = requestEvent.safeParse(params);
      if (
        !parsed.success ||
        parsed.data.frameId !== loaded.id ||
        parsed.data.loaderId !== loaded.loaderId
      )
        return;
      const data = parsed.data;
      const destinationOrigin = webOrigin(data.request.url);
      if (!destinationOrigin) return;
      if (requests.size >= limit) {
        requestLimitReached = true;
        return;
      }
      const firstFrame = initiatorFrame.safeParse(
        data.initiator.stack?.callFrames[0],
      );
      requests.set(data.requestId, {
        destinationOrigin,
        resourceType: data.type ?? null,
        initiator: data.initiator.type,
        location:
          firstFrame.success && scripts.has(firstFrame.data.scriptId)
            ? {
                ...firstFrame.data,
                lineNumber: firstFrame.data.lineNumber + 1,
                columnNumber: firstFrame.data.columnNumber + 1,
              }
            : null,
        status: null,
        failed: false,
      });
    } else if (method === "Network.responseReceived") {
      const parsed = responseEvent.safeParse(params);
      if (!parsed.success) return;
      const row = requests.get(parsed.data.requestId);
      if (row) row.status = parsed.data.response.status;
    } else if (method === "Network.loadingFailed") {
      const parsed = failureEvent.safeParse(params);
      if (!parsed.success) return;
      const row = requests.get(parsed.data.requestId);
      if (row) row.failed = true;
    }
  }
  async function readFrame() {
    const parsed = frameTree.safeParse(
      await chrome.debugger.sendCommand(target, "Page.getFrameTree"),
    );
    const current = parsed.success ? parsed.data.frameTree.frame : undefined;
    if (!current || current.url + (current.urlFragment ?? "") !== address)
      throw Error("Could not verify the inspected document.");
    return current;
  }
  async function enable(
    method: "Runtime.enable" | "Debugger.enable" | "Network.enable",
  ) {
    active.throwIfAborted();
    await chrome.debugger.sendCommand(target, method);
    active.throwIfAborted();
  }
  function observe() {
    active.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
      function finish() {
        active.removeEventListener("abort", cancel);
        resolve();
      }
      function cancel() {
        clearTimeout(timer);
        const reason: unknown = active.reason;
        reject(
          reason instanceof Error ? reason : Error("Capture was canceled."),
        );
      }
      const timer = setTimeout(finish, captureMs);
      active.addEventListener("abort", cancel, { once: true });
    });
  }

  await checkDocument();
  active.throwIfAborted();
  chrome.tabs.onUpdated.addListener(tabUpdated);
  chrome.debugger.onDetach.addListener(detached);
  chrome.debugger.onEvent.addListener(receive);
  try {
    attached = await attachDebugger(target);
    shared = !attached;
    active.throwIfAborted();
    loaded = await readFrame();
    await checkDocument();
    await enable("Runtime.enable");
    await enable("Debugger.enable");
    if (network) {
      await enable("Network.enable");
      await observe();
    }
    const after = await readFrame();
    if (loaded.id !== after.id || loaded.loaderId !== after.loaderId)
      pageChanged();
    await checkDocument();
    active.throwIfAborted();
    return {
      origin,
      scope: "Same-origin execution contexts in the top-level frame",
      contexts: [...contexts].map(([id, world]) => ({ id, world })),
      parsedScripts: [...scripts.values()],
      scriptLimitReached,
      ...(network && {
        observedMilliseconds: captureMs,
        requests: [...requests.values()],
        requestLimitReached,
      }),
    };
  } finally {
    chrome.debugger.onEvent.removeListener(receive);
    chrome.debugger.onDetach.removeListener(detached);
    chrome.tabs.onUpdated.removeListener(tabUpdated);
    if (attached) await chrome.debugger.detach(target).catch(() => {});
    else if (shared) {
      for (const method of [
        "Network.disable",
        "Debugger.disable",
        "Runtime.disable",
      ])
        await chrome.debugger.sendCommand(target, method).catch(() => {});
    }
  }
}

export async function runDevToolsCommand(
  tabId: number,
  method: string,
  parameters: Record<string, unknown>,
  signal: AbortSignal,
  checkDocument: () => Promise<void>,
) {
  const target = { tabId };
  signal.throwIfAborted();
  await checkDocument();
  const attached = await attachDebugger(target);
  try {
    signal.throwIfAborted();
    await checkDocument();
    const result = await chrome.debugger.sendCommand(
      target,
      method,
      parameters,
    );
    return { result: result ?? {}, method };
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
  }
}
