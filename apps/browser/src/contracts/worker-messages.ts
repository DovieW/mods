import { routineMessage, type RoutineMessage } from "./routines";
import * as z from "zod/mini";
import {
  isBookmarkScope,
  parseBookmarkRequest,
  type BookmarkRequest,
  type BookmarkScope,
} from "./quick-bookmark";
import { parseDiscardPlan, type DiscardPlan } from "./tab-discard";
import {
  youtubeBookmarkRequest,
  type YouTubeBookmarkRequest,
} from "./youtube-bookmark";

const savedGroupRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({
    action: z.literal("save"),
    groupId: z.int().check(z.minimum(0)),
    windowId: z.int().check(z.minimum(0)),
  }),
  z.object({ action: z.literal("restore"), id: z.uuid() }),
  z.object({ action: z.literal("remove"), id: z.uuid() }),
]);

export type SavedGroupRequest = z.infer<typeof savedGroupRequest>;
export type SavedGroupSummary = {
  id: string;
  title: string;
  color: string;
  count: number;
};

import { siteActions, type SiteAction } from "./site-actions";
const siteRequest = z.object({
  action: z.enum(Object.keys(siteActions) as SiteAction[]),
  id: z.int().check(z.minimum(0)),
  url: z.string().check(z.maxLength(16000)),
});
type WorkerMessage =
  | RoutineMessage
  | {
      target: "background";
      type: "site-action";
      request: z.infer<typeof siteRequest>;
    }
  | { target: "background"; type: "bookmark"; request: BookmarkRequest }
  | {
      target: "background";
      type: "youtube-bookmark";
      request: YouTubeBookmarkRequest;
    }
  | { target: "background"; type: "discard-tabs"; plan: DiscardPlan }
  | z.infer<typeof runCommandMessage>
  | z.infer<typeof assistantCommandMessage>
  | { target: "background"; type: "saved-group"; request: SavedGroupRequest }
  | {
      target: "background";
      type: "try-centered-palette";
      scope?: BookmarkScope;
    }
  | {
      target: "background";
      type: "tab-group-action";
      groupId: number;
      windowId: number;
      action: "jump" | "new-tab";
    }
  | {
      target: "background";
      type: "focus-tab" | "mute-tab" | "pause-tab";
      tabId: number;
    };
const runCommandMessage = z.object({
  target: z.literal("background"),
  type: z.literal("run-command"),
  destination: z.optional(
    z.strictObject({
      tabId: z.int().check(z.minimum(0)),
      placement: z.enum(["current", "near", "end"]),
    }),
  ),
  command: z.string().check(z.maxLength(100)),
});
const assistantCommandMessage = z.strictObject({
  target: z.literal("background"),
  type: z.literal("assistant-command"),
  command: z.string().check(z.maxLength(100)),
  tabId: z.int().check(z.minimum(0)),
  windowId: z.int().check(z.minimum(0)),
  url: z.string().check(z.maxLength(8192)),
  mode: z.literal(["tab", "all"]),
});
const groupMessage = z.object({
  target: z.literal("background"),
  type: z.literal("tab-group-action"),
  groupId: z.int().check(z.minimum(0)),
  windowId: z.int().check(z.minimum(0)),
  action: z.literal(["jump", "new-tab"]),
});

export function parseWorkerMessage(value: unknown): WorkerMessage | null {
  if (
    !value ||
    typeof value !== "object" ||
    !("target" in value) ||
    value.target !== "background" ||
    !("type" in value)
  )
    return null;
  if (value.type === "routine") {
    const parsed = routineMessage.safeParse(value);
    return parsed.success ? parsed.data : null;
  }
  if (value.type === "site-action" && "request" in value) {
    const parsed = siteRequest.safeParse(value.request);
    return parsed.success
      ? { target: "background", type: "site-action", request: parsed.data }
      : null;
  }
  if (value.type === "bookmark" && "request" in value) {
    const request = parseBookmarkRequest(value.request);
    return request ? { target: "background", type: "bookmark", request } : null;
  }
  if (value.type === "youtube-bookmark" && "request" in value) {
    const parsed = youtubeBookmarkRequest.safeParse(value.request);
    return parsed.success
      ? { target: "background", type: "youtube-bookmark", request: parsed.data }
      : null;
  }
  if (value.type === "discard-tabs" && "plan" in value) {
    const plan = parseDiscardPlan(value.plan);
    return plan ? { target: "background", type: "discard-tabs", plan } : null;
  }
  if (value.type === "try-centered-palette") {
    if (!("scope" in value) || value.scope === undefined)
      return { target: "background", type: value.type };
    return isBookmarkScope(value.scope)
      ? { target: "background", type: value.type, scope: value.scope }
      : null;
  }
  if (value.type === "run-command") {
    const parsed = runCommandMessage.safeParse(value);
    return parsed.success ? parsed.data : null;
  }
  if (value.type === "assistant-command") {
    const parsed = assistantCommandMessage.safeParse(value);
    return parsed.success ? parsed.data : null;
  }
  if (value.type === "saved-group" && "request" in value) {
    const parsed = savedGroupRequest.safeParse(value.request);
    return parsed.success
      ? { target: "background", type: value.type, request: parsed.data }
      : null;
  }
  if (value.type === "tab-group-action") {
    const parsed = groupMessage.safeParse(value);
    return parsed.success ? parsed.data : null;
  }
  if (
    (value.type === "focus-tab" ||
      value.type === "mute-tab" ||
      value.type === "pause-tab") &&
    "tabId" in value &&
    typeof value.tabId === "number" &&
    Number.isSafeInteger(value.tabId) &&
    value.tabId >= 0
  )
    return { target: "background", type: value.type, tabId: value.tabId };
  return null;
}
