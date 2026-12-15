import {
  toolbarPopupPort,
  toolbarPopupClosed,
} from "../../contracts/toolbar-popup";

export function observeToolbarPopup() {
  const lifetime = chrome.runtime.connect({ name: toolbarPopupPort });
  window.addEventListener(
    "pagehide",
    () => {
      lifetime.disconnect();
      void chrome.runtime
        .sendMessage({ type: toolbarPopupClosed })
        .catch(() => {});
    },
    { once: true },
  );
}
