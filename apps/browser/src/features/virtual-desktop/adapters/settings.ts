export const desktopHelperHost = "com.doview.browser_mods";
const access: chrome.permissions.Permissions = {
  permissions: ["nativeMessaging"],
};

export async function desktopHelperStatus() {
  if (!(await chrome.permissions.contains(access))) return { access: false };
  const response: unknown = await chrome.runtime
    .sendNativeMessage(desktopHelperHost, { action: "status" })
    .catch(() => undefined);
  if (
    response &&
    typeof response === "object" &&
    "version" in response &&
    typeof response.version === "string"
  )
    return { access: true, version: response.version };
  return { access: true };
}
export function allowDesktopHelper() {
  return chrome.permissions.request(access);
}
