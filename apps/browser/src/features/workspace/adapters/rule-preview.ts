import { httpUrl } from "../../../core/rules/scope";
import { previewLinkRules, type LinkGesture } from "../../link-rules/public";
import { readPageRulePreview } from "../../page-rules/public";
import { readPinRulePreview } from "../../pin-rules/public";
import { readUrlRulePreview } from "../../url-rules/public";

export type RulePreviewInput = {
  address: string;
  source: string;
  gesture: LinkGesture | "address";
  script: string;
};

export async function testUrl(input: RulePreviewInput) {
  const address = httpUrl(input.address.trim());
  const source = httpUrl(input.source.trim());
  const script = httpUrl(input.script.trim());
  if (!address) throw Error("Enter a full HTTP or HTTPS destination URL.");
  if (input.gesture !== "address" && !source)
    throw Error("Enter the full URL of the page containing the link.");
  if (input.script.trim() && !script)
    throw Error("Enter a full HTTP or HTTPS script URL.");

  const [urlRules, pageRules, pins, link] = await Promise.all([
    readUrlRulePreview(),
    readPageRulePreview(),
    readPinRulePreview(),
    source && input.gesture !== "address"
      ? previewLinkRules(source, address, input.gesture)
      : undefined,
  ]);
  const steps: { href: string; label: string }[] = [];
  const missing = new Set<string>();
  if (link?.missing) missing.add(`Link opening rules for ${link.missing}`);
  const seen = new Set<string>();
  let current = address;
  const sameDocument = link?.sameDocument === true;
  if (
    input.gesture === "link" &&
    link?.opensInCurrentTab &&
    !sameDocument &&
    source?.origin === address.origin
  ) {
    const rewrite = urlRules.sameSiteLink(address);
    if (rewrite.missing) missing.add(`URL rule for ${rewrite.missing}`);
    if (rewrite.step) {
      steps.push(rewrite.step);
      current = new URL(rewrite.step.href);
    }
  }
  for (let hop = 0; hop < urlRules.maxHops && !seen.has(current.href); hop++) {
    seen.add(current.href);
    const page = pageRules.at(current, script);
    for (const name of page.missing) missing.add(name);
    if (!sameDocument && page.blocked)
      return {
        link,
        steps,
        address: current.href,
        blocked: page.blocked,
        missing,
        effects: [],
        limited: false,
      };
    const navigation = sameDocument ? undefined : urlRules.next(current);
    if (navigation?.missing) missing.add(`URL rule for ${navigation.missing}`);
    if (!navigation?.step)
      return {
        link,
        steps,
        address: current.href,
        blocked: undefined,
        missing,
        effects: page.effects,
        pinned: pins(current.href),
        limited: false,
      };
    steps.push(navigation.step);
    current = new URL(navigation.step.href);
  }
  return {
    link,
    steps,
    address: current.href,
    blocked: undefined,
    missing,
    effects: [],
    limited: true,
  };
}
