import { httpUrl, matchesScope } from "../../../core/rules/scope";
import {
  isStyleRelevant,
  matchingPageRules,
  orderedPageRules,
  type PageRule,
} from "../domain/rules";
import {
  activePageRulesKey,
  markedLinksKey,
  readRuleSettings,
} from "./storage";

export function startPageRules() {
  const sheet = new CSSStyleSheet();
  const marker = "data-browser-mods-blocked-link";
  let rules: PageRule[] = [];
  let siteRules: PageRule[] = [];
  let running = true;
  let shortcuts = new Set<string>();
  let revision = 0;
  const observer = new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "attributes") inspect(change.target);
      else for (const node of change.addedNodes) inspect(node);
    }
  });
  function label(link: HTMLAnchorElement) {
    const target = httpUrl(link.href);
    const blocked = Boolean(
      target && siteRules.some((rule) => matchesScope(rule, target)),
    );
    link.toggleAttribute(marker, blocked);
  }
  function inspect(node: Node) {
    if (node instanceof HTMLAnchorElement) label(node);
    if (node instanceof Element)
      node.querySelectorAll<HTMLAnchorElement>("a[href]").forEach(label);
  }
  function clearMarkers() {
    observer.disconnect();
    document.querySelectorAll(`[${marker}]`).forEach((element) => {
      element.removeAttribute(marker);
    });
  }
  function protect(event: KeyboardEvent) {
    if (
      !event.isTrusted ||
      event.isComposing ||
      event.getModifierState("AltGraph")
    )
      return;
    const key =
      event.shiftKey && /^Digit[0-9]$/.test(event.code)
        ? event.code.slice(-1)
        : event.key.toLowerCase();
    const combination = [
      event.ctrlKey && "ctrl+",
      event.altKey && "alt+",
      event.shiftKey && "shift+",
      event.metaKey && "meta+",
      key,
    ]
      .filter(Boolean)
      .join("");
    if (shortcuts.has(combination)) event.stopImmediatePropagation();
  }
  function render() {
    const page = httpUrl(location.href);
    const matched = page ? matchingPageRules(rules, page) : [];
    shortcuts = new Set(
      matched
        .filter((rule) => rule.action === "protect-shortcut")
        .map((rule) => rule.detail),
    );

    sheet.replaceSync("");
    if (siteRules.length)
      sheet.insertRule(
        `a[${marker}]::after { content: " [Blocked]"; opacity: 0.7; font-size: 0.85em; }`,
      );
    for (const rule of matched) {
      const selector =
        rule.action === "hide-images"
          ? 'img, picture, svg image, input[type="image"]'
          : rule.action === "hide-element" || rule.action === "dark-element"
            ? rule.detail
            : "";
      if (!selector) continue;
      try {
        const declaration =
          rule.action === "dark-element"
            ? "background: #171b23 !important; color: #f1f3f6 !important; color-scheme: dark;"
            : "display: none !important;";
        sheet.insertRule(`${selector} { ${declaration} }`);
        if (rule.action === "dark-element") {
          sheet.insertRule(
            `:is(${selector}) :where(p, span, li, h1, h2, h3, h4, label) { color: inherit !important; }`,
          );
          sheet.insertRule(`:is(${selector}) a { color: #a7caff !important; }`);
        }
      } catch {
        // A selector that Chrome does not support cannot change the page.
      }
    }
    const adopted = document.adoptedStyleSheets;
    if (sheet.cssRules.length && !adopted.includes(sheet))
      document.adoptedStyleSheets = [...adopted, sheet];
    if (!sheet.cssRules.length && adopted.includes(sheet))
      document.adoptedStyleSheets = adopted.filter((value) => sheet !== value);
  }
  async function refresh() {
    const load = ++revision;
    const settings = await readRuleSettings();
    if (!running || load !== revision) return;
    rules = settings.active;
    siteRules = settings.markLinks
      ? orderedPageRules(rules).filter((rule) => rule.action === "block-site")
      : [];
    const page = httpUrl(location.href);
    if (
      !siteRules.length &&
      (!page || !rules.some((rule) => isStyleRelevant(rule, page)))
    ) {
      dispose();
      return;
    }
    if (siteRules.length) {
      observer.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["href"],
      });
      document.querySelectorAll<HTMLAnchorElement>("a[href]").forEach(label);
    } else clearMarkers();
    if (
      page &&
      rules.some(
        (rule) =>
          rule.action === "protect-shortcut" && isStyleRelevant(rule, page),
      )
    ) {
      window.addEventListener("keydown", protect, true);
    } else window.removeEventListener("keydown", protect, true);
    render();
  }
  function update() {
    void refresh().catch(dispose);
  }
  function changed(values: Record<string, chrome.storage.StorageChange>) {
    if (activePageRulesKey in values || markedLinksKey in values) update();
  }
  function dispose() {
    running = false;
    chrome.storage.local.onChanged.removeListener(changed);
    window.removeEventListener("keydown", protect, true);
    navigation.removeEventListener("currententrychange", render);
    clearMarkers();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (value) => sheet !== value,
    );
  }
  window.addEventListener("keydown", protect, true);
  chrome.storage.local.onChanged.addListener(changed);
  navigation.addEventListener("currententrychange", render);
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) dispose();
  });
  update();
}
