import { readSettings } from "../../../platform/storage/settings-profiles";
import { highlightPatterns, readHighlightSettings } from "../domain/settings";

export const highlightKey = "mods.selectionHighlight.v1";
export const highlightGrantsKey = "mods.selectionHighlight.grants.v1";

export async function loadHighlight(edit?: string) {
  const values = await readSettings(
    "local",
    [highlightKey, highlightGrantsKey],
    edit,
  );
  const raw: unknown = values[highlightGrantsKey];
  return {
    settings: readHighlightSettings(values[highlightKey]),
    grants: Array.isArray(raw)
      ? raw
          .filter((item): item is string => typeof item === "string")
          .slice(0, 32)
      : [],
  };
}

export async function highlightSiteRequirements() {
  return highlightPatterns((await loadHighlight()).settings).map((pattern) => [
    pattern,
  ]);
}
