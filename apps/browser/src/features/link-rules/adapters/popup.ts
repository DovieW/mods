import {
  matchesSourcePath,
  modes,
  rulesForPage,
  webUrl,
} from "../domain/rules";
import { readRouting } from "./storage";

export async function linkRulesPreview(url: string) {
  const page = webUrl(url);
  if (!page) return;
  const { rules, grants } = await readRouting();
  return rulesForPage(rules, grants, page)
    .filter(({ site }) => matchesSourcePath(site, page))
    .map(({ rule }) => `${rule.destination} · ${modes[rule.mode]}`);
}
