import { readSettings } from "../../../platform/storage/settings-profiles";
import { rulesFrom, sourcePattern, type LinkRule } from "../domain/rules";
import {
  backgroundPatterns,
  readBackground,
  type BackgroundOpening,
} from "../domain/background";

export const rulesKey = "mods.linkRules.v1";
export const grantsKey = "mods.linkRules.available.v1";
export const backgroundKey = "mods.linkRules.background.v1";

export async function readRouting(edit?: string) {
  const stored = await chrome.storage.local.get([
    rulesKey,
    grantsKey,
    backgroundKey,
  ]);
  const configured = edit
    ? await readSettings("local", [rulesKey, backgroundKey], edit)
    : stored;
  const rules: LinkRule[] = rulesFrom(configured[rulesKey]);
  const available: unknown = stored[grantsKey];
  const grants = new Set<string>(
    Array.isArray(available)
      ? available.filter((value): value is string => typeof value === "string")
      : [],
  );
  return {
    rules,
    grants,
    background: readBackground(configured[backgroundKey]),
  };
}

export async function linkRuleSiteRequirements() {
  const { rules, background } = await readRouting();
  return [...rules.map(sourcePattern), ...backgroundPatterns(background)].map(
    (pattern) => [pattern],
  );
}

export async function resolveGrants(
  rules: LinkRule[],
  background: BackgroundOpening,
) {
  const patterns = [
    ...new Set([
      ...rules.map(sourcePattern),
      ...backgroundPatterns(background),
    ]),
  ];
  const allowed = await Promise.all(
    patterns.map((pattern) =>
      chrome.permissions.contains({ origins: [pattern] }),
    ),
  );
  return patterns.filter((_, index) => allowed[index]).sort();
}
