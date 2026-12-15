import { registerOffscreenMono } from "../../features/media/public-offscreen";
import { registerMeetingCapture } from "../../features/meeting/public-offscreen";
import {
  copyText,
  registerOffscreen,
} from "../../features/clipboard/public-offscreen";
import { registerChatgptMarkdown } from "../../features/chatgpt-markdown/public-offscreen";
registerOffscreen();
registerOffscreenMono();
registerMeetingCapture();
registerChatgptMarkdown(copyText);
