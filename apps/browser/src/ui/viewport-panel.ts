// A transformed or filtered document root can move fixed-position descendants
// off screen. A manual popover lives in the top layer and doesn't steal focus.
export function mountViewportPanel(
  host: HTMLElement,
  side: "left" | "right",
  signal: AbortSignal,
) {
  const viewport = window.visualViewport;
  function position() {
    const width = viewport?.width ?? innerWidth;
    const height = viewport?.height ?? innerHeight;
    const gap = Math.min(16, width / 24, height / 16);
    const left = viewport?.offsetLeft ?? 0;
    const bottom = innerHeight - height - (viewport?.offsetTop ?? 0);
    const style = host.style;
    style.setProperty("position", "fixed", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty(
      side,
      `${(side === "left" ? left : innerWidth - width - left) + gap}px`,
      "important",
    );
    style.setProperty("bottom", `${Math.max(0, bottom + gap)}px`, "important");
    style.setProperty("--panel-width", `${width - gap * 2}px`);
    style.setProperty("--panel-height", `${height - gap * 2}px`);
  }
  host.style.cssText = "all:initial;z-index:2147483647";
  position();
  host.popover = "manual";
  document.documentElement.append(host);
  host.showPopover();
  viewport?.addEventListener("resize", position, { signal });
  viewport?.addEventListener("scroll", position, { signal });
  signal.addEventListener(
    "abort",
    () => {
      host.remove();
    },
    { once: true },
  );
}

export const panelLayout = `
  :host { all: initial; display:block; overflow:visible !important;
    color-scheme:dark !important; font:14px/1.45 system-ui,sans-serif !important; color:#e6edf3 !important; }
  section { box-sizing:border-box; max-width:var(--panel-width); max-height:var(--panel-height);
    overflow:auto; overscroll-behavior:contain; scrollbar-width:thin; scrollbar-color:#8b949e99 transparent;
    overflow-wrap:anywhere; }
  button,select,label { max-width:100%; min-width:0; }
  button { white-space:normal; overflow-wrap:anywhere; }
  @media print { :host { display:none !important; } }
`;
