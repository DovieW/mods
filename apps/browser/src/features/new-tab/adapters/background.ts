import {
  newTabBackgroundKey,
  newTabLegacyKey,
  profilesActiveKey,
} from "../../../core/settings-profiles/model";
import {
  defaultBackground,
  parseBackground,
  type BackgroundSettings,
} from "../domain/background";

function backgroundValue(value: unknown) {
  return value && typeof value === "object"
    ? parseBackground(Object.fromEntries(Object.entries(value)))
    : defaultBackground;
}

export function backgroundPreferences() {
  let profiled = false;
  let generation = 0;
  function readLegacy() {
    try {
      return backgroundValue(
        JSON.parse(localStorage.getItem(newTabLegacyKey) ?? "null"),
      );
    } catch {
      return defaultBackground;
    }
  }
  const extension = globalThis as {
    chrome?: { storage?: typeof chrome.storage };
  };
  const storage = extension.chrome?.storage?.local;
  return {
    initial: readLegacy(),
    watch(render: (settings: BackgroundSettings) => void) {
      const initialGeneration = generation;
      const ready = storage
        ?.get([profilesActiveKey, newTabBackgroundKey])
        .then((stored) => {
          if (
            stored[profilesActiveKey] === true &&
            initialGeneration === generation
          ) {
            profiled = true;
            render(backgroundValue(stored[newTabBackgroundKey]));
          }
        })
        .catch(() => {});
      storage?.onChanged.addListener((changes) => {
        if (changes[profilesActiveKey]?.newValue === true) profiled = true;
        if (newTabBackgroundKey in changes) {
          profiled = true;
          generation++;
          render(backgroundValue(changes[newTabBackgroundKey].newValue));
        }
      });
      window.addEventListener("storage", (event) => {
        if (!profiled && event.key === newTabLegacyKey) render(readLegacy());
      });
      return ready;
    },
    async save(settings: BackgroundSettings) {
      if (profiled) {
        const { writeSettings } =
          await import("../../../platform/storage/settings-profiles");
        await writeSettings("local", { [newTabBackgroundKey]: settings });
      } else localStorage.setItem(newTabLegacyKey, JSON.stringify(settings));
    },
  };
}
