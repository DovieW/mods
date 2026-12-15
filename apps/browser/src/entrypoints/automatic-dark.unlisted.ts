import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { applyAutomaticDarkReader } from "../features/dark-reader/public-engine";

export default defineUnlistedScript(() => {
  void applyAutomaticDarkReader();
});
