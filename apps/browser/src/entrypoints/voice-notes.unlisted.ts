import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { startVoiceNotes } from "../features/voice-notes/public-content";

export default defineUnlistedScript(() => {
  void startVoiceNotes().catch(() => {});
});
