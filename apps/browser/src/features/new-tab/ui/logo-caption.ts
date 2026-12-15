export function mountLogoCaption(sheet: HTMLElement) {
  const caption = document.createElement("span");
  caption.className = "background-logo-name";
  caption.setAttribute("aria-hidden", "true");
  sheet.after(caption);
  let delay: number | undefined;
  let requestedFont = false;

  function hide() {
    window.clearTimeout(delay);
    caption.removeAttribute("data-visible");
  }

  function schedule(event: Event) {
    if (event instanceof PointerEvent && event.pointerType === "touch") return;
    const logo = event.target;
    if (!(logo instanceof HTMLElement) || !logo.dataset.logoName) return;
    if (!requestedFont) {
      requestedFont = true;
      void document.fonts.load("600 11px Nunito").catch(() => {
        // The label can still use the system font.
      });
    }
    hide();
    delay = window.setTimeout(() => {
      if (!logo.isConnected || document.hidden) return;
      const bounds = logo.getBoundingClientRect();
      caption.textContent = logo.dataset.logoName ?? "";
      const inset = caption.offsetWidth / 2 + 6;
      const center = Math.min(
        document.documentElement.clientWidth - inset,
        Math.max(inset, bounds.left + bounds.width / 2),
      );
      caption.style.left = `${center}px`;
      caption.style.top = `${bounds.bottom + 5}px`;
      caption.setAttribute("data-visible", "");
    }, 500);
  }

  sheet.addEventListener("pointerover", schedule);
  sheet.addEventListener("pointerout", hide);
  sheet.addEventListener("focusin", schedule);
  sheet.addEventListener("focusout", hide);
  sheet.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  });
  document.addEventListener("visibilitychange", hide);
  return hide;
}
