import { PageObserverToggle } from "../../../ui/page-observer-toggle";
import { pagePerformance } from "../adapters/page-alert-settings";

export function PageAlertSettings() {
  return (
    <div id="page-performance-alerts" tabIndex={-1}>
      <PageObserverToggle
        read={pagePerformance.read}
        enable={pagePerformance.enable}
        label="Show performance alerts on slow pages"
        description="Reports long tasks in the visible tab. Open performance details or review the tab for discarding."
      />
    </div>
  );
}
