import {
  defaultRule,
  defaults,
  parsePolicy,
  type Policy,
} from "../domain/auto-discard";
export const policyKey = "mods.tabs.autoDiscard.v1";
export const reportKey = policyKey + ".report";
export type Report = { status: string; at: number; rows: string[] };
export async function readPolicy() {
  const raw: unknown = (await chrome.storage.local.get(policyKey))[policyKey];
  return parsePolicy(raw) ?? defaults;
}
export async function savePolicy(value: Policy) {
  if (chrome.extension.inIncognitoContext) throw Error("Use a regular window.");
  await chrome.storage.local.set({ [policyKey]: value });
}
export async function report(policy?: Policy): Promise<Report> {
  if (chrome.extension.inIncognitoContext) throw Error("Use a regular window.");
  const result: Report | undefined = policy
    ? await chrome.runtime.sendMessage({ type: "autoDiscardPreview", policy })
    : ((await chrome.storage.session.get(reportKey))[reportKey] as
        Report | undefined);
  if (!policy && !result)
    throw Error(
      "No scheduled check yet. Save an enabled rule in Dry run or automatic mode and wait one minute.",
    );
  if (!result)
    throw Error("Unable to check tabs. Verify that Tab switching is enabled.");
  return result;
}

export async function protectSite(host: string, protect: boolean) {
  const raw: unknown = (await chrome.storage.local.get(policyKey))[policyKey];
  const policy = parsePolicy(raw ?? defaults);
  if (!policy) throw Error("Invalid discard settings");
  const quick = {
    ...defaultRule,
    name: "Quick site protection",
    trigger: "protect" as const,
    scope: "domain" as const,
    source: host,
    subdomains: false,
  };
  const rules = policy.rules.filter(
    (rule) =>
      !Object.entries(quick).every(
        ([key, value]) =>
          JSON.stringify(Reflect.get(rule, key)) === JSON.stringify(value),
      ),
  );
  if (protect) rules.unshift(quick);
  const next = parsePolicy({ ...policy, rules });
  if (!next) throw Error("Check discard rule limit");
  await savePolicy(next);
}
