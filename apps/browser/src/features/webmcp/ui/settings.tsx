import { PageObserverToggle } from "../../../ui/page-observer-toggle";
import { webmcp } from "../adapters/settings";

export function WebmcpSettings() {
  return (
    <div id="webmcp-settings" tabIndex={-1}>
      <PageObserverToggle
        read={webmcp.read}
        enable={webmcp.enable}
        label="Show a notice when a page offers WebMCP tools"
        description="View tool names, descriptions, and inputs in the side panel. Requires a site or browser build with WebMCP enabled."
      />
    </div>
  );
}
