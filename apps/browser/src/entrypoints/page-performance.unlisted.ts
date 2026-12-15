import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { watchPagePerformance } from "../features/performance/public-content";

export default defineUnlistedScript(watchPagePerformance);
