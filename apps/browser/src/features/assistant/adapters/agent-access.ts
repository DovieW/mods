import { z } from "zod";
import { aiHost, aiPermission } from "../../../platform/chrome/ai-helper";
import { writeProfileTarget } from "../../../platform/storage/settings-profiles";
import { activeTab, publicUrl } from "./scope";
import { catalog } from "./catalog";

const read = new Set([
  "browser_list_tabs",
  "page_info",
  "page_text",
  "page_selection",
  "page_dom",
  "page_elements",
  "page_element",
  "page_styles",
  "page_table_rows",
  "mods_find_settings",
  "mods_describe_feature",
  "mods_read_settings",
]);
const tabs = new Set([
  "browser_focus_tab",
  "browser_set_pin",
  "browser_mute_tab",
  "page_scroll",
  "page_highlight",
  "page_clear_highlight",
]);
const settings = new Set([
  "mods_playback_defaults",
  "mods_playback_site",
  "mods_dark_mode",
  "mods_popup_width",
  "mods_popup_order",
  "mods_palette_placement",
  "mods_tab_load_settings",
  "mods_tab_switching",
  "mods_set_common_setting",
]);
const category = z.enum(["read", "tabs", "settings"]);
const access = z.object({
  action: z.literal("request_access"),
  agent: z.string().trim().min(1).max(60),
  minutes: z.number().int().min(1).max(60),
  mode: z.enum(["scoped", "full"]),
  actions: z.array(category).min(1).max(3),
});
const action = z.object({
  action: z.enum(["list_tools", "call_tool"]),
  name: z.string().max(100).optional(),
  arguments: z.unknown().optional(),
});
export type AccessRequest = z.infer<typeof access> & { page: string };
export type AccessDecision = {
  minutes: number;
  mode: AccessRequest["mode"];
  actions: AccessRequest["actions"];
};
type Events = {
  ready: (credentials: { port: number; token: string }) => void;
  review: (
    request: AccessRequest | null,
    answer?: (decision?: AccessDecision) => void,
  ) => void;
  granted: (until: number) => void;
  closed: (error?: string) => void;
};

export async function connectAgent(
  windowId: number,
  events: Events,
  signal: AbortSignal,
) {
  if (!(await chrome.permissions.request(aiPermission)))
    throw Error("Desktop helper access was declined.");
  signal.throwIfAborted();
  const dialog = await chrome.windows.getCurrent();
  if (dialog.incognito)
    throw Error("Agent access requires a regular Chrome window.");
  signal.throwIfAborted();
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const port = chrome.runtime.connectNative(aiHost);
  const session = new AbortController();
  let grant:
    | {
        until: number;
        run: (request: z.infer<typeof action>) => Promise<unknown>;
      }
    | undefined;
  let expiry = setTimeout(() => {
    close("Desktop Mods did not respond.");
  }, 10_000);
  let cancelReview: (() => void) | undefined;
  let localPort = 0;
  let pending = false;
  function close(error?: string) {
    if (session.signal.aborted) return;
    session.abort();
    clearTimeout(expiry);
    signal.removeEventListener("abort", stop);
    cancelReview?.();
    port.disconnect();
    events.closed(error);
  }
  function stop() {
    close();
  }
  signal.addEventListener("abort", stop, { once: true });
  port.onDisconnect.addListener(() => {
    close(
      localPort
        ? "The Desktop Mods connection closed."
        : "Install or update Desktop Mods and register the native host.",
    );
  });
  function reply(body: unknown) {
    if (!session.signal.aborted) port.postMessage(body);
  }
  async function request(raw: unknown) {
    const parsed = access.safeParse(raw);
    if (parsed.success) {
      if (grant)
        return {
          ok: false,
          error: "End the current session before requesting another grant.",
        };
      const tab = await activeTab(windowId);
      const profile = (await writeProfileTarget()) ?? "personal";
      const value = parsed.data;
      const url = publicUrl(tab?.url);
      session.signal.throwIfAborted();
      const approved = await new Promise<AccessDecision | undefined>(
        (resolve) => {
          const timer = setTimeout(() => {
            finish();
          }, 75_000);
          function finish(decision?: AccessDecision) {
            clearTimeout(timer);
            cancelReview = undefined;
            events.review(null);
            resolve(decision);
          }
          cancelReview = finish;
          events.review(
            { ...value, page: url ?? "No web page selected" },
            finish,
          );
        },
      );
      if (!approved)
        return { ok: false, error: "Browser access was not approved." };
      const until = Date.now() + approved.minutes * 60_000;
      const tools = catalog(
        windowId,
        approved.mode === "full" ? "all" : "tab",
        tab,
        session.signal,
        () => {},
      );
      const enabled = tools
        .entries()
        .filter(
          ({ name }) =>
            (approved.actions.includes("read") && read.has(name)) ||
            (approved.actions.includes("tabs") && tabs.has(name)) ||
            (approved.actions.includes("settings") && settings.has(name)),
        );
      async function validate() {
        if (
          Date.now() >= until ||
          ((await writeProfileTarget()) ?? "personal") !== profile ||
          Date.now() >= until
        )
          throw Error("The grant expired or the Browser Mods profile changed.");
        session.signal.throwIfAborted();
      }
      grant = {
        until,
        async run(call) {
          await validate();
          if (call.action === "list_tools")
            return {
              ok: true,
              tools: enabled.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: z.toJSONSchema(tool.schema, {
                  io: "input",
                  unrepresentable: "any",
                }),
              })),
            };
          const tool = enabled.find(({ name }) => name === call.name);
          if (!tool)
            return { ok: false, error: "This tool is outside the grant." };
          const run = async () => {
            await validate();
            const result = await tool.run(call.arguments, {
              signal: session.signal,
            });
            await validate();
            if (!("preview" in result)) return result;
            await result.check();
            await validate();
            return { ok: true, data: await result.apply() };
          };
          return tool.access === "read"
            ? run()
            : navigator.locks.request(
                "mods.assistant.browser-mutations",
                { signal: session.signal },
                run,
              );
        },
      };
      clearTimeout(expiry);
      expiry = setTimeout(stop, until - Date.now());
      events.granted(until);
      return { ok: true, until, mode: approved.mode };
    }
    const call = action.safeParse(raw);
    if (!call.success || !grant || Date.now() >= grant.until)
      return { ok: false, error: "Request browser access first." };
    return grant.run(call.data);
  }
  port.onMessage.addListener((raw: unknown) => {
    if (!localPort) {
      const ready = z
        .object({ port: z.number().int().min(1).max(65535) })
        .safeParse(raw);
      if (!ready.success) {
        close("This Desktop Mods version does not support agent access.");
        return;
      }
      clearTimeout(expiry);
      localPort = ready.data.port;
      events.ready({ port: localPort, token });
      expiry = setTimeout(stop, 180_000);
      return;
    }
    if (pending) {
      close("Unexpected request while another request is running.");
      return;
    }
    pending = true;
    void request(raw)
      .then((result) => {
        const serialized = JSON.stringify(result);
        reply(
          serialized.length < 48_000
            ? result
            : {
                ok: false,
                error: "Result is too large. Request a smaller result.",
              },
        );
      })
      .catch((error: unknown) => {
        reply({
          ok: false,
          error:
            error instanceof Error
              ? error.message.slice(0, 200)
              : "Request failed.",
        });
      })
      .finally(() => {
        pending = false;
      });
  });
  port.postMessage({ action: "browser-agent", protocol: 1, token });
}

export async function openAgentAccess(windowId: number) {
  await chrome.windows.create({
    url:
      chrome.runtime.getURL("agent-access.html") +
      "?window=" +
      String(windowId),
    type: "popup",
    focused: true,
    width: 510,
    height: 590,
  });
}
