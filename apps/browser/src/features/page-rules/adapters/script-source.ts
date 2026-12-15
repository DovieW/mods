import { verifyScriptPage, type ScriptPage } from "./inspect";
import { sha256 } from "../../../platform/crypto/sha256";

export type ScriptRow =
  | { id: string; type: "inline"; index: number; fingerprint: string }
  | { id: string; type: "external"; url: string; fingerprint: "" };
const sourceLimit = 2 * 1024 * 1024;

export class ScriptSourceLimitError extends Error {
  constructor() {
    super("The script exceeds 2 MiB.");
  }
}

export function scriptOrigin(value: string) {
  const url = new URL(value);
  return `${url.protocol}//${url.hostname}/*`;
}

export async function readScriptSource(
  page: ScriptPage,
  documentId: string,
  row: ScriptRow,
  signal: AbortSignal,
) {
  await verifyScriptPage(page);
  signal.throwIfAborted();
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: page.id, documentIds: [documentId] },
    args: [page.url, row.type === "inline" ? row.index : 0, sourceLimit],
    func: (url: string, index: number, limit: number) => {
      if (location.href !== url) return null;
      if (!index) return "";
      const script = document.scripts.item(index - 1);
      if (!script || script.hasAttribute("src")) return null;
      const text = script.text;
      return text.length <= limit &&
        new TextEncoder().encode(text).length <= limit
        ? text
        : false;
    },
  });
  if (result?.result === false) throw new ScriptSourceLimitError();
  if (result?.result == null)
    throw Error("The script changed. Scan again to refresh the list.");
  let text = result.result;
  if (row.type === "external") {
    if (
      !(await chrome.permissions.contains({ origins: [scriptOrigin(row.url)] }))
    )
      throw Error("Allow access to the script host to retrieve the code.");
    const response = await fetch(row.url, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    const mime = response.headers.get("content-type") ?? "";
    if (
      !response.ok ||
      !response.body ||
      /^(?:text\/html|application\/(?:json|xml)|image\/)/i.test(mime)
    ) {
      void response.body?.cancel().catch(() => {});
      throw Error("The script host did not return JavaScript.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value.byteLength;
        if (total > sourceLimit) throw new ScriptSourceLimitError();
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (/^\s*</.test(text))
      throw Error("The script host did not return JavaScript.");
  }
  if (!text.trim()) throw Error("The script has no readable source.");
  const fingerprint = await sha256(text);
  if (row.fingerprint && row.fingerprint !== fingerprint)
    throw Error("The inline script changed. Scan again before explaining it.");
  await verifyScriptPage(page);
  signal.throwIfAborted();
  return { text, fingerprint };
}

export function watchScriptPage(source: ScriptPage, invalidate: () => void) {
  const update = (tab: number, change: chrome.tabs.OnUpdatedInfo) => {
    if (tab === source.id && (change.status === "loading" || change.url))
      invalidate();
  };
  const close = (tab: number) => {
    if (tab === source.id) invalidate();
  };
  chrome.tabs.onUpdated.addListener(update);
  chrome.tabs.onRemoved.addListener(close);
  return () => {
    chrome.tabs.onUpdated.removeListener(update);
    chrome.tabs.onRemoved.removeListener(close);
  };
}

export function hasScriptAccess(origin: string) {
  return chrome.permissions.contains({ origins: [origin] });
}

export function requestScriptAccess(origins: string[]) {
  return chrome.permissions.request({ origins });
}

export function watchScriptAccess(invalidate: () => void) {
  chrome.permissions.onRemoved.addListener(invalidate);
  return () => {
    chrome.permissions.onRemoved.removeListener(invalidate);
  };
}
