import { origins } from "./domain/search";
import { readSearchSettings } from "./adapters/storage";
export { MiddleClickSearchSettings } from "./ui/settings";
export async function middleClickSiteRequirements() {
  return (await readSearchSettings()).enabled ? [origins] : [];
}
