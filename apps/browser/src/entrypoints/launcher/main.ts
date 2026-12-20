import "../../ui/scrollbars";
import { isBookmarkScope } from "../../contracts/quick-bookmark";
import { mountWorkspace } from "../../features/workspace/public-ui";
import { checkLauncher } from "../../platform/chrome/palette";
void checkLauncher().then((ok) => {
  const scope = new URLSearchParams(location.search).get("scope");
  if (ok)
    mountWorkspace({
      mode: "launcher",
      initialScope:
        isBookmarkScope(scope) ||
        scope === "chatgpt" ||
        scope === "history-search"
          ? scope
          : "",
    });
});
