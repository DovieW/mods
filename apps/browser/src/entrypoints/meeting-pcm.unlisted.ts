import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { registerMeetingPcm } from "../features/meeting/public-worklet";
export default defineUnlistedScript(registerMeetingPcm);
