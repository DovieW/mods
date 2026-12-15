import "./scrollbars.css";

// One thumb for the active scroller. Leave native controls and the browser
// top layer alone so focus and forced-color preferences continue to work.
const root = document.documentElement;
const thumb = document.createElement("div");
thumb.className = "mods-scroll-thumb";
thumb.setAttribute("aria-hidden", "true");
let active: Element | undefined;
let frame = 0,
  timer = 0;
let dragging: { y: number; start: number; ratio: number } | undefined;
const native = "textarea,select,dialog,[popover]";
function hide() {
  if (dragging) return;
  thumb.removeAttribute("data-show");
  active = undefined;
}
function schedule(element: Element) {
  if (dragging && active !== element) return;
  active = element;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (!active || !active.isConnected) {
      hide();
      return;
    }
    const { clientHeight: h, scrollHeight: total, scrollTop } = active;
    if (total <= h || h < 24) {
      hide();
      return;
    }
    const box =
      active === root
        ? { right: root.clientWidth, top: 0 }
        : active.getBoundingClientRect();
    const size = Math.max(24, (h * h) / total);
    thumb.style.height = String(size) + "px";
    thumb.style.top =
      String(box.top + ((h - size) * scrollTop) / (total - h)) + "px";
    thumb.style.left = String(box.right - 13) + "px";
    if (!thumb.isConnected) document.body.append(thumb);
    thumb.setAttribute("data-show", "");
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!thumb.matches(":hover")) hide();
    }, 900);
  });
}
function hover(event: PointerEvent) {
  if (dragging || event.target === thumb || !(event.target instanceof Element))
    return;
  if (event.target.closest(native)) return;
  let el: Element | null = event.target;
  while (el && el !== root) {
    if (
      el.scrollHeight > el.clientHeight &&
      /auto|scroll/.test(getComputedStyle(el).overflowY)
    )
      break;
    el = el.parentElement;
  }
  if (el && el.scrollHeight > el.clientHeight) schedule(el);
}
thumb.addEventListener("pointerdown", (e) => {
  if (!active || e.button !== 0) return;
  e.preventDefault();
  thumb.setPointerCapture(e.pointerId);
  dragging = {
    y: e.clientY,
    start: active.scrollTop,
    ratio:
      (active.scrollHeight - active.clientHeight) /
      Math.max(1, active.clientHeight - thumb.offsetHeight),
  };
});
thumb.addEventListener("pointermove", (e) => {
  if (dragging && active)
    active.scrollTop =
      dragging.start + (e.clientY - dragging.y) * dragging.ratio;
});
thumb.addEventListener("lostpointercapture", () => {
  dragging = undefined;
  if (active) schedule(active);
});
thumb.addEventListener("pointerleave", () => {
  if (active) schedule(active);
});
const colors = matchMedia("(forced-colors: active)");
function enable() {
  root.classList.toggle("overlay-scroll", !colors.matches);
  hide();
}
colors.addEventListener("change", enable);
enable();
document.addEventListener(
  "pointerover",
  (event) => {
    if (!colors.matches) hover(event);
  },
  { passive: true },
);
document.addEventListener(
  "scroll",
  (event) => {
    if (colors.matches) return;
    const el = event.target === document ? root : event.target;
    if (el instanceof Element && !el.closest(native)) schedule(el);
  },
  { capture: true, passive: true },
);
window.addEventListener("resize", hide);
