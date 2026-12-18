import { z } from "zod";
import { aiHost, aiPermission } from "../../../platform/chrome/ai-helper";

const frameTree = z.object({
  frameTree: z.object({
    frame: z.object({ id: z.string(), loaderId: z.string(), url: z.string() }),
  }),
});
const command = z.object({
  event: z.literal("command"),
  id: z.number().int(),
  method: z.enum([
    "Page.enable",
    "Page.getFrameTree",
    "Page.createIsolatedWorld",
    "Runtime.enable",
    "Runtime.evaluate",
    "Runtime.callFunctionOn",
    "Runtime.releaseObject",
    "DOM.describeNode",
    "DOM.resolveNode",
    "DOM.getContentQuads",
    "DOM.scrollIntoViewIfNeeded",
    "Input.dispatchMouseEvent",
  ]),
  params: z.record(z.string(), z.unknown()),
});
const event = z.object({
  context: z.object({
    id: z.number().int(),
    name: z.string(),
    uniqueId: z.string().optional(),
    auxData: z.object({ frameId: z.string() }),
  }),
});
const mouse = z.object({
  x: z.number(),
  y: z.number(),
  type: z.enum(["mouseMoved", "mousePressed", "mouseReleased"]),
  button: z.enum(["left", "none"]).optional(),
  modifiers: z.literal(0).optional(),
  clickCount: z.number().int().min(0).max(1).optional(),
});
type Options = {
  id: number;
  url: string;
  documentId: string;
  signal: AbortSignal;
  action: "hover" | "click" | "scroll_into_view" | "wait_visible";
  mark: (
    stage: "mark" | "verify",
    marker: string,
    point?: { x: number; y: number },
  ) => Promise<void>;
};
const missing =
  "Desktop Mods with Playwright is unavailable. Use ordinary page tools instead.";
const changed =
  "The target or access changed. Verify the page before retrying.";

// The only source of CDP requests is the pinned, registered native companion.
// No model-supplied CDP or script strings cross this boundary. Only a temporary
// marker and one fixed action are sent to the driver. Never share an attachment.
export async function runPlaywright({
  id,
  url,
  documentId,
  signal,
  action,
  mark,
}: Options) {
  if (!(await chrome.permissions.contains(aiPermission))) throw Error(missing);
  signal.throwIfAborted();
  const tab = await chrome.tabs.get(id);
  if (!tab.active || tab.incognito || tab.pendingUrl || tab.url !== url)
    throw Error(changed);
  const port = chrome.runtime.connectNative(aiHost);
  const target = { tabId: id };
  const marker = crypto.randomUUID();
  const world = "mods-action-" + marker;
  const done = Promise.withResolvers<undefined>();
  const ready = Promise.withResolvers<undefined>();
  let attached = false,
    marked = false,
    closed = false,
    started = false,
    handshake = false;
  let frameId = "",
    loader = "",
    count = 0;
  let pressed = false,
    released = false;
  const stopped = () => closed;
  const didRelease = () => released;
  const contexts = new Set<number>();
  const objects = new Set<string>();
  const nodes = new Set<number>();
  function stop(message: string) {
    if (closed) return;
    closed = true;
    const error = Error(
      pressed
        ? "Click may have been sent. Verify the result and do not repeat it."
        : message,
    );
    if (!handshake) ready.reject(error);
    done.reject(error);
  }
  function abort() {
    stop(changed);
  }
  function disconnect() {
    const unavailable = chrome.runtime.lastError?.message;
    stop(
      started || !unavailable
        ? "Playwright disconnected. Check the page."
        : missing,
    );
  }
  function active(info: chrome.tabs.OnActivatedInfo) {
    if (info.windowId === tab.windowId && info.tabId !== id) abort();
  }
  function moved(tabId: number) {
    if (tabId === id) abort();
  }
  function navigation(tabId: number, change: chrome.tabs.OnUpdatedInfo) {
    if (
      tabId === id &&
      (change.status === "loading" || change.url || change.discarded)
    )
      abort();
  }
  function detached(source: chrome.debugger.Debuggee) {
    if (source.tabId === id) {
      attached = false;
      abort();
    }
  }
  function send(payload: object) {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      disconnect();
    }
  }
  function observe(
    source: chrome.debugger.DebuggerSession,
    method: string,
    params?: object,
  ) {
    if (closed || !started || source.tabId !== id || source.sessionId) return;
    if (method === "Runtime.executionContextsCleared") {
      abort();
      return;
    }
    if (method !== "Runtime.executionContextCreated") return;
    const parsed = event.safeParse(params);
    if (!parsed.success) return;
    const context = parsed.data.context;
    if (context.auxData.frameId !== frameId) return;
    const main = context.name === world;
    if (
      !main &&
      !/^__playwright_utility_world_page@[a-f0-9]+$/.test(context.name)
    )
      return;
    contexts.add(context.id);
    send({
      action: "event",
      method,
      params: {
        context: {
          ...context,
          origin: "https://tab.invalid",
          name: main ? "" : context.name,
          auxData: {
            frameId,
            isDefault: main,
            type: main ? "default" : "isolated",
          },
        },
      },
    });
  }
  async function dispatch({
    id: requestId,
    method,
    params,
  }: z.infer<typeof command>) {
    signal.throwIfAborted();
    if (closed || !started || ++count > 180) throw Error(changed);
    let result: object | undefined;
    let parameters = params;
    if (method === "Page.getFrameTree") {
      result = {
        frameTree: {
          frame: {
            id: frameId,
            loaderId: loader,
            url: "https://tab.invalid/",
            securityOrigin: "https://tab.invalid",
            mimeType: "text/html",
          },
        },
      };
    } else {
      if (method === "Page.createIsolatedWorld") {
        if (
          params.frameId !== frameId ||
          typeof params.worldName !== "string" ||
          !/^__playwright_utility_world_page@[a-f0-9]+$/.test(params.worldName)
        )
          throw Error(changed);
        parameters = { frameId, worldName: params.worldName };
      }
      if (
        method === "Runtime.evaluate" ||
        method === "Runtime.callFunctionOn"
      ) {
        const ctx = params.contextId ?? params.executionContextId;
        if (
          !(typeof ctx === "number" && contexts.has(ctx)) &&
          !(typeof params.objectId === "string" && objects.has(params.objectId))
        )
          throw Error(changed);
        parameters = { ...params, userGesture: false };
      }
      if (method === "DOM.resolveNode") {
        const { backendNodeId, executionContextId } = params;
        if (
          typeof backendNodeId !== "number" ||
          !nodes.has(backendNodeId) ||
          typeof executionContextId !== "number" ||
          !contexts.has(executionContextId)
        )
          throw Error(changed);
        parameters = { backendNodeId, executionContextId };
      } else if (
        method === "Runtime.releaseObject" ||
        method.startsWith("DOM.")
      ) {
        if (
          typeof params.objectId !== "string" ||
          !objects.has(params.objectId)
        )
          throw Error(changed);
        if (method === "Runtime.releaseObject") objects.delete(params.objectId);
        if (method === "DOM.describeNode")
          parameters = { objectId: params.objectId, depth: 0 };
        if (method === "DOM.scrollIntoViewIfNeeded")
          await mark("verify", marker);
      }
      if (method === "Input.dispatchMouseEvent") {
        const point = mouse.parse(params);
        if ((action !== "hover" && action !== "click") || released)
          throw Error(changed);
        if (
          point.type === "mousePressed" &&
          (action !== "click" || pressed || point.button !== "left")
        )
          throw Error(changed);
        if (
          point.type === "mouseReleased" &&
          (!pressed || point.button !== "left")
        )
          throw Error(changed);
        await mark("verify", marker, { x: point.x, y: point.y });
        if (point.type === "mousePressed") pressed = true;
        if (point.type === "mouseReleased") released = true;
      }
      signal.throwIfAborted();
      if (stopped()) throw Error(changed);
      result = await chrome.debugger.sendCommand(target, method, parameters);
      if (method === "DOM.describeNode") {
        const { node } = z
          .object({
            node: z.object({
              backendNodeId: z.number().int(),
              nodeType: z.literal(1),
            }),
          })
          .parse(result);
        nodes.add(node.backendNodeId);
        result = { node };
      } else if (method === "DOM.resolveNode") {
        const { object } = z
          .object({
            object: z.object({
              objectId: z.string(),
              type: z.literal("object"),
              subtype: z.literal("node"),
            }),
          })
          .parse(result);
        objects.add(object.objectId);
        result = { object };
      }
      if (
        method === "Runtime.evaluate" ||
        method === "Runtime.callFunctionOn"
      ) {
        const remote = z
          .object({ result: z.object({ objectId: z.string().optional() }) })
          .safeParse(result);
        if (remote.success && remote.data.result.objectId)
          objects.add(remote.data.result.objectId);
      }
    }
    send({ action: "response", ok: true, id: requestId, result: result ?? {} });
  }
  // Playwright pipelines move, down and up. Preserve their order across
  // asynchronous document and hit-target checks.
  let mouseQueue = Promise.resolve();
  function message(raw: unknown) {
    if (closed) return;
    if (
      !handshake &&
      z
        .object({ event: z.literal("ready"), protocol: z.literal(1) })
        .safeParse(raw).success
    ) {
      handshake = true;
      ready.resolve(undefined);
      return;
    }
    if (!started) {
      stop(missing);
      return;
    }
    const completion = z
      .object({ event: z.literal("done"), ok: z.boolean() })
      .safeParse(raw);
    if (completion.success) {
      if (completion.data.ok && (action !== "click" || released)) {
        closed = true;
        done.resolve(undefined);
      } else
        stop(
          "Playwright could not complete this step. Inspect the selected control.",
        );
      return;
    }
    const parsed = command.safeParse(raw);
    if (!parsed.success) {
      abort();
      return;
    }
    if (parsed.data.method === "Input.dispatchMouseEvent") {
      mouseQueue = mouseQueue.then(() => dispatch(parsed.data)).catch(abort);
    } else void dispatch(parsed.data).catch(abort);
  }
  const timer = setTimeout(() => {
    stop("Playwright timed out. Check the page before retrying.");
  }, 12000);
  void done.promise.catch(() => {});
  port.onMessage.addListener(message);
  port.onDisconnect.addListener(disconnect);
  signal.addEventListener("abort", abort, { once: true });
  chrome.tabs.onActivated.addListener(active);
  chrome.tabs.onUpdated.addListener(navigation);
  chrome.tabs.onDetached.addListener(moved);
  chrome.tabs.onRemoved.addListener(moved);
  chrome.debugger.onDetach.addListener(detached);
  chrome.debugger.onEvent.addListener(observe);
  try {
    send({ action: "browser-playwright", protocol: 1 });
    await ready.promise;
    if (stopped()) throw Error(changed);
    await chrome.debugger.attach(target, "1.3").catch(() => {
      throw Error(
        "Close competing DevTools sessions before using this action.",
      );
    });
    attached = true;
    const {
      frameTree: { frame },
    } = frameTree.parse(
      await chrome.debugger.sendCommand(target, "Page.getFrameTree"),
    );
    if (frame.url.split("#")[0] !== url.split("#")[0] || stopped())
      throw Error(changed);
    frameId = frame.id;
    loader = frame.loaderId;
    await chrome.debugger.sendCommand(target, "Page.createIsolatedWorld", {
      frameId,
      worldName: world,
    });
    await mark("mark", marker);
    marked = true;
    if (stopped()) throw Error(changed);
    started = true;
    send({
      action: "start",
      operation: action,
      marker,
      frameId,
      major: Number(navigator.userAgent.match(/Chrome\/(\d+)/)?.[1] ?? 120),
    });
    await done.promise;
    return {
      completed: true,
      action,
      ...(didRelease() ? { clicked: true } : {}),
    };
  } finally {
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    chrome.tabs.onActivated.removeListener(active);
    chrome.tabs.onUpdated.removeListener(navigation);
    chrome.tabs.onDetached.removeListener(moved);
    chrome.tabs.onRemoved.removeListener(moved);
    chrome.debugger.onDetach.removeListener(detached);
    chrome.debugger.onEvent.removeListener(observe);
    port.disconnect();
    if (attached) await chrome.debugger.detach(target).catch(() => {});
    if (marked)
      await chrome.scripting
        .executeScript({
          target: { tabId: id, documentIds: [documentId] },
          func: (token: string) => {
            const attr = "data-browser-mods-playwright";
            for (const node of document.querySelectorAll(
              `[${attr}="${token}"]`,
            ))
              node.removeAttribute(attr);
          },
          args: [marker],
        })
        .catch(() => {});
  }
}
