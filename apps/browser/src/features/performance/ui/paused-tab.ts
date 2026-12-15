import { PAUSED_TAB_HASH_PREFIX } from "../../../contracts/performance";
import { readPausedTabAddress } from "../adapters/paused-tab-client";

export function mountPausedTab() {
  const hash = location.hash;
  if (window.top !== window || !hash.startsWith(PAUSED_TAB_HASH_PREFIX))
    return false;
  const template = document.querySelector<HTMLTemplateElement>(
    "#paused-tab-template",
  );
  if (!template) return false;
  document.body.replaceChildren(template.content.cloneNode(true));
  document.title = "Page paused · Browser Mods";
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) icon.href = "mod-icons/performance.svg";
  const destination = document.querySelector("#paused-tab-destination");
  const load = document.querySelector<HTMLButtonElement>("#load-page");
  if (!destination || !load) return true;

  void (async () => {
    const url = await readPausedTabAddress(
      hash.slice(PAUSED_TAB_HASH_PREFIX.length),
    ).catch(() => undefined);
    if (location.hash !== hash) return;
    if (!url) {
      destination.textContent = "This tab has no recoverable page address.";
      return;
    }
    document.title = `Page paused · ${url.host}`;
    const label = url.host + (url.pathname === "/" ? "" : url.pathname);
    destination.textContent =
      label.length > 160 ? label.slice(0, 160) + "…" : label;
    load.hidden = false;
    load.addEventListener("click", (event) => {
      if (event.isTrusted && location.hash === hash) location.replace(url.href);
    });
  })();
  return true;
}
