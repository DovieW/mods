import "../../ui/scrollbars";
import { observeToolbarPopup } from "../../platform/chrome/toolbar-popup";
import {
  mountPopup,
  observePopupWidth,
} from "../../features/workspace/public-popup";
import { consumePaletteRequest } from "../../platform/chrome/palette";
import {
  fullPagePopupKey,
  type CapturePanel,
} from "../../contracts/full-page-screenshot";

observeToolbarPopup();
observePopupWidth();
void consumePaletteRequest([fullPagePopupKey]).then(
  async ({ palette, extra }) => {
    const result = extra[fullPagePopupKey] as
      (CapturePanel & { at: number; tab: number }) | undefined;
    if (result && Date.now() - result.at < 60_000) {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (tab?.id === result.tab) {
        const { mountFullPageResult } =
          await import("../../features/clipboard/public-ui");
        mountFullPageResult(result);
        return;
      }
    }
    mountPopup(palette);
  },
);
