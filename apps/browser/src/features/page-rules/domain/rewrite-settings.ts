import * as z from "zod";
import { validatePageRule, type PageRule } from "./rules";

export const rewriteEdit = z.strictObject({
  name: z.string().max(120).nullable(),
  source: z.string().max(1024).nullable(),
  scope: z.enum(["exact", "path", "domain"]).nullable(),
  subdomains: z.boolean().nullable(),
  exceptions: z.array(z.string().max(253)).max(12).nullable(),
  text: z.string().min(1).max(262144).nullable(),
  enabled: z.boolean().nullable(),
  reloadOnly: z.boolean().nullable(),
});

export const rewriteChange = z.strictObject({
  profile: z.string(),
  id: z.uuid().nullable(),
  version: z.string().length(64).nullable(),
  operation: z.enum(["create", "update", "remove", "move-up", "move-down"]),
  edit: rewriteEdit,
});

export function editedRewriteRule(
  edit: z.infer<typeof rewriteEdit>,
  before?: PageRule,
) {
  return validatePageRule({
    action: "remove-document-text",
    name: edit.name ?? before?.name,
    source: edit.source ?? before?.source,
    scope: edit.scope ?? before?.scope,
    subdomains: edit.subdomains ?? before?.subdomains ?? false,
    exceptions: edit.exceptions ?? before?.exceptions ?? [],
    detail: edit.text ?? before?.detail,
    enabled: edit.enabled ?? before?.enabled ?? true,
    reloadOnly: (edit.reloadOnly ?? before?.reloadOnly) ? true : undefined,
  });
}

export function rewriteSummary(rule: PageRule) {
  const { detail, ...fields } = rule;
  return {
    ...fields,
    reloadOnly: rule.reloadOnly === true,
    characters: detail.length,
  };
}
