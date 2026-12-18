import { address, title } from "../domain/library";
import { activeKey } from "./store";
const slot = Symbol.for("mods.history.links");
export async function collect() {
  if (chrome.extension.inIncognitoContext || window !== top) return;
  const scope = window as Window & { [slot]?: () => void };
  scope[slot]?.();
  let stopped = false;
  let timer: number | undefined;
  let previous = "";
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
          r.target.parentElement?.closest("a,title") ||
          (r.target instanceof Element && r.target.matches("a,title")) ||
          Array.from(r.addedNodes).some(
            (n) =>
              n instanceof Element && (n.matches("a") || n.querySelector("a")),
          ),
      )
    )
      schedule();
  });
  function stop() {
    stopped = true;
    observer.disconnect();
    clearTimeout(timer);
    window.removeEventListener("popstate", schedule);
    window.removeEventListener("pageshow", schedule);
    if (chrome.runtime.id)
      chrome.storage.local.onChanged.removeListener(changed);
  }
  scope[slot] = stop;
  const target: unknown = (await chrome.storage.local.get(activeKey))[
    activeKey
  ];
  if (scope[slot] !== stop || typeof target !== "string" || !target) return;
  function changed(changes: Record<string, chrome.storage.StorageChange>) {
    if (activeKey in changes && changes[activeKey].newValue !== target) stop();
  }
  function schedule() {
    if (timer === undefined)
      timer = window.setTimeout(() => {
        timer = undefined;
        void scan().catch(stop);
      }, 180);
  }
  async function scan() {
    const links = new Map<
      string,
      { title: string; url: string; visit: boolean }
    >();
    const current = address(location.href);
    const opening = previous !== location.pathname;
    previous = location.pathname;
    for (const a of document.querySelectorAll<HTMLAnchorElement>(
      'a[href*="/c/"], a[href*="/project"]',
    )) {
      if (
        a.closest(
          '[data-message-author-role],article[data-testid^="conversation-turn"],[contenteditable=true]',
        )
      )
        continue;
      const link = address(a.href);
      // Project cards can include a message excerpt and a timestamp.
      const heading = a.querySelector(
        "h1,h2,h3,h4,[data-testid=conversation-title],.truncate",
      );
      const name = title(
        heading?.textContent ||
          a.title ||
          a.innerText.split("\n").find((line) => line.trim()) ||
          a.getAttribute("aria-label"),
      );
      if (!link || !name) continue;
      links.set(link.id, {
        title: name,
        url:
          link.url.startsWith(location.origin + "/c/") &&
          current?.id.startsWith("p:") &&
          a.closest("main") &&
          !a.closest("nav,aside")
            ? current.url.replace(
                /\/project$/,
                link.url.slice(location.origin.length),
              )
            : link.url,
        visit: opening && current?.id === link.id,
      });
    }
    if (current && !links.has(current.id)) {
      const name = title(
        document.title.replace(
          /^(?:◌ )?ChatGPT\s*[-–—|]\s*|\s*[-–—|]\s*ChatGPT$/gi,
          "",
        ),
      );
      if (name && name !== "ChatGPT" && name !== "New chat")
        links.set(current.id, {
          url: current.url,
          title: name,
          visit: opening,
        });
      else if (opening) previous = "";
    }
    const items = [];
    for (const [id, item] of links) {
      const key = item.url + " " + item.title;
      if (!item.visit && known.get(id) === key) continue;
      known.set(id, key);
      items.push(item);
    }
    for (let i = 0; i < items.length && !stopped; i += 500) {
      const ok: unknown = await chrome.runtime.sendMessage({
        type: "mods.history.links",
        profile: target,
        items: items.slice(i, i + 500),
      });
      if (!ok) stop();
    }
  }
  chrome.storage.local.onChanged.addListener(changed);
  window.addEventListener("popstate", schedule);
  window.addEventListener("pageshow", schedule);
  observer.observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["href", "aria-label"],
  });
  schedule();
}
