import { EMPTY_NEW_TAB_HASH } from "../../../contracts/browser";
import { openChromePage, readChoice } from "../adapters/pages";
import { illustrated } from "../domain/pages";
import { mountNewTab as mountComposer } from "./page";

import { illustration } from "./illustration";
export function mountNewTab() {
  const { page } = readChoice();
  const button = document.querySelector<HTMLButtonElement>("#nt-choose");
  const panel = document.querySelector<HTMLElement>("#nt-panel");
  const host = document.querySelector<HTMLElement>("#nt-controls");
  if (!button || !panel || !host) {
    mountComposer();
    return;
  }
  let render: ReturnType<typeof illustration> | undefined;
  let mounting: Promise<void> | undefined;
  function apply() {
    const next = readChoice();
    if (page === "chat" && next.page === "chat") {
      window.dispatchEvent(new Event("mods-quote"));
      return;
    }
    if (location.hash !== EMPTY_NEW_TAB_HASH) return;
    if (render && illustrated(page) && illustrated(next.page)) {
      document.body.dataset.scene = next.page;
      render(next);
    } else location.reload();
  }
  button.addEventListener("click", () => {
    if (panel.matches(":popover-open")) {
      panel.hidePopover();
      return;
    }
    panel.showPopover();
    panel.querySelector("button")?.focus();
    mounting ??= import("./chooser").then(({ mountChooser }) => {
      mountChooser(host, apply);
    });
  });
  if (page === "chat") {
    mountComposer();
    return;
  }
  document.body.replaceChildren(button, panel);
  document.body.dataset.scene = page;
  if (page === "chrome") {
    void openChromePage().catch(() => {
      const error = document.createElement("p");
      error.className = "nt-error";
      error.textContent =
        "Chrome couldn’t open its page. Choose another page below.";
      document.body.append(error);
      history.replaceState(null, "", EMPTY_NEW_TAB_HASH);
    });
    return;
  }
  if (page === "clock" || illustrated(page)) {
    render = illustration();
    render(readChoice());
  }
  history.replaceState(null, "", EMPTY_NEW_TAB_HASH);
}
