import { httpUrl } from "../../../core/rules/scope";
import type { OptionsSourceTab } from "../../../contracts/options-source";

export type ScriptPage = OptionsSourceTab;

async function collectScripts(expectedUrl: string) {
  if (location.href !== expectedUrl) return null;
  const limit = 128;
  const urls = new Map<string, string[]>();
  const inline: {
    index: number;
    type: string;
    length: number;
    fingerprint: string;
    location: string;
  }[] = [];
  const hashes: Promise<void>[] = [];
  let inlineCount = 0;
  let remaining = 1_000_000;
  const encoder = new TextEncoder();
  function add(value: string, discovered: string) {
    if (urls.size > limit || !/^https?:\/\//i.test(value)) return;
    try {
      const url = new URL(value);
      url.hash = "";
      if (!url.username && !url.password && url.href.length <= 1024) {
        const labels = urls.get(url.href) ?? [];
        if (!labels.includes(discovered)) labels.push(discovered);
        urls.set(url.href, labels);
      }
    } catch {
      // A script element can contain an invalid URL.
    }
  }
  for (const [index, script] of Array.from(document.scripts).entries()) {
    if (script.hasAttribute("src")) {
      add(script.src, "Script tag");
      continue;
    }
    const type = script.type.trim().toLowerCase().split(";", 1)[0] ?? "";
    if (
      type &&
      type !== "module" &&
      !/^(?:application|text)\/(?:x-)?(?:java|ecma)script(?:1\.[0-5])?$/.test(
        type,
      )
    )
      continue;
    if (!(script.text.length > 0)) continue;
    if (++inlineCount > limit) continue;
    const source = script.text;
    const entry = {
      index: index + 1,
      type: type || "classic",
      length: source.length,
      fingerprint: "",
      location: script.closest("head") ? "Document head" : "Document body",
    };
    inline.push(entry);
    // Secure contexts supply Web Crypto. Keep source text in the tab.
    if (globalThis.isSecureContext && source.length <= remaining) {
      remaining -= source.length;
      hashes.push(
        crypto.subtle.digest("SHA-256", encoder.encode(source)).then(
          (hash) => {
            entry.fingerprint = Array.from(new Uint8Array(hash), (byte) =>
              byte.toString(16).padStart(2, "0"),
            ).join("");
          },
          () => {},
        ),
      );
    }
  }
  for (const link of document.querySelectorAll<HTMLLinkElement>(
    'link[rel~="preload" i][as="script" i], link[rel~="modulepreload" i]:not([as]), link[rel~="modulepreload" i][as="script" i]',
  )) {
    add(link.href, "Script preload");
    if (urls.size > limit) break;
  }
  for (const resource of performance.getEntriesByType("resource")) {
    if (urls.size > limit) break;
    if (!(resource instanceof PerformanceResourceTiming)) continue;
    if (resource.initiatorType === "script") {
      add(resource.name, "Resource timing");
    } else if (
      (resource.initiatorType === "link" ||
        resource.initiatorType === "early-hint") &&
      /\.(?:mjs|js)$/i.test(URL.parse(resource.name)?.pathname ?? "")
    ) {
      add(resource.name, "Resource timing");
    }
  }
  await Promise.all(hashes);
  if (location.href !== expectedUrl) return null;
  return {
    urls: [...urls.keys()].slice(0, limit),
    discovery: Object.fromEntries([...urls].slice(0, limit)),
    externalTruncated: urls.size > limit,
    inline,
    inlineCount,
  };
}

export type ScriptScan = NonNullable<
  Awaited<ReturnType<typeof collectScripts>>
> & { documentId: string };

export async function verifyScriptPage(source: ScriptPage) {
  const [tab, options] = await Promise.all([
    chrome.tabs.get(source.id).catch(() => undefined),
    chrome.tabs.getCurrent(),
  ]);
  if (
    !options ||
    tab?.url !== source.url ||
    tab.pendingUrl ||
    tab.windowId !== source.windowId ||
    tab.incognito !== source.incognito ||
    options.windowId !== source.windowId ||
    options.incognito !== source.incognito
  )
    throw Error(
      "The original tab changed or closed. Open Page scripts again from that tab.",
    );
}

export async function inspectScripts(
  source: ScriptPage,
  requestAccess = false,
) {
  const parsed = httpUrl(source.url);
  if (!parsed) throw Error("Select an HTTP or HTTPS page.");
  await verifyScriptPage(source);
  const access = { origins: [`${parsed.protocol}//${parsed.hostname}/*`] };
  if (requestAccess && !(await chrome.permissions.request(access))) return;
  const result = await chrome.scripting
    .executeScript({
      target: { tabId: source.id },
      func: collectScripts,
      args: [source.url],
    })
    .catch(() => undefined);
  await verifyScriptPage(source);
  if (result?.[0]?.result && result[0].documentId)
    return { ...result[0].result, documentId: result[0].documentId };
  if (!requestAccess && !(await chrome.permissions.contains(access))) return;
  throw Error(
    "Chrome could not scan this page. Try again after it finishes loading.",
  );
}

export async function reloadScriptPage(source: ScriptPage) {
  await verifyScriptPage(source);
  await chrome.tabs.reload(source.id);
}
