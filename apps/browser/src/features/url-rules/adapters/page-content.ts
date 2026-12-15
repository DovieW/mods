import { hostMatches, httpUrl, matchesScope } from "../../../core/rules/scope";
import { setTitleDecoration } from "../../../platform/chrome/document-title";
import {
  nextNavigationStep,
  orderedRules,
  readNavigationRules,
  type NavigationRule,
} from "../domain/rules";
import { activePageUrlRulesKey } from "./storage";

import { faviconDecoration } from "./favicon";

const slot = Symbol.for("dovies-browser-mods.url-page-rules");

function inSite(rule: NavigationRule, site: URL) {
  if (rule.scope === "domain")
    return hostMatches(site.hostname, rule.source, rule.subdomains);
  return httpUrl(rule.source)?.origin === site.origin;
}

export function startPageUrlRules() {
  const currentSite = httpUrl(location.href);
  if (!currentSite) return;
  const site = currentSite;
  const world = globalThis as typeof globalThis & {
    [slot]?: (() => void) | undefined;
  };
  world[slot]?.();
  world[slot] = dispose;
  let revision = 0;
  let faviconRules: Extract<NavigationRule, { kind: "favicon" }>[] = [];
  let setFavicon: ReturnType<typeof faviconDecoration> | undefined;
  let titleRules: NavigationRule[] = [];
  let linkRules: NavigationRule[] = [];
  let watched: HTMLTitleElement | null = null;
  const documentTitle = new MutationObserver(updateTitle);
  const head = new MutationObserver(() => {
    if (document.head.querySelector("title") !== watched) updateTitle();
  });

  function updateTitle() {
    const address = httpUrl(location.href);
    const label =
      address &&
      titleRules.find(
        (rule) => rule.kind === "title" && matchesScope(rule, address),
      );
    setTitleDecoration({
      label: label?.kind === "title" ? label.title : undefined,
    });
    const next = label ? document.head.querySelector("title") : null;
    if (next !== watched) {
      documentTitle.disconnect();
      watched = next;
      if (next)
        documentTitle.observe(next, {
          subtree: true,
          childList: true,
          characterData: true,
        });
    }
    if (label) head.observe(document.head, { childList: true });
    else head.disconnect();
  }

  function updateDecorations() {
    updateTitle();
    const address = httpUrl(location.href);
    const icon =
      address && faviconRules.find((rule) => matchesScope(rule, address));
    if (icon) (setFavicon ??= faviconDecoration())(icon.iconUrl);
    else setFavicon?.(undefined);
  }

  function followLink(event: NavigateEvent) {
    const anchor = event.sourceElement;
    if (
      !event.isTrusted ||
      !event.userInitiated ||
      !event.cancelable ||
      event.defaultPrevented ||
      event.hashChange ||
      event.downloadRequest !== null ||
      event.navigationType === "reload" ||
      event.navigationType === "traverse" ||
      event.formData ||
      !(anchor instanceof HTMLAnchorElement) ||
      anchor.hasAttribute("ping") ||
      anchor.hasAttribute("referrerpolicy") ||
      anchor.relList.contains("noreferrer")
    )
      return;
    const target = httpUrl(event.destination.url);
    if (!target || target.origin !== location.origin) return;
    const step = nextNavigationStep(linkRules, target);
    if (!step) return;
    event.preventDefault();
    if (event.navigationType === "replace") location.replace(step.href);
    else location.assign(step.href);
  }

  function apply(value: unknown) {
    const rules = orderedRules(readNavigationRules(value)).filter((rule) =>
      inSite(rule, site),
    );
    if (!rules.length) {
      dispose();
      return;
    }
    titleRules = rules.filter((rule) => rule.kind === "title");
    faviconRules = rules.filter((rule) => rule.kind === "favicon");
    linkRules = rules.filter((rule) => rule.linksOnly);
    updateDecorations();
    if (linkRules.length && "sourceElement" in NavigateEvent.prototype)
      navigation.addEventListener("navigate", followLink);
    else navigation.removeEventListener("navigate", followLink);
  }

  function changed(changes: Record<string, chrome.storage.StorageChange>) {
    if (!(activePageUrlRulesKey in changes)) return;
    revision++;
    apply(changes[activePageUrlRulesKey].newValue);
  }
  function dispose() {
    revision++;
    documentTitle.disconnect();
    head.disconnect();
    setFavicon?.(undefined);
    setTitleDecoration({ label: undefined });
    chrome.storage.local.onChanged.removeListener(changed);
    navigation.removeEventListener("currententrychange", updateDecorations);
    navigation.removeEventListener("navigate", followLink);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
    if (world[slot] === dispose) world[slot] = undefined;
  }
  function hide(event: PageTransitionEvent) {
    if (!event.persisted) dispose();
  }
  function show(event: PageTransitionEvent) {
    if (event.persisted) updateDecorations();
  }
  chrome.storage.local.onChanged.addListener(changed);
  navigation.addEventListener("currententrychange", updateDecorations);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  void chrome.storage.local
    .get(activePageUrlRulesKey)
    .then((values) => {
      if (!revision) apply(values[activePageUrlRulesKey]);
    })
    .catch(dispose);
}
