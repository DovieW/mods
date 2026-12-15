import "../../ui/scrollbars";
import { mountAssistant } from "../../features/assistant/public-ui";
const root = document.getElementById("app");
if (root)
  void mountAssistant(root).catch(() => {
    root.textContent = "Couldn’t open AI Assistant.";
  });
