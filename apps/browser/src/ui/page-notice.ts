import { defaultOverlaySeconds } from "../contracts/overlay";
import {
  readNoticeTime,
  type NoticeType,
} from "../platform/storage/overlay-times";
const css = `
  :host { all: initial; position: fixed; inset: auto 18px 18px auto; z-index: 2147483647;
    max-width: calc(100vw - 36px); color: #e6edf3; color-scheme: dark;
    font: 14px/1.45 system-ui, sans-serif; }
  :host([data-side="left"]) { inset: auto auto 18px 18px; }
  section { box-sizing: border-box; width: 340px; max-width: 100%; padding: 14px 16px;
    background: #161b22; border: 1px solid #30363d; border-radius: 14px;
    box-shadow: 0 8px 24px #0005; overflow-wrap: anywhere; }
  strong { display: block; padding-right: 26px; }
  p { margin: 5px 0 10px; color: #b7c2cf; }
  div { display: flex; flex-wrap: wrap; gap: 7px; }
  button { font: inherit; color: inherit; background: #21262d; border: 1px solid #3b434d;
    border-radius: 8px; padding: 5px 10px; cursor: pointer; }
  button:hover { background: #30363d; }
  button:focus-visible { outline: 2px solid #58a6ff; outline-offset: 2px; }
  button.close { position: absolute; right: 10px; top: 9px; padding: 3px 9px; }
`;

type Action = { label: string; run: () => Promise<void> | void };

export function pageNotice(
  type: NoticeType,
  title: string,
  description: string,
  actions: Action[],
  onDismiss: () => void,
  side: "left" | "right" = "right",
) {
  const host = document.createElement("div");
  host.dataset.browserModsNotice = title;
  host.dataset.side = side;
  const root = host.attachShadow({ mode: "closed" });
  const style = new CSSStyleSheet();
  style.replaceSync(css);
  root.adoptedStyleSheets = [style];
  const body = document.createElement("section");
  body.role = "region";
  body.setAttribute("aria-label", title);
  const heading = document.createElement("strong");
  heading.textContent = title;
  const text = document.createElement("p");
  text.role = "status";
  text.textContent = description;
  const buttons = document.createElement("div");
  const close = document.createElement("button");
  close.className = "close";
  close.type = "button";
  close.textContent = "×";
  close.setAttribute("aria-label", "Dismiss");
  close.addEventListener("click", (event) => {
    if (event.isTrusted) onDismiss();
  });
  for (const { label, run } of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", (event) => {
      if (!event.isTrusted || button.disabled) return;
      busy++;
      schedule();
      button.disabled = true;
      void Promise.resolve(run())
        .catch((reason: unknown) => {
          text.textContent =
            reason instanceof Error
              ? reason.message
              : "Browser Mods could not complete that action.";
        })
        .finally(() => {
          busy--;
          schedule();
          button.disabled = false;
        });
    });
    buttons.append(button);
  }
  body.append(heading, close, text, buttons);
  root.append(body);
  let seconds = 0;
  let busy = 0;
  let hovering = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  const { signal } = controller;
  function schedule() {
    clearTimeout(timer);
    if (
      !seconds ||
      signal.aborted ||
      hovering ||
      busy ||
      root.activeElement ||
      document.hidden
    )
      return;
    timer = setTimeout(onDismiss, seconds * 1000);
  }
  host.addEventListener(
    "pointerenter",
    () => {
      hovering = true;
      schedule();
    },
    { signal },
  );
  host.addEventListener(
    "pointerleave",
    () => {
      hovering = false;
      schedule();
    },
    { signal },
  );
  root.addEventListener("focusin", schedule, { signal });
  root.addEventListener(
    "focusout",
    () => {
      queueMicrotask(schedule);
    },
    { signal },
  );
  document.addEventListener("visibilitychange", schedule, { signal });

  void readNoticeTime(type)
    .catch(() => defaultOverlaySeconds)
    .then((time) => {
      if (signal.aborted || !time) return;
      document.documentElement.append(host);
      seconds = time;
      schedule();
    });
  return () => {
    controller.abort();
    clearTimeout(timer);
    host.remove();
  };
}
