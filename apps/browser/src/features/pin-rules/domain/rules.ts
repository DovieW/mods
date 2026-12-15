import { ruleListLimit } from "../../../core/settings-profiles/model";
import * as z from "zod/mini";
import {
  httpUrl,
  matchesScope,
  normalizeScope,
  scopeFields,
} from "../../../core/rules/scope";

export const maxPinRules = 50;
const ruleFields = {
  ...scopeFields,
  enabled: z.boolean(),
  onLoad: z.boolean(),
  onActivate: z.boolean(),
};
const draft = z.object(ruleFields);
const ruleId = z.uuid();
const storedRule = z.object({ ...ruleFields, id: ruleId });

export type PinRuleDraft = z.infer<typeof draft>;
export type PinRule = z.infer<typeof storedRule>;
export type PinRunResult = { pinned: number; skipped: number };
export type PinRuleReply = { ok: true; run?: PinRunResult } | { error: string };

export const pinRuleRequest = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mods.pinRules.save"),
    id: z.nullable(ruleId),
    rule: draft,
  }),
  z.object({
    type: z.literal(["mods.pinRules.remove", "mods.pinRules.run"]),
    id: ruleId,
  }),
]);

export function readPinRules(value: unknown) {
  const rules = new Map<string, PinRule>();
  if (Array.isArray(value)) {
    for (const item of value.slice(
      0,
      ruleListLimit(value as unknown[], maxPinRules),
    ) as unknown[]) {
      const parsed = storedRule.safeParse(item);
      const rule = parsed.success && normalizeScope(parsed.data);
      if (rule && !rules.has(rule.id)) rules.set(rule.id, rule);
    }
  }
  return [...rules.values()];
}

export function matchesPinRule(rules: readonly PinRule[], address: string) {
  const url = httpUrl(address);
  return !!url && rules.some((rule) => rule.enabled && matchesScope(rule, url));
}
