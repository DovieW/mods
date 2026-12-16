import type { CommandContext } from "../contracts/browser";
import type { SiteAction } from "../contracts/site-actions";
import { commandError } from "../core/actions/errors";
import { httpUrl } from "../core/rules/scope";
import { setSiteDark } from "../features/dark-reader/public";
import { playbackOnSite } from "../features/playback-speed/public";
import { highlightOnSite } from "../features/selection-highlight/public";
import { searchOnSite } from "../features/middle-click-search/public";
import { protectSite } from "../features/tabs/public";

export async function changeSite(
  context: CommandContext,
  request: { id: number; url: string; action: SiteAction },
) {
  const { active, window } = context;
  const host = httpUrl(request.url)?.hostname;
  if (
    !host ||
    host.includes("*") ||
    window.incognito ||
    !active?.active ||
    active.pendingUrl ||
    active.incognito ||
    active.id !== request.id ||
    active.url !== request.url ||
    active.windowId !== window.id
  )
    throw commandError("invalid_target");
  switch (request.action) {
    case "dark-always":
    case "dark-never":
    case "dark-auto":
      return setSiteDark(request.action)(context, undefined, active);
    case "playback-allow":
    case "playback-exclude":
      return playbackOnSite(
        host,
        request.action === "playback-allow" ? "allow" : "exclude",
      );
    case "middle-native":
    case "middle-inherit":
      return searchOnSite(
        host,
        request.action === "middle-native" ? "native" : "inherit",
      );
    case "highlight-allow":
    case "highlight-exclude":
      return highlightOnSite(host, request.action === "highlight-allow");
    case "discard-protect":
    case "discard-reset":
      return protectSite(host, request.action === "discard-protect");
  }
}
