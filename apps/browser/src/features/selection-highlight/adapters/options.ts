import { editorProfile } from "../../../platform/storage/settings-profiles";
import { highlightPatterns, type HighlightSettings } from "../domain/settings";
import { loadHighlight } from "./storage";

export const highlightOptions = {
  read: () => loadHighlight(editorProfile()),
  async save(settings: HighlightSettings) {
    const origins = highlightPatterns(settings);
    if (origins.length) await chrome.permissions.request({ origins });
    const reply: unknown = await chrome.runtime.sendMessage({
      type: "mods.selectionHighlight.save",
      settings,
    });
    if (
      !reply ||
      typeof reply !== "object" ||
      !("ok" in reply) ||
      reply.ok !== true
    )
      throw Error("Chrome could not save selection highlighting.");
    return loadHighlight(editorProfile());
  },
};
