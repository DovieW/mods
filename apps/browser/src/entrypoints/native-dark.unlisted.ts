import { revealPage } from "../features/dark-reader/public-start";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { restoreSiteTheme } from "../features/native-dark/public-content";
import { probeAutomaticDarkReader } from "../features/dark-reader/public-content";
export default defineUnlistedScript(() => {
  void restoreSiteTheme()
    .catch(() => false)
    .then(probeAutomaticDarkReader)
    .then((applied) => {
      if (!applied) revealPage();
    }, revealPage);
});
