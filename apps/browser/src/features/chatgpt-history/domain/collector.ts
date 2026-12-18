import { providers, type Site } from "./providers";
export const activeKey = "mods.chatHistory.collector";
export function session(raw: unknown) {
  if (typeof raw !== "string" || !raw) return;
  const [id, names, key] = raw.split("|");
  if (!id || !names) return;
  return {
    id,
    sites: providers.filter((s) => names.split(",").includes(s)),
    key: key === "key",
  };
}
export function sessionKey(id: string, sites: Site[], key: boolean) {
  return sites.length
    ? [id, sites.join(","), key ? "key" : "off"].join("|")
    : "";
}
export type Observation = {
  title: string;
  url: string;
  visit: boolean;
  project: string;
  created?: number;
  updated?: number;
};
export function dateValue(value: unknown, now: number) {
  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 946684800000 &&
    value <= now + 60000
  )
    return value;
  return 0;
}
