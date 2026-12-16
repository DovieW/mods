import type { Overlay } from "../domain/settings";

export function playbackIndicator() {
  let host: HTMLElement | undefined;
  let label: Text | undefined;
  let owner: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    clearTimeout(timer);
    host?.remove();
    host = undefined;
    label = undefined;
    owner = undefined;
  }
  function show(text: string, view: Overlay, playerId?: number) {
    clear();
    if (!view.enabled || !view.duration) return;
    const node = document.createElement("div");
    node.className = "browser-mods-playback-indicator";
    node.setAttribute("popover", "manual");
    const shadow = node.attachShadow({ mode: "closed" });
    const style = new CSSStyleSheet();
    const offset = "clamp(12px, 8vh, 72px)";
    const top =
      view.position === "center"
        ? "50%"
        : view.position === "top"
          ? offset
          : "auto";
    const bottom = view.position === "bottom" ? offset : "auto";
    const light = view.theme === "light";
    const color = light
      ? "250 252 255"
      : view.theme === "black"
        ? "0 0 0"
        : "19 25 38";
    style.replaceSync(`
 :host {all:initial!important;display:block!important;position:fixed!important;inset:${top} auto ${bottom} 50%!important;translate:-50% ${view.position === "center" ? "-50%" : "0"}!important;
 width:max-content!important;height:max-content!important;pointer-events:none!important;z-index:2147483647!important}
 .pill {box-sizing:border-box;display:flex;align-items:center;gap:.55em;padding:${view.padding}px ${view.padding * 1.65}px;
 border-radius:999px;background:rgb(${color} / ${view.opacity}%);color:${light ? "#111827" : "#f8faff"};
 border:1px solid ${light ? "#11182726" : "#ffffff30"};box-shadow:0 5px 22px #0004,0 1px 4px #0002;
 font:650 ${view.size}px/1.25 system-ui,sans-serif;font-variant-numeric:tabular-nums;white-space:nowrap}
 svg {width:1.18em;height:1.18em;color:${light ? "#1854a1" : "#9dceff"}}
 `);
    shadow.adoptedStyleSheets = [style];
    const status = document.createElement("div");
    status.className = "pill";
    status.setAttribute("role", "status");
    if (view.icon) {
      const ns = "http://www.w3.org/2000/svg";
      const icon = document.createElementNS(ns, "svg");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(ns, "path");
      path.setAttribute(
        "d",
        text.endsWith("×")
          ? "M3.4 18a10 10 0 1 1 17.2 0H3.4ZM12 14l5-6M6 10l1 1M12 5v1"
          : text.startsWith("−")
            ? "M12 6l-7 6 7 6M20 6l-7 6 7 6"
            : "M4 6l7 6-7 6M12 6l7 6-7 6",
      );
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "2");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      icon.append(path);
      status.append(icon);
    }
    owner = playerId;
    label = document.createTextNode(text);
    status.append(label);
    shadow.append(status);
    document.documentElement.append(node);
    host = node;
    try {
      node.showPopover();
    } catch {
      node.removeAttribute("popover");
    }
    if (matchMedia("(prefers-reduced-motion: no-preference)").matches)
      status.animate(
        [
          { opacity: 1, offset: 1 - Math.min(170 / view.duration, 0.25) },
          { opacity: 0 },
        ],
        { duration: view.duration, fill: "forwards" },
      );
    timer = setTimeout(clear, view.duration);
  }
  function updateRate(id: number, rate: number) {
    if (owner === id && label) label.data = `${rate}×`;
  }
  function forget(id: number) {
    if (owner === id) clear();
  }
  return { clear, show, updateRate, forget };
}
