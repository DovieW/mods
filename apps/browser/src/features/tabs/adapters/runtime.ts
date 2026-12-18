import type { BrowserPort } from "../../../platform/chrome/browser";
import { createTabHistory } from "./history";
import { createBatchDiscard } from "./discard";
import { createTabOperations } from "./operations";
export function createTabs(
  chrome: Pick<
    BrowserPort,
    "tabs" | "windows" | "tabGroups" | "storage" | "runtime" | "scripting"
  >,
  confirmed?: (count: number, incognito: boolean) => void,
  customNewTab = false,
) {
  return {
    ...createTabHistory(chrome),
    ...createTabOperations(chrome, confirmed, customNewTab),
    ...createBatchDiscard(chrome, confirmed),
  };
}
