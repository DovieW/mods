import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { collect } from "../features/chatgpt-history/public-content";

export default defineUnlistedScript(() => {
  void collect().catch(() => {});
});
