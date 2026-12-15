import "../../ui/scrollbars";
import { PAUSED_TAB_HASH_PREFIX } from "../../contracts/performance";
import { mountNewTab } from "../../features/new-tab/public-ui";
import { mountPausedTab } from "../../features/performance/public-paused-tab";

function pauseMarker() {
  return location.hash.startsWith(PAUSED_TAB_HASH_PREFIX) ? location.hash : "";
}

const initialMarker = pauseMarker();
// Chrome can replay a marker as a fragment navigation in an existing New Tab.
window.addEventListener("hashchange", () => {
  if (pauseMarker() !== initialMarker) location.reload();
});

if (!mountPausedTab()) mountNewTab();
