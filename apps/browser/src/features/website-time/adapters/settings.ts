export const enabledKey = "mods.websiteTime.enabled";
export const statusKey = "mods.websiteTime.delivery";

const permission: chrome.permissions.Permissions = {
  permissions: ["idle", "nativeMessaging"],
};
const messages = new Map([
  [
    "helper",
    "Install or update the Browser Mods desktop helper on Kubuntu (0.6.3 or later).",
  ],
  [
    "activitywatch_unavailable",
    "Start ActivityWatch on this computer and try again.",
  ],
  [
    "activitywatch_write_failed",
    "ActivityWatch could not save the last interval.",
  ],
  [
    "desktop_focus_unavailable",
    "Start the ActivityWatch desktop window watcher to confirm Chrome foreground time.",
  ],
]);

export async function permitted() {
  return (await isLinux()) && (await chrome.permissions.contains(permission));
}

async function isLinux() {
  return (await chrome.runtime.getPlatformInfo()).os === "linux";
}

export async function isEnabled() {
  return (await chrome.storage.local.get(enabledKey))[enabledKey] === true;
}

export async function requestWebsiteTime(
  request:
    | { action: "website-time-focus-status" }
    | {
        action: "website-time-focus-write";
        hostname: string;
        timestamp: string;
        durationMs: number;
      },
) {
  const reply: unknown = await chrome.runtime
    .sendNativeMessage("com.doview.browser_mods", request)
    .catch(() => undefined);
  if (typeof reply === "object" && reply && "ok" in reply) {
    if (reply.ok === true) return "ok";
    if (
      "code" in reply &&
      typeof reply.code === "string" &&
      messages.has(reply.code)
    )
      return reply.code;
  }
  return "helper";
}

export async function readWebsiteTimeSettings() {
  const [available, enabled, allowed, state] = await Promise.all([
    isLinux(),
    isEnabled(),
    permitted(),
    chrome.storage.session.get(statusKey),
  ]);
  return {
    available,
    enabled,
    allowed,
    issue:
      typeof state[statusKey] === "string"
        ? messages.get(state[statusKey])
        : undefined,
  };
}

export function watchWebsiteTimeSettings(refresh: () => void) {
  const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
    if (Object.hasOwn(changes, enabledKey) || Object.hasOwn(changes, statusKey))
      refresh();
  };
  chrome.storage.onChanged.addListener(changed);
  chrome.permissions.onRemoved.addListener(refresh);
  return () => {
    chrome.storage.onChanged.removeListener(changed);
    chrome.permissions.onRemoved.removeListener(refresh);
  };
}

export async function configureWebsiteTime(
  action: "test" | "enable" | "disable",
) {
  if (action === "disable") {
    await chrome.storage.local.remove(enabledKey);
    return;
  }
  if (!(await chrome.permissions.request(permission)))
    throw new Error(
      "Allow idle detection and the desktop helper to use website time.",
    );
  const status = await requestWebsiteTime({
    action: "website-time-focus-status",
  });
  if (status !== "ok") throw new Error(messages.get(status));
  await chrome.storage.session.remove(statusKey);
  if (action === "enable")
    await chrome.storage.local.set({ [enabledKey]: true });
}
