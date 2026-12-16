import "../../ui/scrollbars";
import { createRoot } from "react-dom/client";
import { MeetingPage } from "../../features/meeting/public-ui";
const app = document.getElementById("app");
const panel = new URLSearchParams(location.search).get("panel") === "1";
if (app)
  createRoot(app).render(
    <MeetingPage
      panel={panel}
      initialId={
        new URLSearchParams(location.search).get("meeting") ?? undefined
      }
    />,
  );
