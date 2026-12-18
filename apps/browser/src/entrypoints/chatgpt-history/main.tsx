import "../../ui/scrollbars";
import { createRoot } from "react-dom/client";
import { HistoryPage } from "../../features/chatgpt-history/public-options";
const app = document.getElementById("app");
if (app) createRoot(app).render(<HistoryPage />);
