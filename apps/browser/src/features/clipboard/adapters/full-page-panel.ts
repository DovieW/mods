import { mountViewportPanel, panelLayout } from "../../../ui/viewport-panel";
import type { CapturePanel } from "../../../contracts/full-page-screenshot";

export type PanelWindow = Window & {
  __modsFullPagePanel?: HTMLElement;
  __modsPanelLife?: AbortController;
  __modsCaptureRequest?: CapturePanel;
};

export function removeCapturePanel() {
  const page = window as PanelWindow;
  page.__modsPanelLife?.abort();
  delete page.__modsPanelLife;
  delete page.__modsCaptureRequest;
  delete page.__modsFullPagePanel;
}

// Chrome serializes this function into the extension's isolated world.
export function queueCapturePanel(info: CapturePanel) {
  (window as PanelWindow).__modsCaptureRequest = info;
}

// Consume only the latest request in this document's isolated world.
export function showCapturePanel() {
  const page = window as PanelWindow;
  const info = page.__modsCaptureRequest;
  if (!info) return;
  renderPanel(page, info);
}

function renderPanel(page: PanelWindow, info: CapturePanel) {
  removeCapturePanel();
  const controller = new AbortController();
  page.__modsPanelLife = controller;
  const host = document.createElement("div");
  page.__modsFullPagePanel = host;

  const shadow = host.attachShadow({ mode: "closed" });
  const style = new CSSStyleSheet();
  style.replaceSync(`
    ${panelLayout}
    section { width:380px; background:#171c23; color:#eef3fa;
      border:1px solid #566070; border-radius:10px; padding:14px; box-shadow:0 4px 24px #0006; font:14px/1.4 system-ui; }
    strong { font-size:15px; } p { margin:6px 0 10px; overflow-wrap:anywhere; }
    button,select { font:inherit; color:inherit; background:#232c37; border:1px solid #627184; border-radius:5px;
      padding:5px 8px; margin:2px; cursor:pointer; }
    .controls { display:flex; flex-wrap:wrap; align-items:end; gap:6px; }
    label { display:grid; gap:3px; font-size:12px; }
    .controls button,.controls select { margin:0; }
    button:focus-visible,select:focus-visible { outline:2px solid #90c8ff; }
    button:disabled { opacity:.6; cursor:wait; } [data-close] { float:right; padding:0 6px; }

  `);
  shadow.adoptedStyleSheets = [style];
  const panel = document.createElement("section");
  panel.setAttribute("aria-label", "Full-page screenshot");
  const title = document.createElement("strong");
  title.textContent = "Full-page screenshot";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = info.status;
  const close = document.createElement("button");
  close.type = "button";
  close.dataset.close = "";
  close.textContent = "×";
  close.setAttribute("aria-label", "Dismiss screenshot actions");
  close.onclick = (event) => {
    if (event.isTrusted) {
      if (page.__modsFullPagePanel === host) removeCapturePanel();
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { signal } = controller;
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
    },
    { once: true },
  );
  document.addEventListener("visibilitychange", schedule, { signal });
  function schedule() {
    clearTimeout(timer);
    if (
      !info.seconds ||
      document.hidden ||
      !host.isConnected ||
      host.matches(":hover") ||
      shadow.activeElement ||
      shadow.querySelector(":disabled")
    )
      return;
    timer = setTimeout(() => {
      if (page.__modsFullPagePanel !== host) return;
      removeCapturePanel();
    }, info.seconds * 1000);
  }
  host.addEventListener("pointerenter", () => {
    clearTimeout(timer);
  });
  host.addEventListener("pointerleave", schedule);
  shadow.addEventListener("focusin", () => {
    clearTimeout(timer);
  });
  shadow.addEventListener("focusout", () => {
    queueMicrotask(schedule);
  });
  const controls = document.createElement("div");
  controls.className = "controls";
  function button(label: string, action: string | (() => string)) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.onclick = (event) => {
      if (!event.isTrusted) return;
      clearTimeout(timer);
      element.disabled = true;
      const selected = typeof action === "function" ? action() : action;
      if (selected === "screenshot-pdf" || selected === "print-pdf")
        status.textContent = "Saving PDF…";
      void chrome.runtime
        .sendMessage({
          type: "mods.full-page",
          id: info.id,
          action: selected,
        })
        .then(
          (reply: unknown) => {
            if (
              reply &&
              typeof reply === "object" &&
              "status" in reply &&
              typeof reply.status === "string"
            )
              status.textContent = reply.status;
            if (
              reply &&
              typeof reply === "object" &&
              "printDialog" in reply &&
              reply.printDialog === true &&
              !controls.querySelector("[data-print-dialog]")
            )
              button(
                "Open Chrome print dialog",
                "print-dialog",
              ).dataset.printDialog = "";
            if (
              reply &&
              typeof reply === "object" &&
              "copyPath" in reply &&
              reply.copyPath === true &&
              !controls.querySelector("[data-copy-path]")
            )
              button("Copy saved path", "copy-path").dataset.copyPath = "";
          },
          () => {
            status.textContent =
              "The screenshot action could not be completed.";
          },
        )
        .finally(() => {
          element.disabled = false;
          schedule();
        });
    };
    controls.append(element);
    return element;
  }
  if (info.phase === "progress") button("Cancel", "cancel");
  if (info.phase === "retry") button("Try scroll and stitch", "retry");
  if (info.phase === "ready") {
    const layout = document.createElement("select");
    layout.setAttribute("aria-label", "PDF layout");
    for (const [value, label] of [
      ["screenshot-pdf", "Screenshot appearance"],
      ["print-pdf", "Searchable print layout"],
    ]) {
      const option = document.createElement("option");
      option.value = value ?? "";
      option.textContent = label ?? "";
      layout.append(option);
    }
    const format = document.createElement("label");
    format.append("PDF layout", layout);
    controls.append(format);
    button("Save PDF & copy path", () => layout.value);
    button("Open crop editor", "editor");
  }
  panel.append(close, title, status);
  if (info.detail) {
    const detail = document.createElement("p");
    detail.style.color = "#9eacbc";
    detail.textContent = info.detail;
    panel.append(detail);
  }
  panel.append(controls);
  shadow.append(panel);
  mountViewportPanel(host, "right", signal);
  schedule();
}
