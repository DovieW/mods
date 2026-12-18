import { chromium, type ConnectOverCDPTransport } from "playwright-core";
import { exit, stdout } from "node:process";
import { nativeFrames, record, sendNative } from "./protocol";

// A virtual CDP root backed by exactly one authorized top-level target.
// Never enumerate Chrome, open a port or attach to another frame or worker.
const sid = "active";
const allowed = new Set([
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
]);
const ignored = new Set([
  "Target.setAutoAttach",
  "Network.enable",
  "Log.enable",
  "Page.setLifecycleEventsEnabled",
  "Runtime.runIfWaitingForDebugger",
  "Runtime.addBinding",
  "Page.setInterceptFileChooserDialog",
]);
const events = new Set([
  "Runtime.executionContextCreated",
  "Runtime.executionContextDestroyed",
  "Runtime.executionContextsCleared",
]);
const frames = nativeFrames();
function bridge(frameId: string, major: number) {
  let closed = false;
  const pending = new Set<number>();
  const transport: ConnectOverCDPTransport = {
    send(raw: object) {
      queueMicrotask(() => {
        if (closed) return;
        const { id, method, sessionId, params } = record(raw);
        if (typeof id !== "number" || typeof method !== "string") {
          transport.close();
          return;
        }
        const reply = (result: object = {}) =>
          transport.onmessage?.({ id, sessionId, result });
        const reject = () =>
          transport.onmessage?.({
            id,
            sessionId,
            error: { message: "Outside the authorized tab", code: -32000 },
          });
        if (!sessionId) {
          if (method === "Browser.getVersion")
            return reply({
              product: "Chrome/" + String(major) + ".0.0.0",
              userAgent: "Chrome/" + String(major) + ".0.0.0",
              protocolVersion: "1.3",
              revision: "0",
              jsVersion: "1",
            });
          if (method === "Target.getTargetInfo")
            return reply({
              targetInfo: {
                targetId: "browser",
                type: "browser",
                url: "",
                title: "",
                attached: true,
                canAccessOpener: false,
              },
            });
          if (method === "Target.setAutoAttach") {
            if (record(params).autoAttach)
              transport.onmessage?.({
                method: "Target.attachedToTarget",
                params: {
                  sessionId: sid,
                  waitingForDebugger: false,
                  targetInfo: {
                    type: "page",
                    targetId: frameId,
                    url: "https://tab.invalid/",
                    title: "",
                    attached: true,
                    canAccessOpener: false,
                    browserContextId: "tab",
                  },
                },
              });
            return reply();
          }
          if (method === "Target.getTargets") return reply({ targetInfos: [] });
          if (method === "Target.getBrowserContexts")
            return reply({ browserContextIds: [] });
          return reject();
        }
        if (sessionId !== sid) return reject();
        if (ignored.has(method)) return reply();
        let command = method;
        let parameters = params ?? {};
        if (method === "Page.addScriptToEvaluateOnNewDocument") {
          const { source, worldName } = record(params);
          if (source !== "" || typeof worldName !== "string") return reject();
          command = "Page.createIsolatedWorld";
          parameters = { worldName, frameId };
        }
        if (!allowed.has(command) || pending.size >= 32) return reject();
        pending.add(id);
        sendNative({
          event: "command",
          id,
          method: command,
          params: parameters,
        });
      });
    },
    close() {
      if (!closed) {
        closed = true;
        transport.onclose?.();
      }
    },
  };
  async function receive() {
    try {
      for await (const message of frames) {
        if (closed || message.action === "stop") break;
        if (
          message.action === "response" &&
          typeof message.id === "number" &&
          pending.delete(message.id)
        ) {
          transport.onmessage?.({
            sessionId: sid,
            id: message.id,
            ...(message.ok === true
              ? { result: message.result ?? {} }
              : {
                  error: {
                    message: "Unavailable in selected document",
                    code: -32000,
                  },
                }),
          });
        } else if (
          message.action === "event" &&
          typeof message.method === "string" &&
          events.has(message.method)
        ) {
          transport.onmessage?.({
            sessionId: sid,
            method: message.method,
            params: message.params,
          });
        } else break;
      }
    } finally {
      transport.close();
    }
  }
  return { transport, receive };
}
async function perform() {
  sendNative({ event: "ready", protocol: 1 });
  const first = await frames.next();
  if (first.done) throw Error();
  const { action, operation, marker, frameId, major } = first.value;
  if (
    action !== "start" ||
    typeof marker !== "string" ||
    !/^[0-9a-f-]{36}$/.test(marker) ||
    typeof frameId !== "string" ||
    !/^[0-9A-Fa-f]{16,64}$/.test(frameId) ||
    typeof major !== "number" ||
    !Number.isInteger(major) ||
    major < 120 ||
    major > 999
  )
    throw Error();
  if (
    operation !== "hover" &&
    operation !== "click" &&
    operation !== "scroll_into_view" &&
    operation !== "wait_visible"
  )
    throw Error();
  const { transport, receive } = bridge(frameId, major);
  void receive().catch(() => {
    transport.close();
  });
  const browser = await chromium.connectOverCDP(transport, {
    noDefaults: true,
    timeout: 3000,
  });
  try {
    const pages = browser.contexts().flatMap((context) => context.pages());
    if (pages.length !== 1 || !pages[0]) throw Error();
    const locator = pages[0].locator(
      `[data-browser-mods-playwright="${marker}"]`,
    );
    const timeout = 3500;
    switch (operation) {
      case "wait_visible":
        await locator.waitFor({ state: "visible", timeout });
        break;
      case "hover":
        await locator.hover({ timeout });
        break;
      case "scroll_into_view":
        await locator.scrollIntoViewIfNeeded({ timeout });
        break;
      case "click":
        await locator.click({ timeout, noWaitAfter: true });
        break;
    }
  } finally {
    await browser.close();
  }
}
let ended = false;
function finish(ok: boolean) {
  if (ended) return;
  ended = true;
  sendNative({ event: "done", ok });
  stdout.end(() => exit(0));
}
setTimeout(() => {
  finish(false);
}, 10000);
void perform().then(
  () => {
    finish(true);
  },
  () => {
    finish(false);
  },
);
