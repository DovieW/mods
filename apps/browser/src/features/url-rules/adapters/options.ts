import { editorProfile } from "../../../platform/storage/settings-profiles";
import {
  maxPreviewHops,
  nextNavigationStep,
  orderedRules,
  originPattern,
  requiresSiteAccess,
  type NavigationRuleDraft,
  type UrlRuleReply,
} from "../domain/rules";
import { allowedPatterns, loadUrlRules } from "./storage";

async function send(
  type: string,
  id: string | null,
  value?: NavigationRuleDraft,
) {
  const reply = await chrome.runtime.sendMessage<
    unknown,
    UrlRuleReply | undefined
  >({ type, id, value });
  if (reply && "ok" in reply) return reply;
  throw Error(
    reply && "error" in reply ? reply.error : "Could not update URL rules.",
  );
}

export const urlRulesOptions = {
  async read() {
    const rules = await loadUrlRules(editorProfile());
    return { rules, grants: await allowedPatterns(rules) };
  },
  allow: (draft: Exclude<NavigationRuleDraft, { kind: "loadOnRestore" }>) =>
    chrome.permissions.request({ origins: [originPattern(draft)] }),
  async save(id: string | null, value: NavigationRuleDraft) {
    await send("mods.urlRules.save", id, value);
  },
  async remove(id: string) {
    await send("mods.urlRules.remove", id);
  },
  async run(id: string) {
    const reply = await send("mods.urlRules.run", id);
    if (!reply.run) throw Error("Could not run this rule on open tabs.");
    return reply.run;
  },
};

export async function readUrlRulePreview() {
  const rules = (await loadUrlRules()).filter(requiresSiteAccess);
  const grants = await allowedPatterns(rules);
  const ordered = orderedRules(rules);
  const active = ordered.filter(
    (rule) => !rule.linksOnly && grants.has(originPattern(rule)),
  );
  const missing = ordered.filter(
    (rule) => !rule.linksOnly && !grants.has(originPattern(rule)),
  );
  return {
    maxHops: maxPreviewHops,
    sameSiteLink(url: URL) {
      const linkRules = ordered.filter((rule) => rule.linksOnly);
      const step = nextNavigationStep(
        linkRules.filter((rule) => grants.has(originPattern(rule))),
        url,
      );
      const ungranted = nextNavigationStep(
        linkRules.filter((rule) => !grants.has(originPattern(rule))),
        url,
      );
      return {
        step: step && { label: "Rewrite same-site link", href: step.href },
        missing: ungranted?.rule.source,
      };
    },
    next(url: URL) {
      const step = nextNavigationStep(active, url);
      const ungranted = nextNavigationStep(missing, url);
      return {
        step: step && {
          label:
            step.rule.kind === "redirect"
              ? "Redirect"
              : "Remove query parameters",
          href: step.href,
        },
        missing: ungranted
          ? ungranted.rule.source || "All websites"
          : undefined,
      };
    },
  };
}
