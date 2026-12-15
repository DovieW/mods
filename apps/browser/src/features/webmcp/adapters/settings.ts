import { scopedPageObserver } from "../../../platform/chrome/page-observer";

export const webmcp = scopedPageObserver(
  "webmcp",
  ["http://*/*", "https://*/*"],
  [
    { js: ["webmcp-content.js"], runAt: "document_idle" },
    { js: ["webmcp-page.js"], runAt: "document_idle", world: "MAIN" },
  ],
);
