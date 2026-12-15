import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../storage/settings-profiles";

type PageScript = Pick<
  chrome.scripting.RegisteredContentScript,
  "runAt" | "world"
> & { js: string[] };

export function scopedPageObserver(
  id: string,
  origins: string[],
  scripts: PageScript[],
  permissions: chrome.permissions.Permissions["permissions"] = [],
) {
  const key = `mods.pageObserver.${id}`;
  const activeKey = key + ".active";
  const access = { origins, permissions };
  const ids = scripts.map((_script, index) => `browser-mods-${id}-${index}`);

  async function read(edit?: string) {
    const [values, allowed] = await Promise.all([
      readSettings("local", key, edit),
      chrome.permissions.contains(access),
    ]);
    return { enabled: values[key] === true, allowed };
  }

  return {
    key,
    read: () => read(editorProfile()),
    siteRequirements: async () => {
      return (await chrome.storage.local.get(key))[key] === true
        ? [origins]
        : [];
    },
    enable: async (enabled: boolean) => {
      if (enabled && !(await chrome.permissions.request(access)))
        throw Error("Grant access to enable this feature.");
      await writeSettings("local", { [key]: enabled });
    },
    register() {
      let pending = Promise.resolve();
      function reconcile() {
        pending = pending
          .then(async () => {
            const [{ enabled, allowed }, existing, stored] = await Promise.all([
              read(),
              chrome.scripting.getRegisteredContentScripts({ ids }),
              chrome.storage.local.get(activeKey),
            ]);
            const active = enabled && allowed;
            if (stored[activeKey] !== active)
              await chrome.storage.local.set({ [activeKey]: active });
            if (active) {
              const next = scripts.flatMap((script, index) => {
                const id = ids[index];
                return id && !existing.some((current) => current.id === id)
                  ? [{ id, matches: origins, ...script }]
                  : [];
              });
              if (next.length)
                await chrome.scripting.registerContentScripts(next);
            } else if (existing.length)
              await chrome.scripting.unregisterContentScripts({ ids });
          })
          .catch(() => {
            console.error(`Browser Mods: Could not update ${id}.`);
          });
      }
      chrome.runtime.onStartup.addListener(reconcile);
      chrome.runtime.onInstalled.addListener(({ reason }) => {
        if (reason !== "install") reconcile();
      });
      chrome.storage.local.onChanged.addListener((changes) => {
        if (key in changes) reconcile();
      });
      for (const event of [
        chrome.permissions.onAdded,
        chrome.permissions.onRemoved,
      ])
        event.addListener(({ origins, permissions }) => {
          if (origins?.length || permissions?.length) reconcile();
        });
    },
    onDisabled(dispose: () => void) {
      const listener = (
        changes: Record<string, chrome.storage.StorageChange>,
      ) => {
        if (
          [key, activeKey].some(
            (name) => name in changes && changes[name]?.newValue !== true,
          )
        ) {
          chrome.storage.local.onChanged.removeListener(listener);
          dispose();
        }
      };
      chrome.storage.local.onChanged.addListener(listener);
      return () => {
        chrome.storage.local.onChanged.removeListener(listener);
      };
    },
  };
}
