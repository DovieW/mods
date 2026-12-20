import { address, title } from "../domain/library";
import { provider, displayTitle } from "../domain/providers";
import { activeKey, session, type Observation } from "../domain/collector";

const nativeSlot = Symbol.for("mods.history.native");
const slot = Symbol.for("mods.history.links");
const excluded =
  '[data-message-author-role],article[data-testid^="conversation-turn"],[contenteditable=true],.markdown,.prose,.font-claude-response,[data-testid=user-message],[data-testid=assistant-message],message-content,user-query,model-response,[role=log],blockquote,pre';
const linkSelector =
  'a[href*="/c/"],a[href*="/project"],a[href*="/chat/"],a[href*="/app/"]';
function dates(a: HTMLAnchorElement) {
  const result: { created?: number; updated?: number } = {};
  for (const kind of ["created", "updated"] as const) {
    const selector =
      kind === "created"
        ? "time[data-created],time[title^=Created i]"
        : "time[data-updated],time[title^=Updated i]";
    const raw =
      a.getAttribute("data-" + kind + "-at") ||
      a.querySelector(selector)?.getAttribute("datetime");
    if (!raw) continue;
    const time = /^\d{10,13}$/.test(raw)
      ? Number(raw) * (raw.length === 10 ? 1000 : 1)
      : Date.parse(raw);
    if (Number.isFinite(time)) result[kind] = time;
  }
  return result;
}
function accountHint() {
  const account = document.querySelector(
    "[data-account-email],[aria-label^='Google Account:']",
  );
  const label =
    account?.getAttribute("data-account-email") ||
    account?.getAttribute("aria-label");
  return (
    label?.match(/[\w.+-]+@[\w.-]+\.[a-z]+/i)?.[0] ??
    location.pathname.match(/^\/u\/(\d+)\//)?.[1]?.replace(/^/, "Account ") ??
    ""
  );
}
function observations(opening: boolean) {
  const links = new Map<string, Observation>();
  const current = address(location.href);
  let parent = "";
  for (const a of document.querySelectorAll<HTMLAnchorElement>(linkSelector)) {
    if (a.origin !== location.origin || a.closest(excluded)) continue;
    const link = address(a.href);
    if (!link) continue;
    const heading = a.querySelector(
      "h1,h2,h3,h4,[data-testid=conversation-title],.conversation-title,.truncate",
    );
    const name = title(
      heading?.textContent ||
        a.title ||
        a.innerText.split("\n").find((line) => line.trim()) ||
        a.getAttribute("aria-label"),
    );
    if (!name || !displayTitle(name)) continue;
    const main =
      a.closest("main,[role=main]") &&
      !a.closest("nav,aside,[role=navigation]");
    if (
      current?.id.startsWith("c:") &&
      link.project === link.id &&
      main &&
      a.closest("header,[aria-label*=breadcrumb i]")
    )
      parent = link.id;
    const inProject =
      main && current?.id.startsWith("p:") && link.id.startsWith("c:")
        ? current
        : undefined;
    const project = link.project || (inProject ? inProject.id : "");
    if (links.get(link.id)?.project && !project) continue;
    links.set(link.id, {
      title: name,
      project,
      url:
        inProject &&
        inProject.id.startsWith("p:g-p-") &&
        link.url.startsWith(location.origin + "/c/")
          ? inProject.url.replace(
              /\/project$/,
              link.url.slice(location.origin.length),
            )
          : link.url,
      visit: opening && link.id === current?.id,
      ...dates(a),
    });
  }
  if (current) {
    const name = title(displayTitle(document.title));
    if (name && !links.has(current.id))
      links.set(current.id, {
        url: current.url,
        title: name,
        project: current.project,
        visit: opening,
      });
    const item = links.get(current.id);
    if (item && parent) item.project = parent;
  }
  return links;
}
function nativeSearch() {
  const controls = document.querySelectorAll<HTMLElement>(
    "button,[role=button],nav a,[data-testid*=search i]",
  );
  for (const el of controls) {
    if (el.closest(excluded) || !el.getClientRects().length) continue;
    if (
      el.matches(
        '[data-testid="search-chats-button"],[data-testid="sidebar-search-button"],[data-testid="history-search-button"]',
      ) ||
      /^(search chats|search conversations)(\s|$)/i.test(
        (el.getAttribute("aria-label") || el.innerText).trim(),
      )
    ) {
      el.click();
      return true;
    }
  }
  // Collapsed sidebars may only expose a keyboard command.
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "k",
      code: "KeyK",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  return false;
}
export async function collect() {
  const site = provider(location.origin);
  if (chrome.extension.inIncognitoContext || window !== top || !site) return;
  const scope = window as Window & { [slot]?: () => void };
  scope[slot]?.();
  let stopped = false;
  let timer: number | undefined;
  let previous = "";
  let pendingVisit = false;
  let initial = true;
  const known = new Map<string, string>();
  const observer = new MutationObserver((records) => {
    if (!chrome.runtime.id) {
      stop();
      return;
    }
    if (timer !== undefined) return;
    if (
      location.pathname !== previous ||
      records.some(
        (r) =>
          (r.target instanceof Element
            ? r.target
            : r.target.parentElement
          )?.closest("a,title") ||
          Array.from(r.addedNodes).some(
            (n) =>
              n instanceof Element &&
              (n.matches(linkSelector) || n.querySelector(linkSelector)),
          ),
      )
    )
      schedule();
  });
  function stop() {
    if (scope[slot] === stop) Reflect.deleteProperty(scope, nativeSlot);
    stopped = true;
    observer.disconnect();
    clearTimeout(timer);
    window.removeEventListener("popstate", schedule);
    window.removeEventListener("pageshow", schedule);
    window.removeEventListener("keydown", shortcut, true);
    if (chrome.runtime.id)
      chrome.storage.local.onChanged.removeListener(changed);
  }
  scope[slot] = stop;
  const target: unknown = (await chrome.storage.local.get(activeKey))[
    activeKey
  ];
  const config = session(target);
  if (scope[slot] !== stop || !config?.sites.includes(site)) return;
  const id = config.id;
  function changed(changes: Record<string, chrome.storage.StorageChange>) {
    if (activeKey in changes && changes[activeKey].newValue !== target) stop();
  }
  function shortcut(event: KeyboardEvent) {
    if (
      !event.isTrusted ||
      event.isComposing ||
      event.altKey ||
      event.shiftKey ||
      !(event.ctrlKey || event.metaKey) ||
      event.key.toLowerCase() !== "k" ||
      !chrome.runtime.id
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    void chrome.runtime
      .sendMessage({ type: "mods.history.search", profile: id })
      .then((ok: unknown) => {
        if (!ok && !stopped) nativeSearch();
      }, nativeSearch);
  }
  function schedule() {
    if (timer === undefined)
      timer = window.setTimeout(() => {
        timer = undefined;
        void scan().catch(stop);
      }, 180);
  }
  async function scan() {
    const opening = pendingVisit || previous !== location.pathname;
    const links = observations(opening);
    const current = address(location.href);
    previous = location.pathname;
    // A chat title can arrive after the route changes. Retry on relevant
    // link/title changes without rescan work on every streamed response.
    pendingVisit = opening && !!current && !links.has(current.id);
    const account = accountHint();
    const items: Observation[] = [];
    for (const [key, item] of links) {
      const fingerprint = JSON.stringify({ ...item, visit: false, account });
      if (!item.visit && known.get(key) === fingerprint) continue;
      known.set(key, fingerprint);
      items.push(item);
    }
    if (known.size > 5000)
      for (const key of known.keys()) if (!links.has(key)) known.delete(key);
    for (let i = 0; !stopped && (initial || i < items.length); i += 500) {
      initial = false;
      const ok: unknown = await chrome.runtime.sendMessage({
        type: "mods.history.links",
        profile: id,
        items: items.slice(i, i + 500),
        account,
        count: links.size,
      });
      if (!ok) stop();
    }
  }
  chrome.storage.local.onChanged.addListener(changed);
  window.addEventListener("popstate", schedule);
  window.addEventListener("pageshow", schedule);
  if (site === "chatgpt") {
    Reflect.set(scope, nativeSlot, nativeSearch);
    if (config.key) window.addEventListener("keydown", shortcut, true);
  }
  observer.observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "href",
      "aria-label",
      "title",
      "data-updated-at",
      "data-created-at",
    ],
  });
  schedule();
}
