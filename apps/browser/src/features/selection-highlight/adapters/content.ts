import {
  selectedTextPattern,
  shouldHighlight,
  type HighlightSettings,
} from "../domain/settings";
import { highlightGrantsKey, highlightKey, loadHighlight } from "./storage";

const highlight = "dovies-browser-mods-selection";
const maxNodes = 6_000;
const maxCharacters = 300_000;
const maxMatches = 600;
const ignored =
  "input, textarea, select, option, [contenteditable], [hidden], script, style, noscript, template";

function eligible(node: Node | null) {
  const element = node instanceof Element ? node : node?.parentElement;
  return !!element && !element.closest(ignored);
}

export function startSelectionHighlight() {
  let settings: HighlightSettings | undefined;
  let nodes: Set<Text> | undefined;
  let term = "";
  let frame = 0;
  let revision = 0;

  function add(root: Node, budget: number) {
    if (!nodes || budget <= 0 || nodes.size >= maxNodes) return 0;
    if (root instanceof Text) {
      if (eligible(root)) nodes.add(root);
      return 1;
    }
    if (!eligible(root)) return 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let seen = 0;
    let node = walker.nextNode();
    while (node && seen < budget && nodes.size < maxNodes) {
      if (node instanceof Text && eligible(node)) nodes.add(node);
      seen++;
      node = walker.nextNode();
    }
    return seen;
  }

  const mutation = new MutationObserver((records) => {
    if (!nodes) return;
    let remaining = maxNodes;
    for (const record of records) {
      for (const node of record.addedNodes) {
        remaining -= add(node, remaining);
        if (remaining <= 0) break;
      }
      if (remaining <= 0) break;
    }
    schedule();
  });

  function clear() {
    CSS.highlights.delete(highlight);
    mutation.disconnect();
    nodes = undefined;
    term = "";
  }

  function paint() {
    frame = 0;
    const selection = document.getSelection();
    const text = selection?.toString().trim() ?? "";
    if (
      !settings ||
      !selection ||
      selection.isCollapsed ||
      !eligible(selection.anchorNode) ||
      !eligible(selection.focusNode) ||
      text.length < 2 ||
      text.length > 160
    ) {
      clear();
      return;
    }
    term = text;
    if (!nodes) {
      nodes = new Set();
      add(document.body, maxNodes);
      mutation.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }
    const pattern = selectedTextPattern(term, settings);
    const matches = new Highlight();
    let characters = 0;
    for (const node of nodes) {
      if (!node.isConnected || !eligible(node)) {
        nodes.delete(node);
        continue;
      }
      const remaining = maxCharacters - characters;
      if (remaining <= 0 || matches.size >= maxMatches) break;
      const sample = node.data.slice(0, remaining);
      characters += sample.length;
      for (const match of sample.matchAll(pattern)) {
        const range = new Range();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        matches.add(range);
        if (matches.size >= maxMatches) break;
      }
    }
    CSS.highlights.delete(highlight);
    if (matches.size) CSS.highlights.set(highlight, matches);
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function detach() {
    document.removeEventListener("selectionchange", schedule);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    settings = undefined;
    clear();
  }

  async function reconcile() {
    const current = ++revision;
    const value = await loadHighlight();
    if (current !== revision) return;
    if (!shouldHighlight(value.settings, value.grants, location.hostname)) {
      dispose();
      return;
    }
    settings = value.settings;
    document.addEventListener("selectionchange", schedule);
    if (term || document.getSelection()?.isCollapsed === false) schedule();
  }

  function change(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (
      area === "local" &&
      (highlightKey in changes || highlightGrantsKey in changes)
    )
      void reconcile().catch(dispose);
  }
  function hide(event: PageTransitionEvent) {
    if (!event.persisted) dispose();
    else {
      revision++;
      detach();
    }
  }
  function resume(event: PageTransitionEvent) {
    if (event.persisted) void reconcile().catch(dispose);
  }
  function dispose() {
    revision++;
    detach();
    chrome.storage.onChanged.removeListener(change);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", resume);
  }

  chrome.storage.onChanged.addListener(change);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", resume);
  void reconcile().catch(dispose);
}
