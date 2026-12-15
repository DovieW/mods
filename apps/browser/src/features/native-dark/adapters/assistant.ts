import { aiRequest } from "../../../platform/chrome/ai-helper";
import type { DarkControl } from "../domain/rules";
import { themeCandidates } from "./appearance";

export async function assistedThemeControl(
  target: chrome.scripting.InjectionTarget,
  pageUrl: string,
): Promise<DarkControl | undefined> {
  const path: string[] = [];
  for (let step = 0; step < 3; step++) {
    const [result] = await chrome.scripting.executeScript({
      target,
      func: themeCandidates,
      args: ["", path],
    });
    const candidates = result?.result?.candidates;
    if (!candidates?.length) return;
    const reply = await aiRequest({
      action: "theme-choice",
      controls: candidates,
    });
    if (
      !("index" in reply) ||
      typeof reply.index !== "number" ||
      !Number.isInteger(reply.index)
    )
      return;
    const choice = candidates[reply.index - 1];
    if (!choice) return;
    const tab = await chrome.tabs.get(target.tabId).catch(() => undefined);
    if (!tab?.active || tab.pendingUrl || tab.url !== pageUrl || tab.incognito)
      return;
    const [changed] = await chrome.scripting.executeScript({
      target,
      func: themeCandidates,
      args: [choice, path],
    });
    const resultOfClick = changed?.result?.applied;
    if (!resultOfClick) return;
    if (resultOfClick.dark) return { kind: "appearance", label: choice, path };
    path.push(choice);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 280);
    });
  }
}
