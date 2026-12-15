import {
  gmailProtectedDestination,
  rulesForPage,
  selectRule,
  webUrl,
} from "../domain/rules";
import { backgroundGrant } from "../domain/background";
import { backgroundKey, grantsKey, readRouting, rulesKey } from "./storage";

const installed = Symbol.for("dovies-browser-mods.link-rules");
type PageContext = typeof globalThis & {
  [installed]?: (() => void) | undefined;
};

export function startLinkRules() {
  const initial = webUrl(location.href);
  if (!initial) return;
  const page = initial;
  const context = globalThis as PageContext;
  context[installed]?.();
  let revision = 0;
  let choices: ReturnType<typeof rulesForPage> = [];
  let background = false;

  function dispose() {
    revision++;
    choices = [];
    background = false;
    window.removeEventListener("click", routeNewTab, true);
    window.removeEventListener("click", route);
    chrome.storage.onChanged.removeListener(changes);
    window.removeEventListener("pagehide", close);
    window.removeEventListener("pageshow", resume);
    if (context[installed] === dispose) context[installed] = undefined;
  }

  function close(event: PageTransitionEvent) {
    if (!event.persisted) dispose();
  }

  function resume(event: PageTransitionEvent) {
    if (event.persisted) void refresh().catch(dispose);
  }

  async function refresh() {
    const requested = ++revision;
    const { rules, grants, background: settings } = await readRouting();
    if (requested !== revision) return;
    choices = rulesForPage(rules, grants, page);
    background = !!backgroundGrant(settings, grants, page);
    if (!choices.length && !background) {
      dispose();
      return;
    }
    window.addEventListener("click", routeNewTab, true);
    window.addEventListener("click", route);
  }

  function changes(
    changed: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (
      area === "local" &&
      (rulesKey in changed || grantsKey in changed || backgroundKey in changed)
    )
      void refresh().catch(dispose);
  }

  function routeNewTab(event: MouseEvent) {
    route(event, true);
  }

  function route(event: MouseEvent, capture = false) {
    if (
      !event.isTrusted ||
      event.defaultPrevented ||
      !event.cancelable ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const anchor = event
      .composedPath()
      .find((node) => node instanceof HTMLAnchorElement);
    if (
      !anchor?.hasAttribute("href") ||
      anchor.hasAttribute("download") ||
      anchor.isContentEditable
    )
      return;
    const originalTarget =
      anchor.getAttribute("target") ??
      document.head.querySelector("base[target]")?.getAttribute("target") ??
      "";
    const declaresNewTab = originalTarget.toLowerCase() === "_blank";
    const gmail = location.origin === "https://mail.google.com";
    if (capture && !declaresNewTab && !gmail) return;

    const source = webUrl(location.href);
    const href = webUrl(anchor.href);
    if (!source || !href) return;
    const gmailRedirect = anchor.getAttribute("data-saferedirecturl");
    let navigation = href;
    if (gmail && gmailRedirect) {
      const protectedUrl = webUrl(gmailRedirect);
      if (!protectedUrl) return;
      const destination = gmailProtectedDestination(source, protectedUrl);
      if (
        !destination ||
        (destination.href !== href.href && protectedUrl.href !== href.href)
      )
        return;
      navigation = protectedUrl;
    }
    const protectedDestination = gmailProtectedDestination(source, navigation);
    if (capture && !declaresNewTab && !protectedDestination) return;
    const target = protectedDestination ?? navigation;
    if (
      (target.hash || anchor.getAttribute("href")?.startsWith("#")) &&
      source.origin === target.origin &&
      source.pathname === target.pathname &&
      source.search === target.search
    )
      return;
    const choice = selectRule(choices, source, target);
    const backgroundOnly =
      !choice &&
      !capture &&
      background &&
      declaresNewTab &&
      !anchor.relList.contains("opener");
    if (!choice && !backgroundOnly) return;
    if (
      choice?.mode === "current" &&
      /^(?:_self|_parent|_top)?$/i.test(originalTarget)
    )
      return;

    let request: Promise<unknown>;
    try {
      request = chrome.runtime.sendMessage<
        { type: string; source: string; url: string; backgroundOnly: boolean },
        unknown
      >({
        type: "mods.linkRules.route",
        source: source.href,
        url: navigation.href,
        backgroundOnly,
      });
    } catch {
      return;
    }
    event.preventDefault();
    if (capture) event.stopImmediatePropagation();
    void request
      .catch(() => false)
      .then((handled) => {
        // Restore the link if a rule or permission changed during the click.
        if (
          handled !== true &&
          location.href === source.href &&
          !document.hidden
        ) {
          const retry = document.createElement("a");
          retry.href = navigation.href;
          retry.target = originalTarget;
          retry.rel = anchor.rel;
          retry.referrerPolicy = anchor.referrerPolicy;
          retry.click();
        }
      });
  }

  context[installed] = dispose;
  window.addEventListener("pagehide", close);
  window.addEventListener("pageshow", resume);
  chrome.storage.onChanged.addListener(changes);
  void refresh().catch(dispose);
}
