import { readLocalCodex, localCodexPort } from "./codex-local";
import { z } from "zod";
import { aiHost, aiPermission } from "../../../platform/chrome/ai-helper";
import { sha256 } from "../../../platform/crypto/sha256";
import type { catalog } from "./catalog";

const errors: Record<string, string> = {
  invalid_request: "Update Desktop Mods to a version with Codex support.",
  wsl_not_configured: "Select a WSL distribution in Desktop Mods.",
  wsl_missing: "Install WSL and a Linux distribution first.",
  wsl_companion_unavailable:
    "Install the Desktop Mods companion in the selected WSL distribution.",
  codex_missing: "Install Codex in the selected Linux environment.",
  codex_profile_busy:
    "Codex is open in another Browser Mods sidebar for this profile.",
};
const object = z.record(z.string(), z.unknown());
const rpc = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  result: z.unknown().optional(),
  error: object.optional(),
  params: object.optional(),
});
type Rpc = z.infer<typeof rpc>;

export async function openCodex(
  profile: string,
  signal: AbortSignal,
  receive: (message: Rpc) => void,
) {
  signal.throwIfAborted();
  const installation = await navigator.locks.request(
    "mods.assistant.codex.installation",
    async () => {
      const key = "mods.assistant.codex.installation";
      const saved: unknown = (await chrome.storage.local.get(key))[key];
      if (typeof saved === "string" && z.uuid().safeParse(saved).success)
        return saved;
      const id = crypto.randomUUID();
      await chrome.storage.local.set({ [key]: id });
      return id;
    },
  );
  const profileKey = await sha256(installation + ":" + profile);
  signal.throwIfAborted();
  const local = await readLocalCodex();
  const port = local.enabled
    ? localCodexPort(local.token)
    : chrome.runtime.connectNative(aiHost);
  let closed = false;
  const lifetime = new AbortController();
  let next = 0;
  const pending = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (reason: Error) => void }
  >();
  let ready: (environment: string) => void;
  let failed: (error: Error) => void;
  const startup = new Promise<string>((resolve, reject) => {
    ready = resolve;
    failed = reject;
  });
  const timer = setTimeout(() => {
    close(new Error("Desktop Mods did not respond."));
  }, 30_000);
  function close(
    error = new Error(
      "Codex disconnected. Reopen the chat to check its saved history.",
    ),
  ) {
    if (closed) return;
    closed = true;
    lifetime.abort(error);
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    failed(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    port.disconnect();
  }
  function abort() {
    close(new Error("Codex connection closed."));
  }
  signal.addEventListener("abort", abort, { once: true });
  port.onDisconnect.addListener(() => {
    const missing = chrome.runtime.lastError?.message?.includes("not found");
    close(
      new Error(
        missing
          ? "Install Desktop Mods and register its Browser Mods native host."
          : "Codex connection closed. Check that Codex and the companion are installed.",
      ),
    );
  });
  port.onMessage.addListener((value: unknown) => {
    const frame = object.safeParse(value);
    if (!frame.success) return;
    const data = frame.data;
    if (data.event === "codex-error" || data.ok === false) {
      close(
        new Error(
          typeof data.code === "string" && Object.hasOwn(errors, data.code)
            ? errors[data.code]
            : "Desktop Mods could not start Codex.",
        ),
      );
    } else if (data.event === "codex-ready" && data.protocol === 1) {
      clearTimeout(timer);
      ready(String(data.environment));
    } else if (data.event === "codex-rpc") {
      const decoded = rpc.safeParse(data.message);
      if (!decoded.success) return;
      const message = decoded.data;
      const request =
        typeof message.id === "number" && !message.method
          ? pending.get(message.id)
          : undefined;
      if (request && typeof message.id === "number") {
        pending.delete(message.id);
        if (message.error)
          request.reject(
            new Error(
              typeof message.error.message === "string"
                ? message.error.message.slice(0, 250)
                : "Codex rejected the request.",
            ),
          );
        else request.resolve(message.result);
      } else receive(message);
    }
  });

  function post(message: Record<string, unknown>) {
    if (closed) throw Error("Codex is disconnected.");
    port.postMessage({ action: "codex-rpc", message });
  }

  function request(method: string, params: Record<string, unknown> = {}) {
    const id = ++next;
    return new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        post({ id, method, params });
      } catch (e) {
        pending.delete(id);
        reject(e instanceof Error ? e : Error("Codex is disconnected."));
      }
    });
  }
  try {
    port.postMessage({
      action: "codex-session",
      protocol: 1,
      profile: profileKey,
    });
    const environment = await startup;
    const initTimeout = setTimeout(() => {
      close(new Error("Codex did not initialize. Check your Codex version."));
    }, 30_000);
    try {
      await request("initialize", {
        clientInfo: {
          name: "browser_mods",
          title: "Browser Mods",
          version: chrome.runtime.getManifest().version,
        },
        capabilities: { experimentalApi: true },
      });
    } finally {
      clearTimeout(initTimeout);
    }
    post({ method: "initialized", params: {} });
    return { environment, request, post, close, signal: lifetime.signal };
  } catch (error) {
    close();
    throw error;
  }
}

export function codexTools(tools: ReturnType<typeof catalog>) {
  const excluded = new Set([
    "page_devtools_command",
    "page_remove_inline_script",
    "page_change_rewrite_rule",
    "page_reload_with_rules",
    "mods_run_command",
  ]);
  return tools.entries().filter(({ name }) => !excluded.has(name));
}

export const codexModels = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      displayName: z.string(),
      isDefault: z.boolean().optional(),
      availableAccessPrograms: z
        .object({ cyber: z.array(z.string()).default([]) })
        .nullish(),
      supportedReasoningEfforts: z
        .array(z.object({ reasoningEffort: z.string() }))
        .default([]),
      serviceTiers: z
        .array(z.object({ id: z.string(), name: z.string() }))
        .default([]),
    }),
  ),
  nextCursor: z.string().nullish(),
});

export function readCodexPreferences(keys: string | string[]) {
  return chrome.storage.local.get(keys);
}

export function saveCodexPreferences(values: Record<string, unknown>) {
  return chrome.storage.local.set(values);
}

export async function hasCodexAccess() {
  const local = await readLocalCodex();
  return local.enabled
    ? !!local.token
    : chrome.permissions.contains(aiPermission);
}

export async function requestCodexAccess() {
  if ((await readLocalCodex()).enabled) return true;
  return chrome.permissions.request(aiPermission);
}

export function requestCodexSite(permissions: chrome.permissions.Permissions) {
  return chrome.permissions.request(permissions);
}
