import {
  ActionFailure,
  recent,
  type Values,
} from "@doview/mods-shared/actions/typescript";
import { readLibrary, updateLibrary } from "./store";
import { browserLibrary, resources, validAddress } from "../domain/library";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type {
  CommandContext,
  CommandHandler,
} from "../../../contracts/browser";
import type { RoutineMessage } from "../../../contracts/routines";
import type { TabLoads } from "../../../contracts/tab-load";
import { MEDIA_ORIGINS } from "../../../contracts/media";
import { commandError } from "../../../core/actions/errors";
import { savedGroupAction } from "../../tabs/public";
import { setSiteDark } from "../../dark-reader/public";

type ReadPrefs = () => Promise<{ disabled: string[] }>;
export function createRoutines(
  api: BrowserPort,
  open: TabLoads["open"],
  context: () => Promise<CommandContext>,
  pause: CommandHandler,
  preferences: ReadPrefs,
) {
  let running: { id: string; controller: AbortController } | undefined;
  async function execute(
    id: string,
    inputs: Values,
    initial: CommandContext,
    source: chrome.tabs.Tab | undefined,
    from: string,
  ) {
    if (
      running ||
      !source ||
      initial.window.incognito ||
      source.incognito ||
      !initial.active ||
      source.id !== initial.active.id ||
      source.windowId !== initial.window.id
    )
      throw commandError("invalid_target");
    const controller = new AbortController();
    running = { id, controller };
    try {
      const data = await readLibrary();
      const book = browserLibrary(data);
      if (
        !book.enabled(id) ||
        resources(data, id, inputs, book).needed.some(
          (key) => !data.bindings[key],
        ) ||
        (await preferences()).disabled.includes("Routines")
      )
        throw commandError("routine_setup");
      const result = await book.run(
        id,
        async (spec, params, signal) => {
          const { disabled } = await preferences();
          const current = await readLibrary();
          if (
            disabled.includes("Routines") ||
            disabled.includes(
              spec.owner === "media"
                ? "Media"
                : spec.owner === "dark-reader"
                  ? "Dark mode"
                  : "Tabs",
            ) ||
            !browserLibrary(current).enabled(id)
          )
            throw new ActionFailure("not-allowed");
          const fresh = await context();
          if (fresh.window.incognito || fresh.window.id !== initial.window.id)
            throw new ActionFailure("window-changed");
          function bound(kind: string) {
            const key = kind + "/" + String(params[kind]);
            const value = data.bindings[key];
            if (!value || current.bindings[key] !== value)
              throw new ActionFailure("setup-needed");
            return value;
          }
          signal.throwIfAborted();
          switch (spec.id) {
            case "tabs.open-group": {
              const reply = await savedGroupAction(
                api,
                open,
                initial.window.id,
                { action: "restore", id: bound("group") },
                signal,
              );
              if (reply.error) throw new ActionFailure("group-unavailable");
              break;
            }
            case "tabs.open-url":
              await open(
                {
                  windowId: initial.window.id,
                  url: validAddress(bound("url")),
                  active: true,
                },
                false,
              );
              break;
            case "media.pause": {
              if (!(await api.permissions.contains({ origins: MEDIA_ORIGINS })))
                throw new ActionFailure("site-access");
              signal.throwIfAborted();
              await pause(fresh, true, source);
              break;
            }
            case "dark.set": {
              if (
                !source.url ||
                !/^https?:/.test(source.url) ||
                fresh.active?.id !== source.id ||
                fresh.active?.url !== source.url
              )
                throw new ActionFailure("page-changed");
              if (
                !(await api.permissions.contains({
                  origins: [new URL(source.url).origin + "/*"],
                }))
              )
                throw new ActionFailure("site-access");
              signal.throwIfAborted();
              await setSiteDark(params.enabled ? "dark-always" : "dark-never")(
                fresh,
                true,
                source,
              );
              break;
            }
            default:
              throw new ActionFailure("not-allowed");
          }
          return {};
        },
        { signal: controller.signal, inputs },
      );
      await updateLibrary((now) => {
        now.history = recent(now, { ...result, source: from });
      });
      if (result.code !== "ok" && result.code !== "cancelled")
        throw commandError("routine_setup");
      return { ok: true, code: result.code };
    } finally {
      running = undefined;
    }
  }
  function slot(n: number): CommandHandler {
    return async (initial, _granted, tab) => {
      const id = (await readLibrary()).slots[n - 1];
      if (!id) throw commandError("routine_setup");
      return execute(id, {}, initial, tab, "shortcut");
    };
  }
  async function dispatch(
    message: RoutineMessage,
    sender: chrome.runtime.MessageSender,
    isLauncher: boolean,
  ) {
    const popup = sender.url === api.runtime.getURL("popup.html");
    const options =
      sender.url?.split(/[?#]/, 1)[0] === api.runtime.getURL("options.html");
    if (sender.tab?.incognito || (!options && !isLauncher && !popup))
      throw commandError("invalid_target");
    const initial = await context();
    if (
      initial.window.incognito ||
      (!popup &&
        (!sender.tab ||
          initial.active?.id !== sender.tab.id ||
          initial.window.id !== sender.tab.windowId))
    )
      throw commandError("invalid_target");
    if (message.action === "run")
      return execute(
        message.id,
        message.inputs,
        initial,
        popup ? initial.active : sender.tab,
        options ? "options" : "palette",
      );
    if (!options) throw commandError("invalid_target");
    if (message.action === "groups") {
      if ((await preferences()).disabled.includes("Tabs"))
        return { ok: true, groups: [] };
      const { groups } = await savedGroupAction(api, open, initial.window.id, {
        action: "list",
      });
      return { ok: true, groups };
    }
    if (message.action === "cancel" && running?.id === message.id)
      running.controller.abort();
    return { ok: true, active: running?.id };
  }
  return { slot, dispatch, dispose: () => running?.controller.abort() };
}
