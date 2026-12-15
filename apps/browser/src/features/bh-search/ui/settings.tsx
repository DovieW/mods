import { OptionalSetting } from "../../../ui/optional-setting";
import { bhSearch } from "../adapters/menu";

export function BhSearchSettings() {
  return (
    <OptionalSetting
      id="bh-search"
      label="Show Search B&H when I right-click selected text"
      read={bhSearch.enabled}
      write={bhSearch.set}
    />
  );
}
