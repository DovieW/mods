import { addMeetingTools, meetingInstructions } from "./meetings";
import type { MeetingLink } from "../../../contracts/meeting";
import { allowed, controls } from "./controls";
import { addLibraryTools } from "./library-tools";
import { createTools } from "../domain/tools";
import { addBrowserTools } from "./browser-tools";
import { addModTools } from "./mod-tools";
import { addPageTools } from "./page-tools";
import { createScope, type ScopeMode, type scopeSnapshot } from "./scope";
import type { z } from "zod";

export function catalog(
  windowId: number,
  mode: ScopeMode,
  tab: chrome.tabs.Tab | undefined,
  signal: AbortSignal,
  touched: (host: string) => void,
  restored?: {
    targets: {
      scope: z.infer<typeof scopeSnapshot>;
      pages: NonNullable<Parameters<typeof addPageTools>[4]>;
    };
  },
  previous?: chrome.tabs.Tab,
  ask?: Parameters<typeof addPageTools>[5],
  meeting?: MeetingLink,
) {
  const scope = createScope(
    mode,
    tab,
    signal,
    restored?.targets.scope,
    previous,
  );
  const tools = createTools(async (name) =>
    allowed(name, mode, await controls()),
  );
  addLibraryTools(tools);
  addMeetingTools(tools, meeting);
  addBrowserTools(tools, scope, windowId);
  const pageState = addPageTools(
    tools,
    scope,
    signal,
    touched,
    restored?.targets.pages,
    ask,
  );
  addModTools(tools, scope, windowId);
  return {
    ...tools,
    hostFor: (tab: string) => scope.hostFor(tab),
    meetingInstructions: meetingInstructions(meeting),
    mode,
    hasCurrent: scope.hasCurrent,
    hasPrevious: scope.hasPrevious,
    currentIsWeb: scope.currentIsWeb,
    windowId,
    targets: () => ({ scope: scope.snapshot(), pages: pageState() }),
  };
}
