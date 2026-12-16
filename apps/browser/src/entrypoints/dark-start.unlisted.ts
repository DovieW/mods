import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { protectFirstPaint } from "../features/dark-reader/public-start";

export default defineUnlistedScript(protectFirstPaint);
