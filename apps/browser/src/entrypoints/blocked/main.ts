import "../../ui/scrollbars";
import { showBlockedPage } from "../../features/page-rules/public-blocked";

void showBlockedPage().catch(() => {});
