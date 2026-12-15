import "../../ui/scrollbars";
import { mountAgentAccess } from "../../features/assistant/public-agent-ui";

const root = document.getElementById("app");
if (root) mountAgentAccess(root);
