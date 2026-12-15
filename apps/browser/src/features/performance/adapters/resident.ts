import { recorderSnapshot } from "./dashboard";
export async function residentMemory(): Promise<{
  memory?: number;
  status: string;
}> {
  const unavailable = {
    status:
      "Chrome RAM rules paused. Check Desktop Mods and enable recording in Performance.",
  };
  try {
    if (
      !(await chrome.permissions.contains({ permissions: ["nativeMessaging"] }))
    )
      return {
        status:
          "Chrome RAM rules paused. Desktop Mods needs native messaging access in Performance.",
      };
    let bytes: unknown;
    if ((await chrome.runtime.getPlatformInfo()).os === "mac") {
      const result: unknown = await Promise.race([
        chrome.runtime
          .sendNativeMessage("com.doview.browser_mods.memory", {
            action: "resident-v1",
          })
          .catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
      if (!result || typeof result !== "object" || !("resident" in result))
        return {
          status:
            "Chrome RAM rules paused. Install the Desktop Mods memory helper for macOS.",
        };
      bytes = result.resident;
    } else {
      const state = await recorderSnapshot(new AbortController().signal);
      if (
        !state?.running ||
        state.settings.mode !== "recording" ||
        !state.latest
      )
        return unavailable;
      const age = Date.now() - state.latest.at;
      if (!(age >= 0 && age <= 45000))
        return {
          status:
            "Chrome RAM rules paused. Waiting for a fresh Performance sample.",
        };
      bytes = state.latest.chromeResident;
    }
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0)
      return unavailable;
    const memory = bytes / 1048576;
    return {
      memory,
      status: `Chrome resident memory · ${Math.round(memory)} MiB across profiles. Shared pages may count more than once.`,
    };
  } catch {
    return unavailable;
  }
}
