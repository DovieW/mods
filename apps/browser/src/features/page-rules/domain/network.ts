import {
  escapeRegex,
  originPattern,
  scopeRegex,
} from "../../../core/rules/scope";
import {
  imageRule,
  orderedPageRules,
  type PageDraft,
  type PageRule,
} from "./rules";

export const firstPageNetworkId = 32001;

export function ruleOrigins(rule: PageDraft) {
  const pattern = originPattern(rule);
  const pages = pattern.startsWith("*://")
    ? [`http${pattern.slice(1)}`, `https${pattern.slice(1)}`]
    : [pattern];
  if (rule.action !== "block-script") return pages;
  const resource = new URL(rule.detail);
  return [
    ...new Set([...pages, `${resource.protocol}//${resource.hostname}/*`]),
  ];
}

export function pageNetworkRules(rules: PageRule[], blockedPage: string) {
  return orderedPageRules(rules).flatMap(
    (rule, index): chrome.declarativeNetRequest.Rule[] => {
      const id = firstPageNetworkId + index * 2;
      if (rule.action === "block-script") {
        return [
          {
            id,
            priority: 1,
            action: { type: "block" },
            condition: {
              resourceTypes: ["script"],
              initiatorDomains: [rule.source],
              ...(rule.exceptions.length
                ? { excludedInitiatorDomains: rule.exceptions }
                : {}),
              regexFilter: `^${escapeRegex(rule.detail)}(?:#.*)?$`,
              isUrlFilterCaseSensitive: true,
            },
          },
        ];
      }
      if (
        rule.action === "hide-element" ||
        rule.action === "dark-element" ||
        rule.action === "protect-shortcut"
      )
        return [];
      const condition: chrome.declarativeNetRequest.RuleCondition = {
        resourceTypes: ["main_frame"],
        regexFilter: scopeRegex(rule) + (rule.scope === "exact" ? "$" : ""),
        isUrlFilterCaseSensitive: true,
        ...(rule.exceptions.length
          ? { excludedRequestDomains: rule.exceptions }
          : {}),
      };
      if (rule.action === "block-site") {
        return [
          {
            id,
            priority: 1000 - index,
            action: {
              type: "redirect",
              redirect: { url: `${blockedPage}?rule=${rule.id}` },
            },
            condition: { ...condition, requestMethods: ["get"] },
          },
          {
            id: id + 1,
            priority: 1000 - index,
            action: { type: "block" },
            condition: { ...condition, excludedRequestMethods: ["get"] },
          },
        ];
      }
      if (!imageRule(rule)) return [];
      return [
        {
          id,
          priority: 300 - index,
          action:
            rule.action === "block-images"
              ? {
                  type: "modifyHeaders",
                  responseHeaders: [
                    {
                      header: "content-security-policy",
                      operation: "append",
                      value: "img-src 'none'",
                    },
                  ],
                }
              : { type: "allow" },
          condition,
        },
      ];
    },
  );
}
