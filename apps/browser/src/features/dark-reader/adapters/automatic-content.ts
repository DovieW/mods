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
  if (
    force ||
    inspectPageBrightness(Boolean(siteStyle(location.hostname))) === "bright"
  )
    return (
      (await chrome.runtime.sendMessage({ type: "mods.auto-dark.apply" })) ===
      true
    );
}
