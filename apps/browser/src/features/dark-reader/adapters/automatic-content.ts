import { siteStyle } from "../domain/sites";
import { inspectPageBrightness } from "../../../platform/chrome/page-brightness";
import { pagePolicy } from "./automatic-settings";

export async function probeAutomaticDarkReader(triedNative: boolean) {
  if (chrome.extension.inIncognitoContext) return;
  const { allowed, force } = await pagePolicy(location.hostname);
  if (!allowed) return;
  if (triedNative) {
    // Give the site's own listener time to apply its theme.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 750);
    });
  }
  const measure = () =>
    inspectPageBrightness(Boolean(siteStyle(location.hostname)));
  if (!force && measure() !== "bright") {
    // A loading shell may be transparent or covered by a spinner at document_end.
    // Keep first-paint protection while the loading shell is visible.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 750);
    });
    if (measure() !== "bright") return;
  }
  return (
    (await chrome.runtime.sendMessage({ type: "mods.auto-dark.apply" })) ===
    true
  );
}
