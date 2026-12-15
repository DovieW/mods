import "../../ui/scrollbars";
import { mountWaitingTab } from "../../features/tab-load/public-ui";
mountWaitingTab(() => chrome.runtime.sendMessage("mods.tabLoad.openNow"));
