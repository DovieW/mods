export const portName = "mods.home.focus.v1";
export function siteRule(text: string, host: string) {
  let rule = "default";
  const seen = new Set<string>();
  for (const line of text.toLowerCase().split("\n")) {
    if (!line.trim()) continue;
    const [site, action, extra] = line.trim().split(/\s+/);
    if (
      !site ||
      !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(site) ||
      seen.has(site) ||
      extra ||
      !action ||
      !["block", "paste", "enter"].includes(action)
    )
      throw new Error("Invalid site rule");
    seen.add(site);
    if (action === "block" && (host === site || host.endsWith("." + site)))
      rule = "block";
    if (host === site && rule !== "block") rule = action;
  }
  return rule;
}
