import { installation } from "../domain/python";
import { z } from "zod";
import type { ScopeMode } from "./scope";

export const libraryPermissions = new Map<
  string,
  chrome.runtime.ManifestPermission
>([
  ["history_search", "history"],
  ["browser_recently_closed", "sessions"],
  ["downloads_search", "downloads"],
  ["extensions_list", "management"],
]);
const key = "mods.assistant.controls.v1";
const schema = z.object({
  programmatic: z.boolean().default(true),
  python: installation.nullable().default(null),
  memory: z.boolean().default(true),
  workspaceNetwork: z.boolean().default(false),
  disabled: z.array(z.string()).default([]),
  enabledLibrary: z.array(z.string()).default([]),
  api: z.string().max(32000).default(""),
  codex: z.string().max(32000).default(""),
});
export type Controls = z.infer<typeof schema>;
export async function controls() {
  const [stored, grants] = await Promise.all([
    chrome.storage.local.get(key),
    chrome.permissions.getAll(),
  ]);
  return {
    values: schema.parse(stored[key] ?? {}),
    captureGranted: grants.origins?.includes("<all_urls>") ?? false,
    permissions: grants.permissions ?? [],
  };
}
export type Access = Awaited<ReturnType<typeof controls>>;
export function selected(name: string, values: Controls) {
  return libraryPermissions.has(name)
    ? values.enabledLibrary.includes(name)
    : !values.disabled.includes(name);
}
export function allowed(name: string, mode: ScopeMode, state: Access) {
  if (
    name.startsWith("python_") &&
    (!state.values.python ||
      chrome.extension.inIncognitoContext ||
      (name === "python_list" && !state.values.memory))
  )
    return false;
  if (name.startsWith("workflow_") && !state.values.memory) return false;
  const permission = libraryPermissions.get(name);
  return (
    selected(name, state.values) &&
    (!permission ||
      (mode === "all" &&
        state.permissions.includes(permission) &&
        !chrome.extension.inIncognitoContext))
  );
}
export function saveControls(
  change: Partial<Controls> | ((previous: Controls) => Partial<Controls>),
) {
  return navigator.locks.request(key, async () => {
    const previous = (await controls()).values;
    await chrome.storage.local.set({
      [key]: schema.parse({
        ...previous,
        ...(typeof change === "function" ? change(previous) : change),
      }),
    });
  });
}
export function toggleTool(name: string, on: boolean) {
  const library = libraryPermissions.has(name);
  const field = library ? "enabledLibrary" : "disabled";
  return saveControls((previous) => {
    const next = new Set(previous[field]);
    if (library ? on : !on) next.add(name);
    else next.delete(name);
    return { [field]: [...next] };
  });
}
export function grant(permission: chrome.runtime.ManifestPermission) {
  return chrome.permissions.request({ permissions: [permission] });
}
export function watchControls(update: () => void) {
  const changed = (data: Record<string, unknown>) => {
    if (key in data) update();
  };
  chrome.storage.local.onChanged.addListener(changed);
  chrome.permissions.onAdded.addListener(update);
  chrome.permissions.onRemoved.addListener(update);
  return () => {
    chrome.storage.local.onChanged.removeListener(changed);
    chrome.permissions.onAdded.removeListener(update);
    chrome.permissions.onRemoved.removeListener(update);
  };
}
