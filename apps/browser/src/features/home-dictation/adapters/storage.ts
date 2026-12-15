import { siteRule } from "../domain/rules";
export const key = "mods.homeDictation.v1";
export const origins = ["https://*/*", "http://*/*"];
const access: chrome.permissions.Permissions = {
  permissions: ["nativeMessaging"],
  origins,
};
export async function read() {
  const data = (await chrome.storage.local.get(key))[key] as
    { enabled?: unknown; rules?: unknown } | undefined;
  const rules = typeof data?.rules === "string" ? data.rules : "";
  return {
    enabled:
      data?.enabled === true &&
      typeof data.rules === "string" &&
      (await chrome.permissions.contains(access)),
    rules,
  };
}
export async function homeSiteRequirements() {
  return (await read()).enabled ? [origins] : [];
}
export async function save(enabled: boolean, rules: string) {
  siteRule(rules, "");
  if (enabled && !(await chrome.permissions.request(access))) return false;
  await chrome.storage.local.set({ [key]: { enabled, rules } });
  return true;
}
