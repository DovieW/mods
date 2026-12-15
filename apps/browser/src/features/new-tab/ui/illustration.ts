import { quoteDisplay } from "./quote-display";
import { imageUrl } from "../adapters/wallpaper";
import { nextLocalDay } from "../domain/quote";
import type { Settings, PageId } from "../domain/pages";

export function illustration() {
  const art = document.createElement("div");
  art.className = "nt-art";
  const view = document.createElement("div");
  view.className = "nt-time";
  const time = document.createElement("time");
  const date = document.createElement("div");
  view.append(time, date);
  const line = document.createElement("blockquote");
  line.className = "nt-quote";
  const source = document.createElement("a");
  source.target = "_blank";
  source.rel = "noopener noreferrer";
  const author = document.createElement("cite");
  line.append(source, author);
  document.body.append(art, view, line);
  const show = quoteDisplay(line, source, author);
  let url = "";
  let revision = 0;
  let loaded: string | undefined;
  const day = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refresh: () => void;
  document.addEventListener("visibilitychange", () => {
    refresh();
  });
  return (choice: Settings & { page: PageId }) => {
    const { page, look, motion, clock, format, position, dim, font, quote } =
      choice;
    art.dataset.scene = page;

    if (page === "custom") {
      art.dataset.fit = choice.fit;
      art.style.setProperty("--wallpaper-color", choice.base);
      art.style.setProperty("--wallpaper-anchor", choice.anchor.toLowerCase());
      art.style.setProperty("--wallpaper-zoom", String(choice.zoom / 100));
      art.style.setProperty(
        "--wallpaper-filter",
        "brightness(" +
          String(choice.brightness) +
          "%) blur(" +
          String(choice.blur) +
          "px)",
      );
      if (loaded !== choice.imageId) {
        loaded = choice.imageId;
        const generation = ++revision;
        void imageUrl()
          .then((next) => {
            if (generation !== revision) {
              if (next) URL.revokeObjectURL(next);
              return;
            }
            if (url) URL.revokeObjectURL(url);
            url = next;
            art.style.setProperty(
              "--wallpaper",
              url ? 'url("' + url + '")' : "none",
            );
          })
          .catch(() => {
            if (generation === revision) {
              loaded = undefined;
              art.style.removeProperty("--wallpaper");
            }
          });
      }
    } else {
      loaded = undefined;
      revision++;
      if (url) URL.revokeObjectURL(url);
      url = "";
      art.style.removeProperty("--wallpaper");
    }
    art.dataset.look = look;
    art.dataset.dim = dim;
    view.dataset.position = position;
    view.dataset.font = line.dataset.font = font;
    time.hidden = !clock;
    date.hidden = !choice.date;
    view.hidden = !clock && !choice.date;
    line.hidden = quote === "Off" || page === "clock";
    const formatTime = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hour12: format === "Local" ? undefined : format === "12 hour",
    });
    refresh = () => {
      clearTimeout(timer);
      art.classList.toggle("nt-moving", motion && !document.hidden);
      if (document.hidden) return;
      const now = new Date();
      if (clock) {
        time.dateTime = now.toISOString();
        time.textContent = formatTime.format(now);
      }
      if (choice.date) date.textContent = day.format(now);
      if (!line.hidden) show(choice, now);
      if (clock || choice.date || quote === "Daily") {
        const delay = clock
          ? 60000 - (now.getTime() % 60000)
          : nextLocalDay(now).getTime() - now.getTime();
        timer = setTimeout(refresh, delay + 10);
      }
    };
    refresh();
  };
}
