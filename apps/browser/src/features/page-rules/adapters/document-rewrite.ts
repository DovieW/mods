import { httpUrl, matchesScope } from "../../../core/rules/scope";
import { activePageRulesKey } from "./storage";
import { readPageRules, type PageRule } from "../domain/rules";

const maxDocumentBytes = 4 * 1024 * 1024;
type Session = {
  frameId: string;
  timeout?: ReturnType<typeof setTimeout>;
};
type Header = { name: string; value: string };

function headers(value: unknown): value is Header[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry: unknown) =>
        !!entry &&
        typeof entry === "object" &&
        "name" in entry &&
        typeof entry.name === "string" &&
        "value" in entry &&
        typeof entry.value === "string",
    )
  );
}

function matching(rules: PageRule[], address: string | undefined) {
  const url = URL.parse(address ?? "");
  return url ? rules.filter((rule) => matchesScope(rule, url)) : [];
}

function removeOnce(document: string, source: string) {
  const normalized = document.replace(/\r\n?/g, "\n");
  const needle = source.replace(/\r\n?/g, "\n");
  const start = normalized.indexOf(needle);
  if (start < 0) return { document, ambiguous: false };
  if (normalized.indexOf(needle, start + 1) >= 0)
    return { document, ambiguous: true };
  if (normalized === document)
    return {
      document:
        document.slice(0, start) + document.slice(start + needle.length),
      ambiguous: false,
    };
  let raw = 0;
  let position = 0;
  let rawStart = 0;
  while (position < start + needle.length) {
    if (position === start) rawStart = raw;
    if (document[raw] === "\r" && document[raw + 1] === "\n") raw++;
    raw++;
    position++;
  }
  return {
    document: document.slice(0, rawStart) + document.slice(raw),
    ambiguous: false,
  };
}

export function registerDocumentRewrite() {
  let rules: PageRule[] = [];
  let automaticRules: PageRule[] = [];
  const sessions = new Map<number, Session>();
  const changes = new Map<number, Promise<void>>();
  const canceled = new Set<number>();
  const failures = new Map<number, string>();
  const outcomes = new Map<number, string>();
  let observing = false;
  let revision = 0;

  function serialize(tabId: number, task: () => Promise<void>) {
    const previous = changes.get(tabId) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(task);
    changes.set(tabId, work);
    void work
      .finally(() => {
        if (changes.get(tabId) === work) changes.delete(tabId);
      })
      .catch(() => {});
    return work;
  }

  async function detach(tabId: number, session: Session) {
    if (sessions.get(tabId) !== session) return;
    clearTimeout(session.timeout);
    sessions.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
  }

  async function attach(tabId: number, address: string) {
    const target = { tabId };
    await chrome.debugger.attach(target, "1.3");
    let session: Session | undefined;
    try {
      const result = await chrome.debugger.sendCommand<
        object,
        {
          frameTree?: { frame?: { id?: string } };
        }
      >(target, "Page.getFrameTree");
      const frame = result?.frameTree?.frame;
      const tab = await chrome.tabs.get(tabId);
      if (!frame?.id || tab.incognito || tab.pendingUrl || tab.url !== address)
        throw Error("The tab changed before the rule was ready.");
      session = { frameId: frame.id };
      sessions.set(tabId, session);
      await chrome.debugger.sendCommand(target, "Fetch.enable", {
        patterns: [{ resourceType: "Document", requestStage: "Response" }],
      });
      return session;
    } catch (error) {
      if (session) await detach(tabId, session);
      else await chrome.debugger.detach(target).catch(() => {});
      throw error;
    }
  }

  function reconcile(tabId: number) {
    return serialize(tabId, async () => {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      const matches = matching(rules, tab?.url);
      const session = sessions.get(tabId);
      if (session?.timeout && matches.length) return;
      const address =
        tab &&
        !tab.incognito &&
        !tab.discarded &&
        !tab.frozen &&
        matches.some((rule) => !rule.reloadOnly) &&
        tab.url;
      if (!address && session) {
        await detach(tabId, session);
        failures.delete(tabId);
      }
      if (!address || sessions.has(tabId) || canceled.has(tabId)) return;
      try {
        await attach(tabId, address);
        failures.delete(tabId);
      } catch {
        failures.set(
          tabId,
          "Chrome could not start document rewriting for this tab.",
        );
      }
    });
  }

  async function reload(
    tabId: number,
    address: string,
    windowId: number,
    documentId?: string,
  ) {
    await refresh();
    return serialize(tabId, async () => {
      const url = httpUrl(address);
      const tab = await chrome.tabs.get(tabId);
      if (
        !url ||
        tab.incognito ||
        tab.url !== address ||
        tab.windowId !== windowId ||
        tab.pendingUrl ||
        tab.discarded ||
        tab.frozen
      )
        throw Error("The original tab changed or closed.");
      const matches = matching(rules, address);
      if (
        !matches.length ||
        !(await chrome.permissions.contains({
          origins: [`${url.protocol}//${url.hostname}/*`],
        }))
      )
        throw Error(
          "No enabled document rewrite with site access matches this tab.",
        );
      let session = sessions.get(tabId);
      if (session?.timeout)
        throw Error("A reload with rules is already in progress.");
      const temporary = !session;
      if (!session)
        session = await attach(tabId, address).catch(() => {
          throw Error(
            "Chrome could not attach its debugger to this tab. Close DevTools if it is open.",
          );
        });
      const attached = session;
      outcomes.delete(tabId);
      failures.delete(tabId);
      // A timeout also covers downloads, aborted navigations and missing responses.
      attached.timeout = setTimeout(() => {
        void finishReload(tabId, attached);
      }, 30_000);
      try {
        const result = await chrome.debugger.sendCommand<
          object,
          {
            frameTree?: { frame?: { loaderId?: string } };
          }
        >({ tabId }, "Page.getFrameTree");
        const current = await chrome.tabs.get(tabId);
        const loaderId = result?.frameTree?.frame?.loaderId;
        if (
          !loaderId ||
          current.url !== address ||
          current.pendingUrl ||
          current.windowId !== windowId
        )
          throw Error("The original tab changed before reload.");
        if (documentId) {
          const [frame] = await chrome.scripting
            .executeScript({
              target: { tabId, documentIds: [documentId] },
              func: (expected: string) => location.href === expected,
              args: [address],
            })
            .catch(() => []);
          if (frame?.frameId !== 0 || frame.result !== true)
            throw Error("The original document changed before reload.");
        }
        await chrome.debugger.sendCommand({ tabId }, "Page.reload", {
          ignoreCache: true,
          loaderId,
        });
      } catch (error) {
        clearTimeout(attached.timeout);
        delete attached.timeout;
        if (temporary) await detach(tabId, attached);
        throw error;
      }
    });
  }

  function finishReload(tabId: number, session: Session) {
    return serialize(tabId, async () => {
      if (sessions.get(tabId) !== session || !session.timeout) return;
      clearTimeout(session.timeout);
      delete session.timeout;
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!matching(automaticRules, tab?.url).length)
        await detach(tabId, session);
      if (!outcomes.has(tabId))
        outcomes.set(tabId, "No matching document response was rewritten.");
    });
  }

  async function refresh() {
    const current = ++revision;
    const values = await chrome.storage.local.get(activePageRulesKey);
    if (current !== revision) return;
    rules = readPageRules(values[activePageRulesKey]).filter(
      (rule) => rule.enabled && rule.action === "remove-document-text",
    );
    automaticRules = rules.filter((rule) => !rule.reloadOnly);
    if (rules.length) observe(true);
    if (!rules.length && !sessions.size) {
      observe(false);
      return;
    }
    const affected = new Set(sessions.keys());
    if (automaticRules.length) {
      for (const tab of await chrome.tabs.query({}))
        if (
          tab.id !== undefined &&
          !tab.incognito &&
          matching(automaticRules, tab.url).length
        )
          affected.add(tab.id);
    }
    await Promise.all([...affected].map(reconcile));
    if (current === revision && !rules.length) observe(false);
  }

  async function rewrite(target: chrome.debugger.Debuggee, raw: unknown) {
    if (target.tabId === undefined || !raw || typeof raw !== "object") return;
    const event = raw as {
      requestId?: unknown;
      resourceType?: unknown;
      frameId?: unknown;
      responseStatusCode?: unknown;
      responseStatusText?: unknown;
      responseHeaders?: unknown;
      request?: { url?: unknown };
    };
    if (typeof event.requestId !== "string") return;
    const requestId = event.requestId;
    const session = sessions.get(target.tabId);
    const isDocument =
      event.frameId === session?.frameId && event.resourceType === "Document";
    const redirect =
      typeof event.responseStatusCode === "number" &&
      [301, 302, 303, 307, 308].includes(event.responseStatusCode) &&
      headers(event.responseHeaders) &&
      event.responseHeaders.some(
        ({ name }) => name.toLowerCase() === "location",
      );
    let continued = false;
    try {
      const relevant =
        typeof event.request?.url === "string"
          ? matching(rules, event.request.url).filter(
              (rule) => !rule.reloadOnly || session?.timeout,
            )
          : [];
      if (
        !session ||
        !isDocument ||
        typeof event.responseStatusCode !== "number" ||
        event.responseStatusCode < 200 ||
        event.responseStatusCode >= 300 ||
        !headers(event.responseHeaders) ||
        !relevant.length
      )
        return;
      if (session.timeout) {
        const url =
          typeof event.request?.url === "string" && httpUrl(event.request.url);
        if (
          !url ||
          !(await chrome.permissions.contains({
            origins: [`${url.protocol}//${url.hostname}/*`],
          }))
        )
          return;
      }
      const type =
        event.responseHeaders.find(
          (header) => header.name.toLowerCase() === "content-type",
        )?.value ?? "";
      if (
        !/^(text\/html|application\/xhtml\+xml)(?:\s*;|\s*$)/i.test(type) ||
        (/charset\s*=/i.test(type) &&
          !/charset\s*=\s*["']?utf-?8(?:["';\s]|$)/i.test(type))
      ) {
        outcomes.set(target.tabId, "The response is not UTF-8 HTML.");
        return;
      }
      const length = event.responseHeaders.find(
        (header) => header.name.toLowerCase() === "content-length",
      )?.value;
      if (length && Number(length) > maxDocumentBytes) {
        outcomes.set(target.tabId, "The document exceeded the 4 MiB limit.");
        return;
      }
      const body = await chrome.debugger.sendCommand<
        { requestId: string },
        {
          body?: unknown;
          base64Encoded?: unknown;
        }
      >(target, "Fetch.getResponseBody", { requestId });
      if (
        typeof body?.body !== "string" ||
        typeof body.base64Encoded !== "boolean"
      )
        return;
      let text: string;
      if (body.base64Encoded) {
        const bytes = Uint8Array.from(atob(body.body), (char) =>
          char.charCodeAt(0),
        );
        if (bytes.length > maxDocumentBytes) {
          outcomes.set(target.tabId, "The document exceeded the 4 MiB limit.");
          return;
        }
        text = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes);
      } else {
        text = body.body;
        if (new TextEncoder().encode(text).length > maxDocumentBytes) {
          outcomes.set(target.tabId, "The document exceeded the 4 MiB limit.");
          return;
        }
      }
      let updated = text;
      let ambiguous = false;
      for (const rule of relevant) {
        const result = removeOnce(updated, rule.detail);
        updated = result.document;
        ambiguous ||= result.ambiguous;
      }
      if (updated === text) {
        outcomes.set(
          target.tabId,
          ambiguous
            ? "The saved text appeared more than once."
            : "The saved text was not present in the response.",
        );
        return;
      }
      const bytes = new TextEncoder().encode(updated);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 8192)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      const responseHeaders = event.responseHeaders.filter(
        (header) =>
          ![
            "content-length",
            "content-encoding",
            "transfer-encoding",
            "content-md5",
            "digest",
            "etag",
          ].includes(header.name.toLowerCase()),
      );
      responseHeaders.push({
        name: "Content-Length",
        value: String(bytes.length),
      });
      await chrome.debugger.sendCommand(target, "Fetch.fulfillRequest", {
        requestId,
        responseCode: event.responseStatusCode,
        responseHeaders,
        ...(typeof event.responseStatusText === "string"
          ? { responsePhrase: event.responseStatusText }
          : {}),
        body: btoa(binary),
      });
      continued = true;
      outcomes.set(
        target.tabId,
        ambiguous
          ? "Document rewritten; another rule matched more than once."
          : "Document rewritten before parsing.",
      );
    } catch {
      outcomes.set(target.tabId, "Chrome could not rewrite the response.");
      // If rewriting fails, release the original response.
    } finally {
      if (!continued)
        await chrome.debugger
          .sendCommand(target, "Fetch.continueRequest", { requestId })
          .catch(() => {});
      if (session?.timeout && isDocument && !redirect)
        await finishReload(target.tabId, session);
    }
  }

  function event(
    target: chrome.debugger.Debuggee,
    method: string,
    params?: object,
  ) {
    if (
      method === "Fetch.requestPaused" &&
      target.tabId !== undefined &&
      sessions.has(target.tabId)
    )
      void rewrite(target, params);
  }
  function detached(
    target: chrome.debugger.Debuggee,
    reason: `${chrome.debugger.DetachReason}`,
  ) {
    if (target.tabId === undefined || !sessions.has(target.tabId)) return;
    clearTimeout(sessions.get(target.tabId)?.timeout);
    sessions.delete(target.tabId);
    if (reason === "canceled_by_user") {
      canceled.add(target.tabId);
      failures.set(
        target.tabId,
        "Chrome debugger was disconnected. Re-enable the rule to retry.",
      );
    }
  }
  function updated(
    tabId: number,
    info: chrome.tabs.OnUpdatedInfo,
    tab: chrome.tabs.Tab,
  ) {
    if (
      info.status === "complete" &&
      (sessions.has(tabId) ||
        (!tab.incognito && matching(automaticRules, tab.url).length))
    )
      void reconcile(tabId);
  }
  function removed(tabId: number) {
    clearTimeout(sessions.get(tabId)?.timeout);
    sessions.delete(tabId);
    canceled.delete(tabId);
    failures.delete(tabId);
    outcomes.delete(tabId);
  }
  function observe(enabled: boolean) {
    if (observing === enabled) return;
    observing = enabled;
    if (enabled) {
      chrome.debugger.onEvent.addListener(event);
      chrome.debugger.onDetach.addListener(detached);
      chrome.tabs.onUpdated.addListener(updated);
      chrome.tabs.onRemoved.addListener(removed);
    } else {
      chrome.debugger.onEvent.removeListener(event);
      chrome.debugger.onDetach.removeListener(detached);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
    }
  }
  chrome.storage.local.onChanged.addListener((changed) => {
    if (activePageRulesKey in changed) {
      canceled.clear();
      void refresh();
    }
  });
  void refresh();
  return {
    reload,
    async ready(tabId: number) {
      await refresh();
      await reconcile(tabId);
      return { ready: sessions.has(tabId), error: failures.get(tabId) };
    },
    status(tabId: number) {
      return {
        ready: sessions.has(tabId),
        error: failures.get(tabId),
        outcome: outcomes.get(tabId),
      };
    },
  };
}
