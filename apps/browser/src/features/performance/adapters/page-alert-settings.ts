import { scopedPageObserver } from "../../../platform/chrome/page-observer";

export const pagePerformance = scopedPageObserver(
  "page-performance",
  ["http://*/*", "https://*/*"],
  [{ js: ["page-performance.js"], runAt: "document_idle" }],
);
