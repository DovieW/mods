import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { applySiteDark } from "../features/dark-reader/public-site";
export default defineUnlistedScript(() => {
  void applySiteDark();
});
