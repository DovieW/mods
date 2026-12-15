import { verifyScriptPage, type ScriptPage } from "./inspect";

function pickElement(expected: string) {
  if (location.href !== expected || document.getElementById("mods-dark-picker"))
    return;
  return new Promise<string | undefined>((resolve) => {
    const widget = document.createElement("aside");
    widget.id = "mods-dark-picker";
    widget.setAttribute("popover", "manual");
    widget.style.cssText =
      "position:fixed;inset:12px 12px auto auto;margin:0;background:#171b23;color:#f1f3f6;font:14px system-ui;padding:10px 14px;border:1px solid #657089;border-radius:8px;";
    const help = document.createElement("span");
    help.setAttribute("role", "status");
    help.textContent = "Click a panel to preview dark colors. ";
    const cancel = document.createElement("button");
    cancel.textContent = "Cancel";
    const accept = document.createElement("button");
    accept.textContent = "Use this element";
    accept.hidden = true;
    widget.append(help, accept, cancel);
    document.documentElement.append(widget);
    widget.showPopover();
    const preview = new CSSStyleSheet();
    let selected = "";
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, preview];

    function selector(element: Element): string {
      const parts: string[] = [];
      for (
        let node: Element | null = element;
        node && parts.length < 14;
        node = node.parentElement
      ) {
        if (
          node.id &&
          /^[a-zA-Z_][a-zA-Z\d_-]*$/.test(node.id) &&
          document.querySelectorAll("#" + node.id).length === 1
        ) {
          return ["#" + node.id, ...parts].join(" > ");
        }
        const parent = node.parentElement;
        const own = CSS.escape(node.localName);
        parts.unshift(
          parent
            ? own +
                ":nth-child(" +
                String(Array.from(parent.children).indexOf(node) + 1) +
                ")"
            : own,
        );
        if (!parent) return parts.join(" > ");
      }
      return "";
    }
    function click(event: MouseEvent) {
      if (
        !event.isTrusted ||
        !(event.target instanceof Element) ||
        widget.contains(event.target)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      selected = selector(event.target);
      accept.hidden = !selected;
      preview.replaceSync(
        selected
          ? `${selected} { background:#171b23 !important;color:#f1f3f6 !important;color-scheme:dark } :is(${selected}) :where(p,span,li,h1,h2,h3,h4,label) {color:inherit !important} :is(${selected}) a {color:#a7caff !important}`
          : "",
      );
      help.textContent = selected
        ? "Previewing dark colors. "
        : "Choose another element. ";
    }
    function close(result?: string) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
        (sheet) => sheet !== preview,
      );
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pagehide", navigate);
      navigation.removeEventListener("currententrychange", navigate);
      widget.remove();
      resolve(result);
    }
    function navigate() {
      close();
    }
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      close();
    }
    cancel.addEventListener("click", navigate);
    accept.addEventListener("click", () => {
      if (selected && location.href === expected) close(selected);
    });
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("pagehide", navigate, { once: true });
    navigation.addEventListener("currententrychange", navigate);
  });
}

export async function chooseDarkElement(source: ScriptPage) {
  const address = new URL(source.url);
  const access = { origins: [`${address.protocol}//${address.hostname}/*`] };
  if (!(await chrome.permissions.request(access)))
    throw Error("Allow access to choose an element on this page.");
  await verifyScriptPage(source);
  const options = await chrome.tabs.getCurrent();
  await chrome.tabs.update(source.id, { active: true });
  const [chosen] = await chrome.scripting.executeScript({
    target: { tabId: source.id },
    func: pickElement,
    args: [source.url],
  });
  const [tab] = await chrome.tabs.query({
    windowId: source.windowId,
    active: true,
  });
  if (tab?.id === source.id && options?.id !== undefined)
    await chrome.tabs.update(options.id, { active: true });
  if (chosen?.result) await verifyScriptPage(source);
  return chosen?.result;
}
