import { httpUrl } from "../../../core/rules/scope";
import * as z from "zod/mini";
import { validatePageRule } from "./rules";

const tags = [
  "article",
  "aside",
  "div",
  "figure",
  "footer",
  "header",
  "img",
  "p",
  "section",
  "span",
  "ul",
  "ol",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
];
const protectedElements =
  'form, input, textarea, select, button, iframe, dialog, [contenteditable], [role="alert"], [role="alertdialog"], [role="dialog"]';
const cosmeticOnly = `:not(${protectedElements}):not(:is(${protectedElements}) *):not(:has(${protectedElements}))`;

export const cosmeticCandidates = `:is(${tags.join(", ")})[id]${cosmeticOnly}`;

export const cosmeticRuleTarget = z.object({
  tabId: z.int(),
  documentId: z.string(),
  address: z.string(),
  tag: z.string(),
  id: z.string(),
  profile: z.string(),
});

export function cosmeticRule(address: string, tag: string, id: string) {
  const url = httpUrl(address);
  if (
    !url ||
    url.search ||
    !tags.includes(tag) ||
    !/^[a-zA-Z_][\w-]{0,79}$/.test(id)
  )
    return;
  url.hash = "";
  return validatePageRule({
    action: "hide-element",
    name: `Hide #${id}`,
    detail: `${tag}#${id}${cosmeticOnly}`,
    scope: "exact",
    source: url.href,
    subdomains: false,
    exceptions: [],
    enabled: true,
  });
}
