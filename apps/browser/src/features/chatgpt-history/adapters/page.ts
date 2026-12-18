export const panel = location.search === "?panel";
const key = (id: string) =>
  "mods.chatHistory.scroll." + id + (panel ? ".panel" : ".page");
export function scrollPosition(id: string) {
  try {
    return Math.max(0, Number(localStorage.getItem(key(id))) || 0);
  } catch {
    return 0;
  }
}
export function remember(id: string, offset: number) {
  try {
    localStorage.setItem(key(id), String(offset));
  } catch {
    /* Storage may be disabled. */
  }
}
export function watchVisibility(change: (visible: boolean) => void) {
  let active =
    !panel || window === parent || !window.frameElement?.hasAttribute("hidden");
  const refresh = () => {
    change(active && !document.hidden);
  };
  const onMessage = (e: MessageEvent<unknown>) => {
    if (e.source !== parent || e.origin !== location.origin || !panel) return;
    if (e.data === "mods.panel.pause" || e.data === "mods.panel.show") {
      active = e.data === "mods.panel.show";
      refresh();
    }
  };
  window.addEventListener("message", onMessage);
  document.addEventListener("visibilitychange", refresh);
  refresh();
  return () => {
    window.removeEventListener("message", onMessage);
    document.removeEventListener("visibilitychange", refresh);
  };
}
