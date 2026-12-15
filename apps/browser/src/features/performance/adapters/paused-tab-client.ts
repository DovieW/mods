import { PAUSED_TAB_ADDRESS_MESSAGE } from "../../../contracts/performance";
import { restoredAddress } from "../domain/restored-tabs";

export async function readPausedTabAddress(token: string) {
  const response: unknown = await chrome.runtime.sendMessage({
    type: PAUSED_TAB_ADDRESS_MESSAGE,
    token,
  });
  return typeof response === "string" ? restoredAddress(response) : undefined;
}
