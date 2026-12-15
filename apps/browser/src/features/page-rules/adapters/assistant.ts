import type * as z from "zod/mini";
import type { cosmeticRuleTarget } from "../domain/cosmetic";
import { rewriteSummary, type rewriteChange } from "../domain/rewrite-settings";
import { sha256 } from "../../../platform/crypto/sha256";
import { readRuleSettings } from "./storage";

export async function saveCosmeticPageRule(
  target: z.infer<typeof cosmeticRuleTarget>,
) {
  const result: { ruleId?: string; error?: string } | undefined =
    await chrome.runtime.sendMessage({
      type: "mods.pageRules.assistantHide",
      ...target,
    });
  if (!result?.ruleId)
    throw Error(result?.error ?? "Could not save the Hide element rule.");
  return result.ruleId;
}

export async function saveDocumentRewrite(target: {
  tabId: number;
  documentId: string;
  address: string;
  profile: string;
  source: string;
  scriptSource: string;
  scope: "page" | "site";
  reloadOnly: boolean;
}) {
  const result:
    { ruleId?: string; ready?: boolean; error?: string } | undefined =
    await chrome.runtime.sendMessage({
      type: "mods.pageRules.assistantRewrite",
      ...target,
    });
  if (!result?.ruleId)
    throw Error(result?.error ?? "Could not save the document rewrite rule.");
  return result;
}

export async function readRewriteRules(profile: string) {
  const { rules } = await readRuleSettings(profile);
  return rules.flatMap((rule, index) =>
    rule.action === "remove-document-text"
      ? [{ ...rewriteSummary(rule), position: index + 1 }]
      : [],
  );
}

export async function readRewriteRule(profile: string, id: string) {
  const { rules } = await readRuleSettings(profile);
  const index = rules.findIndex(
    (rule) => rule.id === id && rule.action === "remove-document-text",
  );
  const rule = rules[index];
  if (!rule) return;
  return {
    ...rewriteSummary(rule),
    version: await sha256(JSON.stringify([index, rule])),
  };
}

export async function changeRewriteRule(change: z.infer<typeof rewriteChange>) {
  const result: { id?: string; error?: string } | undefined =
    await chrome.runtime.sendMessage({
      type: "mods.pageRules.assistantChangeRewrite",
      change,
    });
  if (!result?.id)
    throw Error(result?.error ?? "Could not update the rewrite rule.");
  return result.id;
}

export async function reloadWithRewriteRules(
  tabId: number,
  address: string,
  windowId: number,
  documentId: string,
) {
  const result: { ok?: boolean; error?: string } | undefined =
    await chrome.runtime.sendMessage({
      type: "mods.pageRules.reloadWithRules",
      tabId,
      address,
      windowId,
      documentId,
    });
  if (!result?.ok) throw Error(result?.error ?? "Could not reload with rules.");
}

export async function documentRewriteStatus(tabId: number) {
  const result:
    { ready?: boolean; error?: string; outcome?: string } | undefined =
    await chrome.runtime.sendMessage({
      type: "mods.pageRules.rewriteStatus",
      tabId,
    });
  if (!result) throw Error("Document rewrite status is unavailable.");
  return result;
}
