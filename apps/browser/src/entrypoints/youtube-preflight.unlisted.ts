import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { interceptVideoPlay } from "../features/youtube-autoplay/public-preflight";

export default defineUnlistedScript(interceptVideoPlay);
